import { assignGroupMembers, buildTopicDebtGroups } from '../utils/debtGrouping.js';
import { allocateDebtFifo } from '../utils/debtFifo.js';
import { reparentExpenseFee } from './operationFees.js';
import { convertAmountToBase, getParityUnitsPerBase } from '../utils/currency.js';
import { getDebtRemainingAmount, getIncomeDebtRemainder, INCOME_REMAINDER_ACTIONS, validateMultiDebtAllocation } from '../utils/debtAllocation.js';
import { allocateAmount, distributeLotConsumptions, getCurrencyDecimals, roundMoney } from '../utils/moneyAllocation.js';
import { consumeCurrencyLots, createCurrencyLot, parseLotConsumption, stringifyLotConsumption } from './currencyLots.js';
import { findGoalPeriodForDate, refreshGoalPeriodInTransaction } from './spendingGoals.js';

export const APPLICATION_TARGETS = {
  DEBT: 'DEBT',
  SPENDING_GOAL: 'SPENDING_GOAL',
};

export const APPLICATION_KINDS = {
  DEBT_ORIGIN: 'DEBT_ORIGIN',
  DEBT_PAYMENT: 'DEBT_PAYMENT',
  GOAL_PROGRESS: 'GOAL_PROGRESS',
};

export const OUTGOING_REMAINDER_ACTIONS = {
  CREATE_RECEIVABLE: 'CREATE_RECEIVABLE',
  PERSONAL_EXPENSE: 'PERSONAL_EXPENSE',
};

const positive = value => Number.isFinite(Number(value)) && Number(value) > 0;

export function isPersonalExpenseTransaction(transaction) {
  return transaction?.type === 'OUT' && !transaction.isPayerShare && !transaction.isThirdPartyExpenseReimbursement
    && !['DEBT_PAYMENT', 'RECEIVABLE_ADVANCE', 'LOAN_DISBURSEMENT'].includes(transaction.cashflowKind);
}

export function getPersonalExpensePortion(transaction) {
  if (isPersonalExpenseTransaction(transaction)) return transaction;
  if (!['RECEIVABLE_ADVANCE', 'DEBT_PAYMENT'].includes(transaction?.cashflowKind) || !transaction.personalExpenseRemainder) return null;
  return { ...transaction, ...transaction.personalExpenseRemainder };
}

export function isBudgetIncomeTransaction(transaction) {
  return transaction?.type === 'IN' && !['LOAN_PROCEEDS', 'DEBT_PAYMENT'].includes(transaction.cashflowKind);
}

export function getBudgetIncomePortion(transaction) {
  if (isBudgetIncomeTransaction(transaction)) return transaction;
  if (transaction?.type !== 'IN' || !transaction.personalIncomeRemainder) return null;
  return { ...transaction, ...transaction.personalIncomeRemainder, debtId: null };
}

export function isOpenReceivable(debt) {
  return debt?.type === 'COBRAR' && !['SETTLED', 'WRITTEN_OFF', 'CANCELLED'].includes(debt.status)
    && roundMoney(Number(debt.totalAmount || debt.amount || 0) - Number(debt.paidAmount || 0), 8) > 0;
}

export function isOpenPayable(debt) {
  return debt?.type === 'PAGAR' && !['SETTLED', 'WRITTEN_OFF', 'CANCELLED'].includes(debt.status)
    && roundMoney(Number(debt.totalAmount || debt.amount || 0) - Number(debt.paidAmount || 0), 8) > 0;
}

function getDebtTotal(debt, applications) {
  if (debt.generatedFromIncomeRemainder) {
    return roundMoney(applications.filter(app => app.kind === APPLICATION_KINDS.DEBT_ORIGIN)
      .reduce((sum, app) => sum + Number(app.targetAmount || 0), 0), 8);
  }
  if (debt.incomeOriginPrincipal != null) {
    const originTotal = applications
      .filter(app => app.kind === APPLICATION_KINDS.DEBT_ORIGIN && app.isIncomeOrigin)
      .reduce((sum, app) => sum + Number(app.targetAmount || 0), 0);
    return roundMoney((debt.incomeOriginPrincipal || 0) + originTotal, 8);
  }
  if (!debt.generatedFromReceipt && debt.expenseOriginPrincipal == null) {
    return Number(debt.totalAmount || debt.amount || 0);
  }
  const originTotal = applications
    .filter(app => app.kind === 'DEBT_ORIGIN' && (debt.generatedFromReceipt || app.isExpenseOrigin))
    .reduce((sum, app) => sum + Number(app.targetAmount || 0), 0);
  return roundMoney((debt.expenseOriginPrincipal || 0) + originTotal, 8);
}

export async function assertDebtOriginRemoval(database, debtId, removedIds) {
  const debt = await database.debts.get(debtId);
  if (!debt) return;
  const applications = await database.transaction_applications.where('[targetType+targetId]').equals(['DEBT', debtId]).toArray();
  const remaining = applications.filter(app => !removedIds.has(app.id));
  const payments = remaining.filter(app => app.kind === 'DEBT_PAYMENT');
  const paid = roundMoney(payments.reduce((sum, app) => sum + Number(app.targetAmount || 0), 0), 8);
  const accumulatesExpenses = debt.expenseOriginPrincipal != null || applications.some(app => app.isExpenseOrigin);
  const accumulatesIncomes = debt.incomeOriginPrincipal != null || debt.generatedFromIncomeRemainder || applications.some(app => app.isIncomeOrigin);

  if (accumulatesExpenses && getDebtTotal(debt, remaining) < paid) {
    throw new Error('El nuevo total no cubre los cobros registrados. Desvincula primero el cobro o la compensación.');
  }
  if (accumulatesIncomes && getDebtTotal(debt, remaining) < paid) {
    throw new Error('El saldo a favor ya se utilizó. Desvincula primero sus gastos o compensaciones.');
  }
  if (!accumulatesExpenses && !accumulatesIncomes && payments.length > 0) {
    throw new Error('La deuda originada ya tiene cobros registrados. Reviértelos antes de separar su origen.');
  }
}

export function getImplicitRate(application) {
  if (positive(application?.appliedRate)) return Number(application.appliedRate);
  const source = Number(application?.sourceAmount);
  const target = Number(application?.targetAmount);
  return positive(source) && positive(target) ? source / target : null;
}

