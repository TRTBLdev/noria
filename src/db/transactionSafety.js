import {
  deleteUnconsumedCurrencyLots,
  parseLotConsumption,
  restoreCurrencyLots,
} from './currencyLots.js';
import { assertThirdPartyPayableEditable, saveThirdPartyPayable, thirdPartyBaseAmount, validateThirdPartyPayment } from './thirdPartyExpenses.js';
import { getCurrencyDecimals, roundMoney } from '../utils/moneyAllocation.js';
import { convertAmountToBase } from '../utils/currency.js';
import { unlinkApplicationsInTransaction } from './transactionApplications.js';
import { debitValuation, EXPENSE_FEE_TAG_KEY, operationDate, readOperationContext, resolveOperationFee,
  revertTransferMacetas, writeOperationFee } from './operationFees.js';

async function getExpenseFee(db, parent) {
  if (!parent.feeTransactionId) return null;
  const fee = await db.transactions.get(parent.feeTransactionId);
  if (!fee?.isOperationFee || fee.feeParentTransactionId !== parent.id || fee.accountId !== parent.accountId) {
    throw new Error('La comisión vinculada no se puede verificar.');
  }
  return fee;
}

async function restoreDebitLots(db, transaction, lotCurrency) {
  if (parseLotConsumption(transaction.lotConsumption).length) {
    await restoreCurrencyLots(db, transaction.lotConsumption);
  } else if (transaction.currency === lotCurrency) {
    throw new Error('El movimiento no conserva el detalle necesario para restaurar sus lotes.');
  }
}

async function updateOwnExpenseWithFee(db, original, updatedFields, applicationCount) {
  const { feeConfig } = updatedFields;
  const updates = Object.fromEntries(Object.entries(updatedFields)
    .filter(([key]) => ['amount', 'date', 'description', 'tagId', 'pillar'].includes(key)));
  const account = await db.accounts.get(original.accountId);
  if (!account) throw new Error('La cuenta del gasto ya no existe.');
  const oldFee = await getExpenseFee(db, original);
  const context = await readOperationContext(db);
  const amount = roundMoney(Number(updates.amount ?? original.amount), getCurrencyDecimals(original.currency, context.currencies));
  const date = operationDate(updates.date ?? original.date);
  if (!Number.isFinite(amount) || amount <= 0) throw new Error('Indica un importe mayor a cero.');
  const fee = await resolveOperationFee(db, {
    account, amount, instrumentId: original.instrumentId, feeConfig: feeConfig ?? original.feePolicy,
    currencies: context.currencies, previousPolicy: original.feePolicy,
  });
  const financialChange = amount !== original.amount || fee.total !== (oldFee?.amount ?? 0)
    || date.getTime() !== new Date(original.date).getTime();
  if (financialChange) {
    if (applicationCount) throw new Error('Desvincula el gasto antes de cambiar su importe, fecha o comisión.');
    if (original.currency !== context.lotCurrency && parseLotConsumption(original.lotConsumption).length) {
      throw new Error('La configuración de lotes cambió desde el registro de este gasto.');
    }
    await restoreDebitLots(db, original, context.lotCurrency);
    if (oldFee) await restoreDebitLots(db, oldFee, context.lotCurrency);
    if (oldFee) await db.transactions.delete(oldFee.id);
    const valuation = await debitValuation(db, context, account, amount, date);
    const feeTransactionId = await writeOperationFee(db, {
      fee, context, account, date, links: { feeParentTransactionId: original.id }, preferenceKey: EXPENSE_FEE_TAG_KEY,
    });
    await db.accounts.update(account.id, { balance: account.balance + original.amount + (oldFee?.amount ?? 0) - amount - fee.total });
    await db.transactions.update(original.id, { ...updates, amount, date, ...valuation, feeTransactionId, feePolicy: fee.policy });
  } else {
    if (oldFee && fee.tag.id !== oldFee.tagId) {
      await db.transactions.update(oldFee.id, { tagId: fee.tag.id, pillar: fee.tag.pillar ?? null });
      await db.app_config.put({ key: EXPENSE_FEE_TAG_KEY, value: fee.tag.id });
    }
    await db.transactions.update(original.id, { ...updates, feePolicy: fee.policy });
  }
}

