import { getCurrencyDecimals, roundMoney } from '../utils/moneyAllocation.js';
import { getDebtPaidAmountInTransaction, refreshDebtInTransaction } from './transactionApplications.js';
import { allocateDebtFifo } from '../utils/debtFifo.js';
import { getDebtRemainingAmount } from '../utils/debtAllocation.js';

/**
 * Pure FIFO planner for netting multiple COBRAR and PAGAR debts in the same currency.
 */
export function planMultiDebtCompensation({
  receivableDebts = [],
  payableDebts = [],
  amount = null,
  decimals = 2,
}) {
  const factor = 10 ** decimals;

  const getUnits = debt => Math.round(getDebtRemainingAmount(debt) * factor);

  const totalRecUnits = receivableDebts.reduce((sum, d) => sum + getUnits(d), 0);
  const totalPayUnits = payableDebts.reduce((sum, d) => sum + getUnits(d), 0);
  const maxUnits = Math.min(totalRecUnits, totalPayUnits);

  const requestedUnits = amount != null && amount !== '' && Number.isFinite(Number(amount)) && Number(amount) > 0
    ? Math.round(Number(amount) * factor)
    : maxUnits;
  const targetUnits = Math.min(requestedUnits, maxUnits);

  const receivableAllocations = allocateDebtFifo(receivableDebts, targetUnits / factor, decimals);
  const payableAllocations = allocateDebtFifo(payableDebts, targetUnits / factor, decimals);

  return {
    totalReceivable: totalRecUnits / factor,
    totalPayable: totalPayUnits / factor,
    maxCompensable: maxUnits / factor,
    totalAmount: targetUnits / factor,
    receivableAllocations,
    payableAllocations,
    remainingReceivableTotal: (totalRecUnits - targetUnits) / factor,
    remainingPayableTotal: (totalPayUnits - targetUnits) / factor,
  };
}

/**
 * Compensate (net out) a receivable debt (COBRAR) with a payable debt (PAGAR)
 * belonging to the same third party without modifying bank or cash balances.
 */