export function resolveApplicationEquivalent({
  transaction,
  targetCurrency,
  baseCurrency,
  currencies = [],
  manualTargetAmount = null,
}) {
  if (!transaction || !positive(transaction.amount) || !transaction.currency) {
    throw new Error('La transacción no contiene un monto aplicable.');
  }
  if (!targetCurrency) throw new Error('El destino no tiene una moneda configurada.');

  const sourceAmount = Number(transaction.amount);
  const sourceCurrency = transaction.currency;
  if (sourceCurrency === targetCurrency) {
    return { sourceAmount, sourceCurrency, targetAmount: sourceAmount, targetCurrency, rateSource: 'SAME_CURRENCY' };
  }

  if (positive(manualTargetAmount)) {
    return {
      sourceAmount,
      sourceCurrency,
      targetAmount: Number(manualTargetAmount),
      targetCurrency,
      rateSource: 'MANUAL',
    };
  }

  if (transaction.invoiceCurrency === targetCurrency && positive(transaction.invoiceSettlementAmount)) {
    return {
      sourceAmount,
      sourceCurrency,
      targetAmount: Number(transaction.invoiceSettlementAmount),
      targetCurrency,
      rateSource: 'INVOICE',
    };
  }

  const storedBaseAmount = transaction.baseCurrency === baseCurrency && positive(transaction.baseAmount)
    ? Number(transaction.baseAmount)
    : null;
  const calculatedBaseAmount = storedBaseAmount ?? convertAmountToBase(
    sourceAmount,
    sourceCurrency,
    baseCurrency,
    [],
    currencies
  );

  if (targetCurrency === baseCurrency && positive(calculatedBaseAmount)) {
    return {
      sourceAmount,
      sourceCurrency,
      targetAmount: calculatedBaseAmount,
      targetCurrency,
      rateSource: transaction.lotConsumption ? 'FIFO' : 'PARITY',
    };
  }

  const targetUnitsPerBase = getParityUnitsPerBase(targetCurrency, currencies);
  if (targetUnitsPerBase && positive(calculatedBaseAmount)) {
    return {
      sourceAmount,
      sourceCurrency,
      targetAmount: calculatedBaseAmount * targetUnitsPerBase,
      targetCurrency,
      rateSource: transaction.lotConsumption ? 'FIFO_PARITY' : 'PARITY',
    };
  }

  throw new Error(`Indica el equivalente de ${sourceAmount} ${sourceCurrency} en ${targetCurrency}.`);
}

export async function getDebtPaidAmountInTransaction(database, debtId) {
  const applications = await database.transaction_applications
    .where('[targetType+targetId]').equals(['DEBT', debtId])
    .filter(application => application.kind === 'DEBT_PAYMENT')
    .toArray();
  return applications.reduce((sum, application) => sum + (Number(application.targetAmount) || 0), 0);
}

export async function refreshDebtInTransaction(database, debtId) {
  const debt = await database.debts.get(debtId);
  if (!debt) return null;
  const applications = await database.transaction_applications
    .where('[targetType+targetId]').equals(['DEBT', debtId])
    .toArray();
  const paidAmount = roundMoney(applications
    .filter(application => application.kind === 'DEBT_PAYMENT')
    .reduce((sum, application) => sum + (Number(application.targetAmount) || 0), 0), 8);
  const totalAmount = getDebtTotal(debt, applications);
  const hasExpenseOrigins = applications.some(app => app.kind === 'DEBT_ORIGIN' && app.isExpenseOrigin);
  const expenseOriginPrincipal = hasExpenseOrigins || debt.generatedFromExpense ? debt.expenseOriginPrincipal : null;
  const hasIncomeOrigins = applications.some(app => app.kind === 'DEBT_ORIGIN' && app.isIncomeOrigin);
  const incomeOriginPrincipal = hasIncomeOrigins ? debt.incomeOriginPrincipal : null;
  const status = totalAmount > 0 && paidAmount >= totalAmount
    ? 'SETTLED'
    : (debt.status === 'WRITTEN_OFF' ? 'WRITTEN_OFF' : 'ACTIVE');
  await database.debts.update(debtId, {
    amount: totalAmount,
    totalAmount,
    paidAmount,
    ...(hasExpenseOrigins || debt.hasExpenseOrigins ? { hasExpenseOrigins, expenseOriginPrincipal } : {}),
    ...(hasIncomeOrigins || debt.incomeOriginPrincipal != null ? { incomeOriginPrincipal } : {}),
    status,
    settledDate: status === 'SETTLED' ? (debt.settledDate || new Date()) : null,
  });

  const anchors = await database.anchors.filter(anchor => anchor.debtId === debtId).toArray();
  const ordered = anchors.sort((left, right) => (left.installmentNumber ?? 0) - (right.installmentNumber ?? 0));
  let coveredBefore = 0;
  for (const anchor of ordered) {
    const anchorAmount = Number(anchor.amount) || 0;
    const appliedAmount = Math.max(0, Math.min(anchorAmount, paidAmount - coveredBefore));
    await database.anchors.update(anchor.id, {
      appliedAmount,
      status: anchorAmount > 0 && appliedAmount >= anchorAmount - 0.001 ? 'PAID' : 'PENDING',
    });
    coveredBefore += anchorAmount;
  }
  return { ...debt, totalAmount, paidAmount, status, hasExpenseOrigins, expenseOriginPrincipal };
}