async function writeThirdPartyExpense(db, input, original = null) {
  const { currency, description = '', manualBaseAmount = null } = input;
  const date = input.date instanceof Date ? input.date : new Date(`${String(input.date).slice(0, 10)}T12:00:00`);
  const thirdPartyId = await validateThirdPartyPayment(db, input.thirdPartyId, currency);
  const tag = await db.tags.get(Number(input.tagId));
  if (!tag || (tag.kind && tag.kind !== 'EXPENSE')) throw new Error('Selecciona una categoría de gasto.');
  const currencies = await db.currencies.toArray();
  const baseCurrency = (await db.app_config.get('baseCurrency'))?.value;
  const amount = roundMoney(Number(input.amount), getCurrencyDecimals(currency, currencies));
  if (!Number.isFinite(amount) || amount <= 0 || !Number.isFinite(date.getTime())) throw new Error('Revisa el monto y la fecha.');
  const baseAmount = thirdPartyBaseAmount({ amount, currency, baseCurrency, currencies, manualBaseAmount });
  const fields = {
    type: 'OUT', cashflowKind: 'EXPENSE', paymentOrigin: 'THIRD_PARTY', accountId: null, instrumentId: null,
    thirdPartyId, currency, amount, description, date, tagId: tag.id, pillar: tag.pillar || 'NEED',
    baseAmount, baseCurrency, manualBaseAmount,
  };
  const id = original?.id ?? await db.transactions.add(fields);
  const thirdPartyPayableId = await saveThirdPartyPayable(db, original?.thirdPartyPayableId, { amount, currency, thirdPartyId, description, date, sourceTransactionId: id });
  await db.transactions.update(id, { ...fields, thirdPartyPayableId });
  return { ...fields, id, thirdPartyPayableId };
}


export function createThirdPartyExpense(db, input) {
  return db.transaction('rw', [db.transactions, db.debts, db.tags, db.third_parties, db.currencies, db.app_config],
    () => writeThirdPartyExpense(db, input));
}

