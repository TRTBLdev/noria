import { roundMoney } from '../utils/moneyAllocation.js';
import { getDebtPaidAmountInTransaction, refreshDebtInTransaction } from './transactionApplications.js';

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

export function unlinkDebtCompensation(db, compensationGroupId) {
  return db.transaction('rw', [db.debts, db.transaction_applications, db.anchors], async () => {
    if (!compensationGroupId) throw new Error('Selecciona una compensación.');
    const applications = await db.transaction_applications
      .filter(app => app.compensationGroupId === compensationGroupId).toArray();
    const ids = new Set(applications.map(app => app.targetId));
    if (applications.length !== 2 || ids.size !== 2 || applications.some(app => app.kind !== 'DEBT_PAYMENT' || app.targetType !== 'DEBT')) {
      throw new Error('La compensación no conserva sus dos aplicaciones.');
    }
    await db.transaction_applications.bulkDelete(applications.map(app => app.id));
    for (const id of ids) await refreshDebtInTransaction(db, id);
  });
}