export async function addApplicationInTransaction(database, {
  transaction,
  targetType,
  targetId,
  kind,
  manualTargetAmount = null,
  targetAmountOverride = null,
  sourceAmountOverride = null,
  rateSourceOverride = null,
  appliedRate = null,
  allocationOrder = null,
  allowMultiple = false,
  note = null,
  baseCurrency,
  currencies = [],
  periodId = null,
  isExpenseOrigin = false,
  isIncomeOrigin = false,
  incomeRemainderAction = null,
  outgoingRemainderAction = null,
}) {
  if (transaction?.isOperationFee || transaction?.isTransferFee) {
    throw new Error('La comisión se gestiona desde la operación principal.');
  }
  if (transaction?.paymentOrigin === 'THIRD_PARTY' && (targetType === APPLICATION_TARGETS.DEBT || transaction.isPayerShare)) {
    throw new Error('El gasto pagado por un tercero no se puede aplicar a ese destino.');
  }
  if (!transaction?.id) throw new Error('La transacción debe guardarse antes de vincularla.');
  const existingApps = await database.transaction_applications.where('transactionId').equals(transaction.id).toArray();

  if (!allowMultiple && existingApps.length > 0) {
    throw new Error('Esta transacción ya tiene un destino. Divídela para usar otro.');
  }
  if (targetType === APPLICATION_TARGETS.SPENDING_GOAL && existingApps.length > 0) {
    throw new Error('Esta transacción ya tiene un destino. Divídela para usar otro.');
  }
  if (existingApps.some(item => item.targetType === APPLICATION_TARGETS.SPENDING_GOAL)) {
    throw new Error('Esta transacción ya tiene un destino. Divídela para usar otro.');
  }

  if (targetType === APPLICATION_TARGETS.DEBT) {
    const debt = await database.debts.get(targetId);
    if (!debt) throw new Error('La deuda seleccionada ya no existe.');
    if (existingApps.some(item => item.targetType === targetType && item.targetId === debt.id && item.kind === kind)) {
      throw new Error('Esta deuda ya está vinculada a la transacción.');
    }
    if (kind === APPLICATION_KINDS.DEBT_PAYMENT) {
      if (['SETTLED', 'WRITTEN_OFF', 'CANCELLED'].includes(debt.status)) throw new Error('La deuda ya no está abierta.');
      const compatible = (debt.type === 'PAGAR' && transaction.type === 'OUT')
        || (debt.type === 'COBRAR' && transaction.type === 'IN');
      if (!compatible) throw new Error('El sentido de la transacción no corresponde con el tipo de deuda.');
    }
    if (kind === APPLICATION_KINDS.DEBT_ORIGIN) {
      const compatibleOrigin = (debt.type === 'COBRAR' && transaction.type === 'OUT')
        || (debt.type === 'PAGAR' && transaction.type === 'IN');
      if (!compatibleOrigin) throw new Error('El sentido de la transacción no corresponde con el origen de la deuda.');
    }

    const equivalent = positive(targetAmountOverride)
      ? {
          sourceAmount: positive(sourceAmountOverride) ? Number(sourceAmountOverride) : Number(transaction.amount),
          sourceCurrency: transaction.currency,
          targetAmount: Number(targetAmountOverride),
          targetCurrency: debt.currency,
          rateSource: rateSourceOverride || 'RECOGNIZED_AMOUNT',
        }
      : resolveApplicationEquivalent({
          transaction,
          targetCurrency: debt.currency,
          baseCurrency,
          currencies,
          manualTargetAmount,
        });

    if (allowMultiple) {
      const existingSourceSum = existingApps.reduce((sum, item) => sum + (Number(item.sourceAmount) || 0), 0);
      const capacity = positive(transaction.paymentPrincipalAmount)
        ? Number(transaction.paymentPrincipalAmount)
        : Number(transaction.amount);
      if (existingSourceSum + equivalent.sourceAmount > capacity + 0.005) {
        throw new Error('La suma asignada a las deudas excede el monto disponible de la fracción.');
      }
    }

    if (kind === APPLICATION_KINDS.DEBT_PAYMENT) {
      const paid = await getDebtPaidAmountInTransaction(database, debt.id);
      const remaining = Math.max(0, roundMoney(Number(debt.totalAmount || debt.amount || 0) - paid, 8));
      if (roundMoney(equivalent.targetAmount, 8) > remaining) {
        const error = new Error(`El equivalente excede el saldo de la deuda por ${(equivalent.targetAmount - remaining).toFixed(2)} ${debt.currency}. Elige el destino del excedente.`);
        error.code = 'DEBT_OVERPAYMENT';
        error.remainingAmount = remaining;
        error.equivalent = equivalent;
        throw error;
      }
    }

    const resolvedAppliedRate = positive(appliedRate)
      ? Number(appliedRate)
      : (equivalent.sourceCurrency === equivalent.targetCurrency
        ? 1
        : (positive(equivalent.targetAmount) ? Number((equivalent.sourceAmount / equivalent.targetAmount).toFixed(6)) : null));

    const firstPrev = existingApps[0];
    const applicationId = await database.transaction_applications.add({
      transactionId: transaction.id,
      targetType,
      targetId: debt.id,
      kind,
      ...equivalent,
      ...(isExpenseOrigin ? { isExpenseOrigin } : {}),
      ...(isIncomeOrigin ? { isIncomeOrigin } : {}),
      ...(incomeRemainderAction ? { incomeRemainderAction } : {}),
      ...(outgoingRemainderAction ? { outgoingRemainderAction } : {}),
      appliedRate: resolvedAppliedRate,
      allocationOrder,
      previousCashflowKind: firstPrev?.previousCashflowKind ?? (transaction.cashflowKind || null),
      previousTagId: firstPrev?.previousTagId ?? (transaction.tagId ?? null),
      previousPillar: firstPrev?.previousPillar ?? (transaction.pillar ?? null),
      note: note || null,
      createdAt: transaction.date || new Date(),
    });

    const totalCount = existingApps.length + 1;
    const hasPaymentApp = kind === APPLICATION_KINDS.DEBT_PAYMENT
      || existingApps.some(item => item.kind === APPLICATION_KINDS.DEBT_PAYMENT);

    if (hasPaymentApp) {
      await database.transactions.update(transaction.id, {
        applicationId: totalCount === 1 ? applicationId : null,
        debtId: totalCount === 1 ? debt.id : null,
        applicationCount: totalCount,
        cashflowKind: 'DEBT_PAYMENT',
        tagId: null,
        pillar: null,
      });
    } else {
      const isAdvance = debt.type === 'COBRAR' && (isExpenseOrigin || transaction.receiptId || transaction.cashflowKind !== 'LOAN_DISBURSEMENT');
      const originCashflowKind = isAdvance
        ? 'RECEIVABLE_ADVANCE' : (transaction.cashflowKind || (debt.type === 'PAGAR' ? 'LOAN_PROCEEDS' : 'LOAN_DISBURSEMENT'));
      await database.transactions.update(transaction.id, {
        applicationId,
        debtId: debt.id,
        applicationCount: totalCount,
        cashflowKind: originCashflowKind,
        ...(isAdvance ? { tagId: null, pillar: null } : {}),
      });
    }

    await refreshDebtInTransaction(database, debt.id);
    return database.transaction_applications.get(applicationId);
  }

  if (targetType === APPLICATION_TARGETS.SPENDING_GOAL) {
    if (transaction.paymentOrigin === 'THIRD_PARTY' || transaction.type !== 'OUT') throw new Error('Solo los gastos pueden avanzar un objetivo de gasto.');
    const goal = await database.spending_goals.get(targetId);
    if (!goal || goal.status === 'ARCHIVED') throw new Error('El objetivo de gasto no está disponible.');
    const period = periodId
      ? await database.spending_goal_periods.get(periodId)
      : await findGoalPeriodForDate(database, goal, transaction.date);
    if (!period) throw new Error('La fecha de la transacción no pertenece a un período del objetivo.');
    const equivalent = resolveApplicationEquivalent({
      transaction,
      targetCurrency: goal.currency,
      baseCurrency,
      currencies,
      manualTargetAmount,
    });
    const applicationId = await database.transaction_applications.add({
      transactionId: transaction.id,
      targetType,
      targetId: goal.id,
      kind: APPLICATION_KINDS.GOAL_PROGRESS,
      periodId: period.id,
      ...equivalent,
      appliedRate: equivalent.sourceCurrency === equivalent.targetCurrency
        ? 1
        : (positive(equivalent.targetAmount) ? Number((equivalent.sourceAmount / equivalent.targetAmount).toFixed(6)) : null),
      previousCashflowKind: transaction.cashflowKind || null,
      previousTagId: transaction.tagId ?? null,
      previousPillar: transaction.pillar ?? null,
      note: note || null,
      createdAt: transaction.date || new Date(),
    });
    await database.transactions.update(transaction.id, { applicationId, applicationCount: 1 });
    await refreshGoalPeriodInTransaction(database, period.id);
    return database.transaction_applications.get(applicationId);
  }
  throw new Error('El tipo de destino no es compatible.');
}