export async function deleteTransactionSafely(db, transaction) {
  const lotCurrency = (await db.app_config.get('lotCurrency'))?.value || '';
  await db.transaction('rw', [
    db.accounts,
    db.transactions,
    db.anchors,
    db.lots,
    db.debts,
    db.transaction_applications,
    db.spending_goals,
    db.spending_goal_periods,
    db.maceta_allocations,
    db.macetas,
  ], async () => {
    transaction = await db.transactions.get(transaction.id);
    if (!transaction) throw new Error('La transacción ya no existe.');
    if (transaction.isOperationFee || transaction.isTransferFee) throw new Error('Revierte la comisión desde la operación principal.');
    if (transaction.paymentOrigin === 'THIRD_PARTY') {
      if (transaction.receiptId) throw new Error('Los fragmentos de una factura deben revertirse como un grupo completo.');
      await assertThirdPartyPayableEditable(db, transaction.thirdPartyPayableId);
      if (transaction.thirdPartyPayableId) await db.debts.delete(transaction.thirdPartyPayableId);
      await db.transactions.delete(transaction.id);
      return;
    }
    const applications = await db.transaction_applications.where('transactionId').equals(transaction.id).toArray();
    if (applications.some(item => item.isLegacy)) {
      throw new Error('Este vínculo heredado no puede eliminarse de forma segura.');
    }
    if (transaction.receiptId) throw new Error('Los fragmentos de una factura deben revertirse como un grupo completo.');
    if (transaction.debtId && applications.length === 0) {
      throw new Error('Los movimientos de deuda deben revertirse desde la pestaña Deudas.');
    }
    if (transaction.splitGroupId) {
      throw new Error('Los movimientos divididos deben revertirse como un grupo completo.');
    }
    if (transaction.type === 'OPENING_BALANCE') {
      throw new Error('El saldo inicial no se elimina como una transacción normal.');
    }

    if (applications.length > 0) {
      await unlinkApplicationsInTransaction(db, transaction.id);
    }

    if (transaction.type === 'BALANCE_ADJUSTMENT') {
      const adjustmentAmount = Number(transaction.adjustmentAmount);
      if (!Number.isFinite(adjustmentAmount)) throw new Error('La conciliación no conserva una diferencia válida.');

      if (transaction.currency === lotCurrency) {
        if (adjustmentAmount > 0) {
          const deleted = await deleteUnconsumedCurrencyLots(db, transaction.id);
          if (deleted === 0) throw new Error(`La conciliación ${lotCurrency} no tiene un lote reversible.`);
        } else if (adjustmentAmount < 0) {
          if (parseLotConsumption(transaction.lotConsumption).length === 0) {
            throw new Error(`La conciliación ${lotCurrency} no conserva el consumo de lotes.`);
          }
          await restoreCurrencyLots(db, transaction.lotConsumption);
        }
      }

      const account = await db.accounts.get(transaction.accountId);
      if (!account) throw new Error('La cuenta de la conciliación ya no existe.');
      await db.accounts.update(transaction.accountId, { balance: account.balance - adjustmentAmount });
      await db.transactions.delete(transaction.id);
      return;
    }

    if (transaction.type === 'TRANSFER_OUT' || transaction.type === 'TRANSFER_IN') {
      const linked = await db.transactions.where('transferId').equals(transaction.transferId).toArray();
      const outLeg = linked.find(tx => tx.type === 'TRANSFER_OUT');
      const inLeg = linked.find(tx => tx.type === 'TRANSFER_IN');
      if (!outLeg || !inLeg) throw new Error('La transferencia no tiene sus dos movimientos vinculados.');
      if (!outLeg.transferMetaChanges && /ahorro meta|ahorro asignado/i.test(`${outLeg.description} ${inLeg.description}`)) {
        throw new Error('Las transferencias asignadas a una meta deben revertirse desde Presupuesto.');
      }

      const fees = linked.filter(tx => tx.isTransferFee && tx.type === 'OUT' && tx.accountId === outLeg.accountId);
      if (linked.length !== 2 + fees.length || fees.length > 1
          || (outLeg.feeTransactionId && fees[0]?.id !== outLeg.feeTransactionId)) {
        throw new Error('No se pudieron verificar todos los movimientos de la transferencia.');
      }
      const destinationLots = await db.lots.where('transactionId').equals(transaction.transferId).count();
      if (destinationLots || inLeg.currency === lotCurrency) {
        const deleted = await deleteUnconsumedCurrencyLots(db, transaction.transferId,
          outLeg.transferMetaChanges ? { epsilon: 1e-8 } : undefined);
        if (deleted === 0) throw new Error('La transferencia no tiene lotes de destino reversibles.');
      }
      await restoreDebitLots(db, outLeg, lotCurrency);
      for (const fee of fees) await restoreDebitLots(db, fee, lotCurrency);
      if (outLeg.transferMetaChanges) await revertTransferMacetas(db, outLeg.transferMetaChanges);

      for (const leg of linked) {
        const account = await db.accounts.get(leg.accountId);
        if (!account) throw new Error('Una cuenta de la transferencia ya no existe.');
        const delta = leg.type === 'TRANSFER_IN' ? -leg.amount : leg.amount;
        await db.accounts.update(leg.accountId, { balance: account.balance + delta });
      }
      await db.transactions.bulkDelete(linked.map(tx => tx.id));
      return;
    }

    const expenseFee = await getExpenseFee(db, transaction);
    if (expenseFee) await restoreDebitLots(db, expenseFee, lotCurrency);
    if (transaction.feePolicy && transaction.type === 'OUT') {
      await restoreDebitLots(db, transaction, lotCurrency);
    } else if (transaction.currency === lotCurrency) {
      if (transaction.type === 'OUT') {
        if (parseLotConsumption(transaction.lotConsumption).length === 0) {
          throw new Error('La transacción no conserva el detalle necesario para restaurar sus lotes.');
        }
        await restoreCurrencyLots(db, transaction.lotConsumption);
      } else if (transaction.type === 'IN') {
        const deleted = await deleteUnconsumedCurrencyLots(db, transaction.id);
        if (deleted === 0) throw new Error(`El ingreso ${lotCurrency} no tiene un lote de origen reversible.`);
      }
    }

    const account = await db.accounts.get(transaction.accountId);
    if (!account) throw new Error('La cuenta de la transacción ya no existe.');
    const delta = transaction.type === 'OUT' ? transaction.amount + (expenseFee?.amount ?? 0) : -transaction.amount;
    await db.accounts.update(transaction.accountId, { balance: account.balance + delta });

    if (expenseFee) await db.transactions.delete(expenseFee.id);
    if (transaction.anchorId) await db.anchors.update(transaction.anchorId, { status: 'PENDING' });
    await db.transactions.delete(transaction.id);
  });
}