export async function compensateDebts(db, {
  receivableDebtId,
  payableDebtId,
  receivableAmount,
  payableAmount,
  rate = 1,
  rateSource = 'SAME_CURRENCY',
  note = '',
  date = new Date(),
}) {
  const recId = Number(receivableDebtId);
  const payId = Number(payableDebtId);
  const recAmt = Number(receivableAmount);
  const payAmt = Number(payableAmount);

  if (!Number.isFinite(recAmt) || recAmt <= 0) {
    throw new Error('El monto a cobrar debe ser mayor a cero.');
  }
  if (!Number.isFinite(payAmt) || payAmt <= 0) {
    throw new Error('El monto a pagar debe ser mayor a cero.');
  }

  return db.transaction('rw', [db.debts, db.transaction_applications, db.anchors], async () => {
    const receivableDebt = await db.debts.get(recId);
    const payableDebt = await db.debts.get(payId);

    if (!receivableDebt || !payableDebt) {
      throw new Error('Una de las deudas ya no existe.');
    }
    if (receivableDebt.type !== 'COBRAR') {
      throw new Error('La deuda a cobrar debe ser de tipo COBRAR.');
    }
    if (payableDebt.type !== 'PAGAR') {
      throw new Error('La deuda a pagar debe ser de tipo PAGAR.');
    }
    if (receivableDebt.thirdPartyId !== payableDebt.thirdPartyId) {
      throw new Error('Ambas deudas deben pertenecer a la misma persona.');
    }

    for (const [debt, amount] of [[receivableDebt, recAmt], [payableDebt, payAmt]]) {
      const paid = await getDebtPaidAmountInTransaction(db, debt.id);
      const remaining = roundMoney(Number(debt.totalAmount || debt.amount || 0) - paid, 8);
      if (['WRITTEN_OFF', 'CANCELLED', 'SETTLED'].includes(debt.status) || roundMoney(amount, 8) > remaining) {
        throw new Error('La compensación excede el saldo disponible de una de las deudas.');
      }
    }

    const compensationGroupId = `COMP-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const txDate = date instanceof Date ? date : new Date(date + 'T12:00:00');

    // 1. Application for Receivable debt (COBRAR)
    const recNote = note.trim()
      ? `Compensado con deuda por pagar: ${payableDebt.description} — ${note.trim()}`
      : `Compensado con deuda por pagar: ${payableDebt.description}`;

    await db.transaction_applications.add({
      transactionId: `${compensationGroupId}-REC`,
      targetType: 'DEBT',
      targetId: recId,
      kind: 'DEBT_PAYMENT',
      sourceAmount: payAmt,
      sourceCurrency: payableDebt.currency,
      targetAmount: recAmt,
      targetCurrency: receivableDebt.currency,
      rateSource,
      note: recNote,
      compensationGroupId,
      createdAt: txDate,
    });

    // 2. Application for Payable debt (PAGAR)
    const payNote = note.trim()
      ? `Compensado con deuda por cobrar: ${receivableDebt.description} — ${note.trim()}`
      : `Compensado con deuda por cobrar: ${receivableDebt.description}`;

    await db.transaction_applications.add({
      transactionId: `${compensationGroupId}-PAY`,
      targetType: 'DEBT',
      targetId: payId,
      kind: 'DEBT_PAYMENT',
      sourceAmount: recAmt,
      sourceCurrency: receivableDebt.currency,
      targetAmount: payAmt,
      targetCurrency: payableDebt.currency,
      rateSource,
      note: payNote,
      compensationGroupId,
      createdAt: txDate,
    });

    // 3. Refresh both debts and installment anchors
    await refreshDebtInTransaction(db, recId);
    await refreshDebtInTransaction(db, payId);

    return {
      compensationGroupId,
      receivableDebtId: recId,
      payableDebtId: payId,
    };
  });
}

/**
 * Compensate (net out) multiple same-currency COBRAR and PAGAR debts of the same third party
 * in a single atomic transaction, sharing one compensationGroupId for 1-click atomic reversal.
 */
export async function compensateMultipleDebts(db, {
  thirdPartyId,
  receivableDebtIds = [],
  payableDebtIds = [],
  amount = null,
  note = '',
  date = new Date(),
}) {
  const recIds = [...new Set(receivableDebtIds.map(Number).filter(Boolean))];
  const payIds = [...new Set(payableDebtIds.map(Number).filter(Boolean))];
  if (recIds.length === 0 || payIds.length === 0) {
    throw new Error('Selecciona al menos una deuda por cobrar y una por pagar.');
  }

  return db.transaction('rw', [db.debts, db.transaction_applications, db.anchors, db.currencies], async () => {
    const currencies = await db.currencies.toArray();
    const recDebtsRaw = await Promise.all(recIds.map(id => db.debts.get(id)));
    const payDebtsRaw = await Promise.all(payIds.map(id => db.debts.get(id)));

    if (recDebtsRaw.some(d => !d) || payDebtsRaw.some(d => !d)) {
      throw new Error('Una de las deudas seleccionadas ya no existe.');
    }

    const resolvedTpId = Number(thirdPartyId || recDebtsRaw[0].thirdPartyId);
    const currency = recDebtsRaw[0].currency;

    for (const debt of recDebtsRaw) {
      if (debt.type !== 'COBRAR') throw new Error('Todas las deudas a cobrar deben ser de tipo COBRAR.');
      if (debt.thirdPartyId !== resolvedTpId) throw new Error('Todas las deudas deben pertenecer a la misma persona.');
      if (debt.currency !== currency) throw new Error('La compensación múltiple requiere deudas en la misma moneda.');
      if (['WRITTEN_OFF', 'CANCELLED', 'SETTLED'].includes(debt.status)) {
        throw new Error(`La deuda "${debt.description}" ya no está abierta.`);
      }
    }
    for (const debt of payDebtsRaw) {
      if (debt.type !== 'PAGAR') throw new Error('Todas las deudas a pagar deben ser de tipo PAGAR.');
      if (debt.thirdPartyId !== resolvedTpId) throw new Error('Todas las deudas deben pertenecer a la misma persona.');
      if (debt.currency !== currency) throw new Error('La compensación múltiple requiere deudas en la misma moneda.');
      if (['WRITTEN_OFF', 'CANCELLED', 'SETTLED'].includes(debt.status)) {
        throw new Error(`La deuda "${debt.description}" ya no está abierta.`);
      }
    }

    const enrichRemaining = async debt => {
      const paid = await getDebtPaidAmountInTransaction(db, debt.id);
      const remaining = Math.max(0, roundMoney(Number(debt.totalAmount || debt.amount || 0) - paid, 8));
      return { ...debt, paidAmount: paid, remaining };
    };

    const recDebts = (await Promise.all(recDebtsRaw.map(enrichRemaining))).filter(d => d.remaining > 0);
    const payDebts = (await Promise.all(payDebtsRaw.map(enrichRemaining))).filter(d => d.remaining > 0);
    const decimals = getCurrencyDecimals(currency, currencies);

    const plan = planMultiDebtCompensation({
      receivableDebts: recDebts,
      payableDebts: payDebts,
      amount,
      decimals,
    });

    if (plan.maxCompensable <= 0 || plan.totalAmount <= 0) {
      throw new Error('No hay saldo compensable entre las deudas seleccionadas.');
    }
    if (amount != null && amount !== '' && roundMoney(Number(amount), decimals) > plan.maxCompensable) {
      throw new Error(`El monto excede el máximo compensable (${plan.maxCompensable.toFixed(decimals)} ${currency}).`);
    }

    const compensationGroupId = `COMP-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const txDate = date instanceof Date ? date : new Date(date + 'T12:00:00');
    const trimmedNote = note.trim();

    const paySummary = plan.payableAllocations.length === 1
      ? plan.payableAllocations[0].description
      : `${plan.payableAllocations.length} deudas por pagar`;
    const recSummary = plan.receivableAllocations.length === 1
      ? plan.receivableAllocations[0].description
      : `${plan.receivableAllocations.length} deudas por cobrar`;

    for (const alloc of plan.receivableAllocations) {
      const recNote = trimmedNote
        ? `Compensado con ${paySummary} — ${trimmedNote}`
        : `Compensado con ${paySummary}`;
      await db.transaction_applications.add({
        transactionId: `${compensationGroupId}-REC-${alloc.debtId}`,
        targetType: 'DEBT',
        targetId: alloc.debtId,
        kind: 'DEBT_PAYMENT',
        sourceAmount: alloc.appliedAmount,
        sourceCurrency: currency,
        targetAmount: alloc.appliedAmount,
        targetCurrency: currency,
        rateSource: 'SAME_CURRENCY',
        note: recNote,
        compensationGroupId,
        createdAt: txDate,
      });
    }

    for (const alloc of plan.payableAllocations) {
      const payNote = trimmedNote
        ? `Compensado con ${recSummary} — ${trimmedNote}`
        : `Compensado con ${recSummary}`;
      await db.transaction_applications.add({
        transactionId: `${compensationGroupId}-PAY-${alloc.debtId}`,
        targetType: 'DEBT',
        targetId: alloc.debtId,
        kind: 'DEBT_PAYMENT',
        sourceAmount: alloc.appliedAmount,
        sourceCurrency: currency,
        targetAmount: alloc.appliedAmount,
        targetCurrency: currency,
        rateSource: 'SAME_CURRENCY',
        note: payNote,
        compensationGroupId,
        createdAt: txDate,
      });
    }

    const affectedIds = [
      ...plan.receivableAllocations.map(a => a.debtId),
      ...plan.payableAllocations.map(a => a.debtId),
    ];
    for (const id of affectedIds) {
      await refreshDebtInTransaction(db, id);
    }

    return {
      compensationGroupId,
      currency,
      totalAmount: plan.totalAmount,
      receivableAllocations: plan.receivableAllocations,
      payableAllocations: plan.payableAllocations,
    };
  });
}

export function unlinkDebtCompensation(db, compensationGroupId) {
  return db.transaction('rw', [db.debts, db.transaction_applications, db.anchors], async () => {
    if (!compensationGroupId) throw new Error('Selecciona una compensación.');
    const applications = await db.transaction_applications
      .filter(app => app.compensationGroupId === compensationGroupId).toArray();
    const ids = new Set(applications.map(app => app.targetId));
    if (applications.length < 2 || ids.size < 2 || applications.some(app => app.kind !== 'DEBT_PAYMENT' || app.targetType !== 'DEBT')) {
      throw new Error('La compensación no conserva sus aplicaciones válidas.');
    }
    const affectedDebts = await Promise.all([...ids].map(id => db.debts.get(id)));
    const hasRec = affectedDebts.some(d => d?.type === 'COBRAR');
    const hasPay = affectedDebts.some(d => d?.type === 'PAGAR');
    if (!hasRec || !hasPay) {
      throw new Error('La compensación no conserva ambos lados (por cobrar y por pagar).');
    }
    await db.transaction_applications.bulkDelete(applications.map(app => app.id));
    for (const id of ids) await refreshDebtInTransaction(db, id);
  });
}