export function applyExpenseReceivable(database, {
  transactionId,
  thirdPartyId,
  targetId,
  createNew = false,
  sourceAmount,
  manualTargetAmount,
  description = '',
  topic = '', creating, memberIds,
  replaceExisting = false,
}) {
  return database.transaction('rw', [database.transactions, database.transaction_applications, database.debts,
    database.anchors, database.third_parties, database.currencies, database.spending_goals, database.spending_goal_periods], async () => {
    let transaction = await database.transactions.get(transactionId);
    if (!transaction) throw new Error('La transacción ya no existe.');
    if (replaceExisting) {
      const existingCount = await database.transaction_applications.where('transactionId').equals(transactionId).count();
      if (existingCount > 0) {
        await unlinkApplicationsInTransaction(database, transactionId);
        transaction = await database.transactions.get(transactionId);
      }
    }
    if (!isPersonalExpenseTransaction(transaction) || transaction.isOperationFee || transaction.isTransferFee || transaction.paymentOrigin === 'THIRD_PARTY' || transaction.accountId == null
        || await database.transaction_applications.where('transactionId').equals(transactionId).count()) {
      throw new Error('Selecciona un gasto propio sin otros vínculos.');
    }

    const person = await database.third_parties.get(Number(thirdPartyId));
    if (!person) throw new Error('Selecciona la persona que debe este gasto.');
    const currencies = await database.currencies.toArray();
    const sourceDecimals = getCurrencyDecimals(transaction.currency, currencies);
    const total = roundMoney(transaction.amount, sourceDecimals);
    const amount = roundMoney(Number(sourceAmount ?? total), sourceDecimals);
    if (!positive(amount) || amount > total) throw new Error('Indica un importe mayor a cero que no exceda el gasto.');

    let debt;
    if (targetId) {
      debt = await database.debts.get(Number(targetId));
      if (!isOpenReceivable(debt) || debt.thirdPartyId !== person.id || debt.isRecurring
          || await database.anchors.where('debtId').equals(debt.id).count()) {
        throw new Error('Selecciona una deuda abierta sin cuotas de la misma persona.');
      }
    } else {
      await assignGroupMembers(database, person.id, { topic, creating, memberIds });
      const open = await database.debts.where('thirdPartyId').equals(person.id).filter(isOpenReceivable).first();
      if (open && !createNew) throw new Error('Elige si quieres sumar a una deuda existente o crear otra.');
      const newId = await database.debts.add({
        type: 'COBRAR', thirdPartyId: person.id, currency: transaction.currency, amount: 0, totalAmount: 0,
        paidAmount: 0, status: 'ACTIVE', expenseOriginPrincipal: 0, generatedFromExpense: true,
        description: description?.trim() || transaction.description || 'Gasto por cobrar',
        topic: topic?.trim() || null,
        createdAt: transaction.date || new Date(), dueDate: null,
      });
      debt = await database.debts.get(newId);
    }

    const crossCurrency = transaction.currency !== debt.currency;
    const destinationAmount = crossCurrency
      ? roundMoney(Number(manualTargetAmount), getCurrencyDecimals(debt.currency, currencies)) : amount;
    if (!positive(destinationAmount)) throw new Error('Indica un equivalente positivo en la moneda de la deuda.');
    if (!debt.generatedFromReceipt && debt.expenseOriginPrincipal == null) {
      await database.debts.update(debt.id, { expenseOriginPrincipal: Number(debt.totalAmount || debt.amount || 0) });
    }

    const remainder = roundMoney(total - amount, sourceDecimals);
    const application = await addApplicationInTransaction(database, {
      transaction, targetType: APPLICATION_TARGETS.DEBT, targetId: debt.id, kind: APPLICATION_KINDS.DEBT_ORIGIN,
      isExpenseOrigin: true, sourceAmountOverride: amount, targetAmountOverride: destinationAmount,
      rateSourceOverride: crossCurrency ? 'MANUAL' : 'SAME_CURRENCY',
    });
    if (remainder > 0) {
      await database.transactions.update(transaction.id, {
        personalExpenseRemainder: {
          amount: remainder, tagId: transaction.tagId ?? null, pillar: transaction.pillar ?? null,
          baseAmount: Number.isFinite(transaction.baseAmount) ? roundMoney(transaction.baseAmount * remainder / total, 6) : null,
        },
      });
    }
    return application;
  });
}

export function applyIncomePayable(database, {
  transactionId,
  thirdPartyId,
  targetId = null,
  createNew = false,
  sourceAmount,
  manualTargetAmount,
  description = '',
  topic = '', creating, memberIds,
}) {
  return database.transaction('rw', [database.transactions, database.transaction_applications, database.debts,
    database.anchors, database.third_parties, database.currencies], async () => {
    const transaction = await database.transactions.get(transactionId);
    if (!isBudgetIncomeTransaction(transaction) || transaction.isOperationFee || transaction.isTransferFee
        || transaction.accountId == null || transaction.receiptId || transaction.splitGroupId
        || await database.transaction_applications.where('transactionId').equals(transactionId).count()) {
      throw new Error('Selecciona un ingreso libre sin otros vínculos.');
    }

    const person = await database.third_parties.get(Number(thirdPartyId));
    if (!person) throw new Error('Selecciona la persona a favor de quien queda este saldo.');
    const currencies = await database.currencies.toArray();
    const sourceDecimals = getCurrencyDecimals(transaction.currency, currencies);
    const total = roundMoney(transaction.amount, sourceDecimals);
    const amount = roundMoney(Number(sourceAmount ?? total), sourceDecimals);
    if (!positive(amount) || amount > total) throw new Error('Indica un importe mayor a cero que no exceda el ingreso.');

    let debt;
    if (targetId) {
      debt = await database.debts.get(Number(targetId));
      if (!isOpenPayable(debt) || debt.thirdPartyId !== person.id || debt.isRecurring
          || await database.anchors.where('debtId').equals(debt.id).count()) {
        throw new Error('Selecciona una deuda por pagar abierta sin cuotas de la misma persona.');
      }
    } else {
      await assignGroupMembers(database, person.id, { topic, creating, memberIds });
      const open = await database.debts.where('thirdPartyId').equals(person.id).filter(isOpenPayable).first();
      if (open && !createNew) throw new Error('Elige si quieres sumar a una deuda existente o crear otra.');
      const newId = await database.debts.add({
        type: 'PAGAR',
        thirdPartyId: person.id,
        currency: transaction.currency,
        amount: 0,
        totalAmount: 0,
        paidAmount: 0,
        status: 'ACTIVE',
        generatedFromIncomeRemainder: true,
        description: description?.trim() || transaction.description || `Saldo a favor de ${person.name}`,
        topic: topic?.trim() || null,
        createdAt: transaction.date || new Date(),
        dueDate: null,
      });
      debt = await database.debts.get(newId);
    }

    const crossCurrency = transaction.currency !== debt.currency;
    const destinationAmount = crossCurrency
      ? roundMoney(Number(manualTargetAmount), getCurrencyDecimals(debt.currency, currencies)) : amount;
    if (!positive(destinationAmount)) throw new Error('Indica un equivalente positivo en la moneda de la deuda.');
    if (!debt.generatedFromIncomeRemainder && debt.incomeOriginPrincipal == null) {
      await database.debts.update(debt.id, { incomeOriginPrincipal: Number(debt.totalAmount || debt.amount || 0) });
    }

    const remainder = roundMoney(total - amount, sourceDecimals);
    const application = await addApplicationInTransaction(database, {
      transaction,
      targetType: APPLICATION_TARGETS.DEBT,
      targetId: debt.id,
      kind: APPLICATION_KINDS.DEBT_ORIGIN,
      isIncomeOrigin: true,
      sourceAmountOverride: amount,
      targetAmountOverride: destinationAmount,
      rateSourceOverride: crossCurrency ? 'MANUAL' : 'SAME_CURRENCY',
    });
    if (remainder > 0) {
      const baseAmount = positive(transaction.baseAmount) && transaction.baseCurrency
        ? allocateAmount(transaction.baseAmount, [amount, remainder], 6)[1]
        : null;
      await database.transactions.update(transaction.id, {
        personalIncomeRemainder: { amount: remainder, baseAmount, tagId: transaction.tagId ?? null },
      });
    }
    return application;
  });
}