export async function updateTransactionSafely(db, transactionId, updatedFields) {
  const lotCurrency = (await db.app_config.get('lotCurrency'))?.value || '';
  const baseCurrency = (await db.app_config.get('baseCurrency'))?.value || '';
  await db.transaction('rw', [db.accounts, db.transactions, db.currencies, db.debts, db.third_parties, db.tags, db.app_config, db.transaction_applications, db.lots, db.instruments], async () => {
    const original = await db.transactions.get(transactionId);
    if (original?.isOperationFee || original?.isTransferFee) throw new Error('Edita la comisión desde la operación principal.');
    if (original?.paymentOrigin === 'THIRD_PARTY') {
      if (original.receiptId) throw new Error('Edita el ticket completo.');
      await assertThirdPartyPayableEditable(db, original.thirdPartyPayableId);
      const { amount, currency, thirdPartyId, description, date, tagId, manualBaseAmount } = { ...original, ...updatedFields };
      await writeThirdPartyExpense(db, { amount, currency, thirdPartyId, description, date, tagId, manualBaseAmount }, original);
      return;
    }
    const applications = await db.transaction_applications.where('transactionId').equals(transactionId).toArray();
    const applicationCount = applications.length;
    if (applicationCount > 0 && updatedFields.amount !== undefined && updatedFields.amount !== original?.amount) {
      throw new Error('Desvincula la transacción antes de cambiar su monto.');
    }
    if (original && applications.some(app => app.incomeRemainderAction)) {
      const changesFinancialFields = Object.keys(updatedFields).some(key => key !== 'description'
        && (key === 'date' ? new Date(updatedFields.date).getTime() !== new Date(original.date).getTime()
          : updatedFields[key] !== original[key]));
      if (changesFinancialFields) throw new Error('Desvincula el ingreso antes de cambiar los datos del cobro o del excedente.');
    }
    if (original?.receiptId && updatedFields.amount !== undefined && updatedFields.amount !== original.amount) {
      throw new Error('El monto de un fragmento de factura no se edita de forma aislada.');
    }
    if (!original) throw new Error('La transacción ya no existe.');
    if (original.feePolicy && !original.receiptId && original.type === 'OUT') {
      return updateOwnExpenseWithFee(db, original, updatedFields, applicationCount);
    }
    if (original.type === 'BALANCE_ADJUSTMENT' && updatedFields.amount !== original.amount) {
      throw new Error('El monto de una conciliación no se edita; reviértela y registra una nueva.');
    }
    const fieldsToSave = { ...updatedFields };
    delete fieldsToSave.feeConfig;

    if (updatedFields.amount !== undefined && updatedFields.amount !== original.amount) {
      if (original.currency === lotCurrency) {
        throw new Error(`Para cambiar el monto de una operación ${lotCurrency}, elimínala y regístrala nuevamente.`);
      }
      if (original.debtId || original.splitGroupId || original.type.startsWith('TRANSFER_')) {
        throw new Error('El monto de una operación vinculada no se puede editar de forma aislada.');
      }
      const account = await db.accounts.get(original.accountId);
      if (!account) throw new Error('La cuenta de la transacción ya no existe.');
      const difference = updatedFields.amount - original.amount;
      const delta = original.type === 'OUT' ? -difference : difference;
      await db.accounts.update(original.accountId, { balance: account.balance + delta });
      const currencies = await db.currencies.toArray();
      const baseAmount = convertAmountToBase(updatedFields.amount, original.currency, baseCurrency, [], currencies);
      fieldsToSave.baseAmount = baseAmount;
      fieldsToSave.baseCurrency = baseAmount === null ? null : baseCurrency;
    }

    await db.transactions.update(transactionId, fieldsToSave);
  });
}