// Recheck the group inside the write transaction before touching any application.
async function applyPayment(database, options) {
  const { groupTarget: group, transaction } = options;
  if (!group) return addApplicationInTransaction(database, options);
  const debts = await database.debts.where('thirdPartyId').equals(group.thirdPartyId).toArray();
  const current = buildTopicDebtGroups(debts).find(item => item.key === group.key);
  const members = current?.debts.filter(d => d.type === group.type && d.currency === group.currency) || [];
  const currencies = await database.currencies.toArray();
  const decimals = getCurrencyDecimals(group.currency, currencies);
  const total = roundMoney(members.reduce((sum, d) => sum + getDebtRemainingAmount(d), 0), decimals);
  if (!members.some(d => d.id === options.targetId) || total !== roundMoney(group.totalAmount, decimals) ||
      members.length !== group.ids.length || members.some(d => !group.ids.includes(d.id))) {
    throw new Error('El grupo cambió. Vuelve a abrirlo para revisar el saldo.');
  }
  const equivalent = options.targetAmountOverride ? {
    targetAmount: options.targetAmountOverride, sourceAmount: options.sourceAmountOverride,
    rateSource: options.rateSourceOverride,
  } : resolveApplicationEquivalent({ ...options, currencies, targetCurrency: group.currency });
  if (equivalent.targetAmount > total) {
    throw Object.assign(new Error('El importe supera el saldo del grupo.'), {
      code: 'DEBT_OVERPAYMENT', remainingAmount: total, equivalent,
    });
  }
  const rows = allocateDebtFifo(members, equivalent.targetAmount, decimals);
  const amounts = allocateAmount(equivalent.sourceAmount, rows.map(r => r.appliedAmount),
    getCurrencyDecimals(transaction.currency, currencies));
  if (!rows.length || amounts.some(a => !positive(a))) throw new Error('Revisa la precisión del importe a repartir.');
  let payment;
  for (const [i, row] of rows.entries()) {
    payment = await addApplicationInTransaction(database, {
      ...options, targetId: row.debtId, sourceAmountOverride: amounts[i],
      targetAmountOverride: row.appliedAmount, rateSourceOverride: equivalent.rateSource,
      allocationOrder: i + 1, allowMultiple: i > 0,
    });
  }
  return payment;
}

export function registerDebtPayment(database, {
  groupTarget,
  debtId, accountId, instrumentId = null, debtAmount, accountAmount, lotExchangeRate,
  date = new Date(), note = '', description, anchorId = null,
}) {
  return database.transaction('rw', [database.debts, database.transactions, database.accounts, database.lots,
    database.anchors, database.transaction_applications, database.app_config, database.currencies, database.instruments], async () => {
    const debt = await database.debts.get(Number(debtId));
    if (!debt || !['COBRAR', 'PAGAR'].includes(debt.type) || ['SETTLED', 'WRITTEN_OFF', 'CANCELLED'].includes(debt.status)) {
      throw new Error('Selecciona una deuda abierta.');
    }
    const account = await database.accounts.get(Number(accountId));
    if (!account || account.isArchived) throw new Error('Selecciona una cuenta activa.');
    const instrument = instrumentId ? await database.instruments.get(Number(instrumentId)) : null;
    if (instrumentId && instrument?.accountId !== account.id) throw new Error('El medio de pago ya no corresponde a esa cuenta.');
    const baseCurrency = (await database.app_config.get('baseCurrency'))?.value;
    const lotCurrency = (await database.app_config.get('lotCurrency'))?.value;
    const currencies = await database.currencies.toArray();
    const targetAmount = roundMoney(Number(debtAmount), getCurrencyDecimals(debt.currency, currencies));
    const crossCurrency = debt.currency !== account.currency;
    const amount = crossCurrency ? roundMoney(Number(accountAmount), getCurrencyDecimals(account.currency, currencies)) : targetAmount;
    if (!positive(targetAmount) || !positive(amount)) throw new Error('Indica importes mayores a cero.');
    const dateValue = date instanceof Date ? date : new Date(String(date) + 'T12:00:00');
    if (!Number.isFinite(dateValue.getTime())) throw new Error('Selecciona una fecha válida.');

    const isCollection = debt.type === 'COBRAR';
    const txData = {
      date: dateValue, type: isCollection ? 'IN' : 'OUT', amount, currency: account.currency,
      accountId: account.id, instrumentId: instrument?.id ?? null, debtId: debt.id, anchorId,
      description: description || ((isCollection ? 'Cobro: ' : 'Pago: ') + debt.description),
      ...(debt.generatedFromThirdPartyExpense ? { isThirdPartyExpenseReimbursement: true } : {}),
    };
    const converted = convertAmountToBase(amount, account.currency, baseCurrency, [], currencies);
    if (converted !== null) {
      txData.baseAmount = converted;
      txData.baseCurrency = baseCurrency;
    }
    if (account.currency === lotCurrency) {
      if (isCollection) {
        const knownBase = convertAmountToBase(targetAmount, debt.currency, baseCurrency, [], currencies);
        if (knownBase === null && !positive(lotExchangeRate)) throw new Error('Indica una tasa válida para valorar el lote del cobro.');
        txData.baseAmount = knownBase ?? amount / Number(lotExchangeRate);
        txData.baseCurrency = baseCurrency;
      } else {
        const consumed = await consumeCurrencyLots(database, { accountId: account.id, currency: lotCurrency, amount });
        txData.baseAmount = consumed.baseAmount;
        txData.baseCurrency = consumed.baseCurrency;
        txData.lotConsumption = stringifyLotConsumption(consumed.consumptions);
      }
    }

    const transactionId = await database.transactions.add(txData);
    if (isCollection && account.currency === lotCurrency) {
      await createCurrencyLot(database, {
        transactionId, accountId: account.id, currency: lotCurrency, amount,
        costCurrency: baseCurrency, costAmount: txData.baseAmount, date: dateValue, sourceType: 'DEBT_PAYMENT',
      });
    }
    await database.accounts.update(account.id, { balance: account.balance + (isCollection ? amount : -amount) });
    return applyPayment(database, {
      groupTarget,
      transaction: { ...txData, id: transactionId },
      targetType: APPLICATION_TARGETS.DEBT, targetId: debt.id, kind: APPLICATION_KINDS.DEBT_PAYMENT,
      manualTargetAmount: crossCurrency ? targetAmount : null, note: note.trim() || null, baseCurrency, currencies,
    });
  });
}

export async function applyExistingTransaction(database, options) {
  const tables = [
    database.transactions,
    database.transaction_applications,
    database.debts,
    database.anchors,
    database.spending_goals,
    database.spending_goal_periods,
    database.third_parties,
    database.currencies,
  ];
  return database.transaction('rw', tables, async () => {
    const transaction = await database.transactions.get(options.transactionId);
    if (!transaction) throw new Error('La transacción ya no existe.');
    if (transaction.paymentOrigin === 'THIRD_PARTY') {
      throw new Error('Edita el gasto o ticket para cambiar su asignación.');
    }
    try {
      return await applyPayment(database, { ...options, transaction });
    } catch (error) {
      if (error.code !== 'DEBT_OVERPAYMENT' || transaction.receiptId || transaction.splitGroupId) throw error;

      const debt = await database.debts.get(options.targetId);
      if (!debt || error.remainingAmount <= 0) throw error;
      const currencies = options.currencies?.length ? options.currencies : await database.currencies.toArray();
      const { equivalent } = error;
      const split = getIncomeDebtRemainder(equivalent, error.remainingAmount, currencies);
      if (!split || !positive(split.sourceAmount) || !positive(split.remainderSource)) {
        throw new Error('El reparto no se puede representar con la precisión de la moneda de la transacción. Revisa el equivalente.');
      }

      if (transaction.type === 'OUT' && debt.type === 'PAGAR') {
        if (!Object.values(OUTGOING_REMAINDER_ACTIONS).includes(options.remainderAction)) {
          error.message = 'El gasto supera el saldo pendiente. Elige el destino del excedente.';
          throw error;
        }
        const createReceivable = options.remainderAction === OUTGOING_REMAINDER_ACTIONS.CREATE_RECEIVABLE;
        const person = createReceivable && debt.thirdPartyId ? await database.third_parties.get(debt.thirdPartyId) : null;
        if (createReceivable && !person) throw new Error('Asigna un tercero a la deuda por pagar para crear una deuda por cobrar con el excedente.');

        const payment = await applyPayment(database, {
          groupTarget: options.groupTarget,
          transaction,
          targetType: APPLICATION_TARGETS.DEBT,
          targetId: debt.id,
          kind: APPLICATION_KINDS.DEBT_PAYMENT,
          sourceAmountOverride: split.sourceAmount,
          targetAmountOverride: split.targetAmount,
          rateSourceOverride: equivalent.rateSource,
          appliedRate: split.appliedRate,
          allocationOrder: 1,
          outgoingRemainderAction: options.remainderAction,
          note: options.note,
        });

        if (!createReceivable) {
          const baseAmount = positive(transaction.baseAmount) && transaction.baseCurrency
            ? allocateAmount(transaction.baseAmount, [split.sourceAmount, split.remainderSource], 6)[1]
            : null;
          await database.transactions.update(transaction.id, {
            personalExpenseRemainder: {
              amount: split.remainderSource,
              tagId: transaction.tagId ?? null,
              pillar: transaction.pillar ?? null,
              baseAmount,
            },
          });
          return payment;
        }

        const receivableId = await database.debts.add({
          type: 'COBRAR',
          thirdPartyId: person.id,
          description: options.remainderDescription?.trim() || transaction.description || `Saldo a cobrar a ${person.name}`,
          currency: transaction.currency,
          amount: 0,
          totalAmount: 0,
          paidAmount: 0,
          status: 'ACTIVE',
          expenseOriginPrincipal: 0,
          generatedFromExpense: true,
          dueDate: null,
          createdAt: transaction.date || new Date(),
        });
        await addApplicationInTransaction(database, {
          transaction,
          targetType: APPLICATION_TARGETS.DEBT,
          targetId: receivableId,
          kind: APPLICATION_KINDS.DEBT_ORIGIN,
          isExpenseOrigin: true,
          sourceAmountOverride: split.remainderSource,
          targetAmountOverride: split.remainderSource,
          rateSourceOverride: 'SAME_CURRENCY',
          allocationOrder: (options.groupTarget?.ids.length || 1) + 1,
          allowMultiple: true,
        });
        return payment;
      }

      if (transaction.type !== 'IN' || debt.type !== 'COBRAR') throw error;
      if (!Object.values(INCOME_REMAINDER_ACTIONS).includes(options.remainderAction)) {
        error.message = 'El ingreso supera el saldo pendiente. Elige el destino del excedente.';
        throw error;
      }

      const createPayable = options.remainderAction === INCOME_REMAINDER_ACTIONS.CREATE_PAYABLE;
      const person = createPayable && debt.thirdPartyId ? await database.third_parties.get(debt.thirdPartyId) : null;
      if (createPayable && !person) throw new Error('Asigna un tercero a la deuda por cobrar para guardar el saldo a su favor.');

      const payment = await applyPayment(database, {
        groupTarget: options.groupTarget,
        transaction,
        targetType: APPLICATION_TARGETS.DEBT,
        targetId: debt.id,
        kind: APPLICATION_KINDS.DEBT_PAYMENT,
        sourceAmountOverride: split.sourceAmount,
        targetAmountOverride: split.targetAmount,
        rateSourceOverride: equivalent.rateSource,
        appliedRate: split.appliedRate,
        allocationOrder: 1,
        incomeRemainderAction: options.remainderAction,
        note: options.note,
      });

      if (!createPayable) {
        const baseAmount = positive(transaction.baseAmount) && transaction.baseCurrency
          ? allocateAmount(transaction.baseAmount, [split.sourceAmount, split.remainderSource], 6)[1]
          : null;
        await database.transactions.update(transaction.id, {
          personalIncomeRemainder: { amount: split.remainderSource, baseAmount, tagId: transaction.tagId ?? null },
        });
        return payment;
      }

      const payableId = await database.debts.add({
        type: 'PAGAR',
        thirdPartyId: person.id,
        description: `Saldo a favor de ${person.name}`,
        currency: transaction.currency,
        amount: split.remainderSource,
        totalAmount: split.remainderSource,
        paidAmount: 0,
        status: 'ACTIVE',
        generatedFromIncomeRemainder: true,
        dueDate: null,
        createdAt: transaction.date || new Date(),
      });
      await addApplicationInTransaction(database, {
        transaction,
        targetType: APPLICATION_TARGETS.DEBT,
        targetId: payableId,
        kind: APPLICATION_KINDS.DEBT_ORIGIN,
        sourceAmountOverride: split.remainderSource,
        targetAmountOverride: split.remainderSource,
        rateSourceOverride: 'SAME_CURRENCY',
        allocationOrder: (options.groupTarget?.ids.length || 1) + 1,
        allowMultiple: true,
      });
      return payment;
    }
  });
}

export async function unlinkApplicationsInTransaction(database, transactionId, { applicationId = null } = {}) {
  const allApps = await database.transaction_applications.where('transactionId').equals(transactionId).toArray();
  const selected = applicationId != null ? allApps.filter(item => item.id === applicationId) : allApps;
  const groupedIncome = allApps.some(app => app.incomeRemainderAction);
  const groupedOutgoing = allApps.some(app => app.outgoingRemainderAction);
  const toRemove = selected.length && (groupedIncome || groupedOutgoing) ? allApps : selected;
  if (toRemove.length === 0) return false;
  if (toRemove.some(item => item.isLegacy)) {
    throw new Error('Este vínculo heredado no puede separarse de forma segura.');
  }

  const removedIds = new Set(toRemove.map(app => app.id));
  const originDebtIds = new Set(toRemove.filter(app => app.kind === 'DEBT_ORIGIN').map(app => app.targetId));
  for (const debtId of originDebtIds) {
    await assertDebtOriginRemoval(database, debtId, removedIds);
  }

  for (const app of toRemove) {
    await database.transaction_applications.delete(app.id);
  }

  const affectedDebtIds = [...new Set(
    toRemove.filter(item => item.targetType === APPLICATION_TARGETS.DEBT).map(item => item.targetId)
  )];
  for (const debtId of affectedDebtIds) {
    const refreshed = await refreshDebtInTransaction(database, debtId);
    if ((refreshed?.generatedFromReceipt || refreshed?.generatedFromExpense || refreshed?.generatedFromIncomeRemainder)
        && refreshed.totalAmount === 0 && refreshed.paidAmount === 0) {
      await database.anchors.filter(anchor => anchor.debtId === debtId).delete();
      await database.debts.delete(debtId);
    }
  }

  const affectedPeriodIds = [...new Set(toRemove.map(item => item.periodId).filter(Boolean))];
  for (const periodId of affectedPeriodIds) {
    await refreshGoalPeriodInTransaction(database, periodId);
  }

  const remaining = await database.transaction_applications.where('transactionId').equals(transactionId).toArray();
  const tx = await database.transactions.get(transactionId);
  if (tx) {
    if (remaining.length === 0) {
      const first = toRemove[0];
      let restoredCashflowKind = null;
      if (first.kind === APPLICATION_KINDS.GOAL_PROGRESS) {
        restoredCashflowKind = 'EXPENSE';
      } else if (first.kind === APPLICATION_KINDS.DEBT_ORIGIN) {
        restoredCashflowKind = first.previousCashflowKind || null;
      } else {
        restoredCashflowKind = first.previousCashflowKind && first.previousCashflowKind !== 'DEBT_PAYMENT'
          ? first.previousCashflowKind
          : (tx.receiptId ? 'EXPENSE' : null);
      }
      await database.transactions.update(transactionId, {
        applicationId: null,
        debtId: null,
        applicationCount: 0,
        cashflowKind: restoredCashflowKind,
        ...(first.isExpenseOrigin || groupedOutgoing ? { personalExpenseRemainder: null } : {}),
        ...(groupedIncome || first.isIncomeOrigin ? { personalIncomeRemainder: null } : {}),
        tagId: first.previousTagId ?? tx.tagId ?? null,
        pillar: first.previousPillar ?? tx.pillar ?? null,
      });
    } else if (remaining.length === 1) {
      const sole = remaining[0];
      const hasPayment = sole.kind === APPLICATION_KINDS.DEBT_PAYMENT;
      await database.transactions.update(transactionId, {
        applicationId: sole.id,
        debtId: sole.targetType === APPLICATION_TARGETS.DEBT ? sole.targetId : null,
        applicationCount: 1,
        cashflowKind: hasPayment
          ? 'DEBT_PAYMENT'
          : (sole.kind === APPLICATION_KINDS.DEBT_ORIGIN
            ? (tx.receiptId ? 'RECEIVABLE_ADVANCE' : (sole.previousCashflowKind || 'LOAN_DISBURSEMENT'))
            : tx.cashflowKind),
      });
    } else {
      await database.transactions.update(transactionId, {
        applicationId: null,
        debtId: null,
        applicationCount: remaining.length,
        cashflowKind: 'DEBT_PAYMENT',
      });
    }
  }

  return true;
}

export async function unlinkTransactionApplication(database, transactionId, options = {}) {
  return database.transaction('rw', [
    database.transactions,
    database.transaction_applications,
    database.debts,
    database.anchors,
    database.spending_goals,
    database.spending_goal_periods,
  ], () => unlinkApplicationsInTransaction(database, transactionId, options));
}

export async function applyTransactionToMultipleDebts(database, {
  transactionId,
  thirdPartyId = null,
  allocations = [],
  remainderAction = '',
  remainderTagId = null,
  remainderDescription = '',
  baseCurrency,
  currencies = [],
}) {
  return database.transaction('rw', [
    database.accounts,
    database.transactions,
    database.receipts,
    database.debts,
    database.anchors,
    database.transaction_applications,
    database.spending_goals,
    database.spending_goal_periods,
    database.tags,
  ], async () => {
    let transaction = await database.transactions.get(transactionId);
    if (!transaction) throw new Error('La transacción ya no existe.');
    if (transaction.isOperationFee || transaction.isTransferFee) throw new Error('La comisión se gestiona desde la operación principal.');
    if (transaction.type !== 'OUT') throw new Error('Solo los gastos salientes pueden aplicarse a deudas por pagar.');

    const existingApps = await database.transaction_applications.where('transactionId').equals(transactionId).toArray();
    if (existingApps.length > 0) {
      await unlinkApplicationsInTransaction(database, transactionId);
      transaction = await database.transactions.get(transactionId);
    }

    const debtIds = [...new Set(allocations.map(item => Number(item.debtId)).filter(Boolean))];
    const loadedDebts = await Promise.all(debtIds.map(id => database.debts.get(id)));
    const debtsById = new Map();
    for (const debt of loadedDebts) {
      if (!debt) continue;
      const paid = await getDebtPaidAmountInTransaction(database, debt.id);
      debtsById.set(debt.id, { ...debt, paidAmount: paid });
    }

    const firstDebt = loadedDebts.find(Boolean);
    const resolvedThirdPartyId = Number(thirdPartyId || transaction.beneficiaryThirdPartyId || transaction.thirdPartyId || firstDebt?.thirdPartyId) || null;
    if (!resolvedThirdPartyId) throw new Error('Selecciona la persona titular de las deudas.');

    for (const debt of debtsById.values()) {
      if (debt.thirdPartyId !== resolvedThirdPartyId) {
        throw new Error('Todas las deudas del reparto deben pertenecer a la misma persona.');
      }
    }

    const capacity = positive(transaction.paymentPrincipalAmount)
      ? Number(transaction.paymentPrincipalAmount)
      : Number(transaction.amount);

    const { totalSource, remainder, normalizedAllocations } = validateMultiDebtAllocation({
      availableAmount: capacity,
      sourceCurrency: transaction.currency,
      allocations,
      remainderAction,
      remainderTagId,
      debtsById,
      currencies,
    });

    const decimals = getCurrencyDecimals(transaction.currency, currencies);
    let targetDebtTx = transaction;

    if (remainder > 0 && remainderAction === 'PERSONAL_EXPENSE') {
      const tag = await database.tags.get(Number(remainderTagId));
      if (!tag) throw new Error('Selecciona una categoría válida para el gasto personal.');

      const originalFee = Math.max(0, Number(transaction.fee) || 0);
      const debtAmount = roundMoney(totalSource, decimals);
      const personalAmount = roundMoney(remainder + originalFee, decimals);
      const weights = [debtAmount, personalAmount];
      const baseShares = positive(transaction.baseAmount)
        ? allocateAmount(Number(transaction.baseAmount), weights, 6)
        : [null, null];
      const lotsByPart = distributeLotConsumptions(parseLotConsumption(transaction.lotConsumption), weights);

      let receiptId = transaction.receiptId;
      if (!receiptId) {
        receiptId = `RCP-${Date.now()}-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
        await reparentExpenseFee(database, transaction, receiptId);
        const separateFee = transaction.feeTransactionId ? await database.transactions.get(transaction.feeTransactionId) : null;
        await database.receipts.add({
          id: receiptId,
          splitGroupId: receiptId,
          groupKind: 'SHARED_EXPENSE',
          date: transaction.date,
          description: transaction.description || 'Movimiento dividido',
          accountId: transaction.accountId,
          instrumentId: transaction.instrumentId || null,
          counterpartyThirdPartyId: resolvedThirdPartyId,
          merchantThirdPartyId: resolvedThirdPartyId,
          hasTaxBreakdown: false,
          invoiceCurrency: null,
          taxableBase: null,
          exemptBase: null,
          taxAmount: null,
          invoiceTotal: null,
          paymentCurrency: transaction.currency,
          paymentAmount: capacity,
          feeAmount: separateFee?.amount ?? originalFee,
          paymentTotal: roundMoney(transaction.amount + (separateFee?.amount ?? 0), decimals),
          ...(transaction.feePolicy ? { feePolicy: transaction.feePolicy, feeTransactionId: separateFee?.id ?? null } : {}),
          implicitRate: null,
          createdAt: new Date(),
          convertedFromTransactionId: transaction.id,
        });
      }

      const { id: _ignoredId, applicationId: _a, debtId: _d, applicationCount: _c, feePolicy: _policy, feeTransactionId: _fee, ...baseFields } = transaction;
      await database.transactions.update(transaction.id, {
        amount: debtAmount,
        fee: 0,
        ...(transaction.feePolicy ? { feePolicy: null, feeTransactionId: null } : {}),
        paymentPrincipalAmount: totalSource,
        receiptId,
        splitGroupId: receiptId,
        groupKind: transaction.groupKind || 'SHARED_EXPENSE',
        beneficiaryThirdPartyId: resolvedThirdPartyId,
        baseAmount: baseShares[0],
        lotConsumption: stringifyLotConsumption(lotsByPart[0]),
      });

      await database.transactions.add({
        ...baseFields,
        amount: personalAmount,
        fee: originalFee,
        paymentPrincipalAmount: remainder,
        receiptId,
        splitGroupId: receiptId,
        groupKind: transaction.groupKind || 'SHARED_EXPENSE',
        tagId: Number(remainderTagId),
        pillar: tag.pillar || null,
        description: remainderDescription?.trim() || `${transaction.description || 'Movimiento'} (gasto personal)`,
        beneficiaryThirdPartyId: null,
        isRemainderExpense: true,
        remainderOriginThirdPartyId: resolvedThirdPartyId,
        cashflowKind: 'EXPENSE',
        baseAmount: baseShares[1],
        lotConsumption: stringifyLotConsumption(lotsByPart[1]),
      });

      targetDebtTx = await database.transactions.get(transaction.id);
    } else {
      await database.transactions.update(transaction.id, {
        beneficiaryThirdPartyId: resolvedThirdPartyId,
        paymentPrincipalAmount: capacity,
      });
      targetDebtTx = await database.transactions.get(transaction.id);
    }

    for (const alloc of normalizedAllocations) {
      targetDebtTx = await database.transactions.get(targetDebtTx.id);
      await addApplicationInTransaction(database, {
        transaction: targetDebtTx,
        targetType: APPLICATION_TARGETS.DEBT,
        targetId: alloc.debtId,
        kind: APPLICATION_KINDS.DEBT_PAYMENT,
        sourceAmountOverride: alloc.sourceAmount,
        targetAmountOverride: alloc.targetAmount,
        rateSourceOverride: alloc.rateSource,
        appliedRate: alloc.appliedRate,
        allocationOrder: alloc.allocationOrder,
        allowMultiple: true,
        baseCurrency,
        currencies,
      });
    }

    if (remainder > 0 && remainderAction === 'CREATE_RECEIVABLE') {
      const generatedDebtId = await database.debts.add({
        description: remainderDescription?.trim() || transaction.description || 'Compensación',
        thirdPartyId: resolvedThirdPartyId,
        type: 'COBRAR',
        amount: remainder,
        totalAmount: remainder,
        paidAmount: 0,
        currency: transaction.currency,
        status: 'ACTIVE',
        dueDate: null,
        receiptId: targetDebtTx.receiptId || null,
        splitGroupId: targetDebtTx.splitGroupId || null,
        generatedFromReceipt: true,
        createdAt: transaction.date || new Date(),
      });
      targetDebtTx = await database.transactions.get(targetDebtTx.id);
      await addApplicationInTransaction(database, {
        transaction: targetDebtTx,
        targetType: APPLICATION_TARGETS.DEBT,
        targetId: generatedDebtId,
        kind: APPLICATION_KINDS.DEBT_ORIGIN,
        sourceAmountOverride: remainder,
        targetAmountOverride: remainder,
        rateSourceOverride: 'SAME_CURRENCY',
        appliedRate: 1,
        allocationOrder: normalizedAllocations.length + 1,
        allowMultiple: true,
        baseCurrency,
        currencies,
      });
    }

    return {
      transactionId: targetDebtTx.id,
      receiptId: targetDebtTx.receiptId || null,
      totalAllocated: totalSource,
      remainder,
    };
  });
}
