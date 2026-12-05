import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/db.js';
import {
  applyExistingTransaction, applyExpenseReceivable, applyTransactionToMultipleDebts,
  getBudgetIncomePortion, unlinkTransactionApplication,
} from '../src/db/transactionApplications.js';
import { deleteTransactionSafely, updateTransactionSafely } from '../src/db/transactionSafety.js';
import { compensateDebts, unlinkDebtCompensation } from '../src/db/debtCompensation.js';
import { createCurrencyLot, consumeCurrencyLots } from '../src/db/currencyLots.js';

const date = new Date('2026-12-04T12:00:00');
let accountId, thirdPartyId, transactionId, debtId, expenseId;

const payment = (id, targetId, options) => applyExistingTransaction(db, {
  transactionId: id, targetType: 'DEBT', kind: 'DEBT_PAYMENT', targetId, ...options,
});
const applyAdvance = () => payment(transactionId, debtId, { remainderAction: 'CREATE_PAYABLE' });
const advance = () => db.debts.where('type').equals('PAGAR').first();
const apps = (id = transactionId) => db.transaction_applications.where('transactionId').equals(id).toArray();

beforeEach(async () => {
  await db.delete();
  await db.open();
  await db.app_config.put({ key: 'baseCurrency', value: 'USD' });
  await db.currencies.bulkPut([{ code: 'USD', decimalPlaces: 2 }, { code: 'VES', decimalPlaces: 2 }]);
  thirdPartyId = await db.third_parties.add({ name: 'Mamá' });
  accountId = await db.accounts.add({ currency: 'USD', balance: 12 });
  expenseId = await db.transactions.add({ type: 'OUT', accountId, date, amount: 1, currency: 'USD' });
  ({ targetId: debtId } = await applyExpenseReceivable(db, { transactionId: expenseId, thirdPartyId }));
  transactionId = await db.transactions.add({
    type: 'IN', accountId, date, amount: 20, currency: 'USD', tagId: 7, baseAmount: 20, baseCurrency: 'USD',
  });
});
afterAll(() => db.close());

describe('excedente de un cobro', () => {
  it('requiere una elección, salda $1 y origina $19 a favor sin registrar otro ingreso', async () => {
    await expect(payment(transactionId, debtId)).rejects.toMatchObject({ code: 'DEBT_OVERPAYMENT' });
    expect(await apps()).toHaveLength(0);
    await applyAdvance();
    const payable = await advance();
    expect(payable).toMatchObject({ thirdPartyId, description: 'Saldo a favor de Mamá', totalAmount: 19, paidAmount: 0, currency: 'USD', status: 'ACTIVE' });
    expect(await db.debts.get(debtId)).toMatchObject({ status: 'SETTLED', paidAmount: 1 });
    expect(await apps()).toMatchObject([
      { kind: 'DEBT_PAYMENT', targetId: debtId, sourceAmount: 1, targetAmount: 1 },
      { kind: 'DEBT_ORIGIN', targetId: payable.id, sourceAmount: 19, targetAmount: 19 },
    ]);
    expect(await db.accounts.get(accountId)).toMatchObject({ balance: 12 });
    expect(await db.transactions.count()).toBe(2);
    expect(await apps(expenseId)).toHaveLength(1);
    expect(getBudgetIncomePortion(await db.transactions.get(transactionId))).toBeNull();
    await expect(applyAdvance()).rejects.toThrow(/ya tiene un destino/);
  });

  it('incluye solo el excedente libre en el presupuesto y restaura la clasificación al desvincular', async () => {
    await payment(transactionId, debtId, { remainderAction: 'FREE_INCOME' });
    expect(await advance()).toBeUndefined();
    expect(await apps()).toMatchObject([{ targetId: debtId, sourceAmount: 1, targetAmount: 1 }]);
    const transaction = await db.transactions.get(transactionId);
    expect(transaction.amount).toBe(20);
    expect(getBudgetIncomePortion(transaction)).toMatchObject({ amount: 19, baseAmount: 19, tagId: 7 });
    await unlinkTransactionApplication(db, transactionId);
    expect(getBudgetIncomePortion(await db.transactions.get(transactionId))).toMatchObject({ amount: 20, baseAmount: 20, tagId: 7 });
    expect(await db.debts.get(debtId)).toMatchObject({ status: 'ACTIVE', paidAmount: 0 });
  });

  it('usa la tasa confirmada y conserva el excedente en la moneda del depósito', async () => {
    await db.debts.update(debtId, { currency: 'VES' });
    const [origin] = await apps(expenseId);
    await db.transaction_applications.update(origin.id, { targetCurrency: 'VES', targetAmount: 110.01 });
    await db.debts.update(debtId, { amount: 110.01, totalAmount: 110.01 });
    await payment(transactionId, debtId, { manualTargetAmount: 700, remainderAction: 'CREATE_PAYABLE' });
    const payable = await advance();
    expect(payable).toMatchObject({ totalAmount: 16.86, currency: 'USD' });
    const [collection] = await apps();
    expect(collection).toMatchObject({ sourceAmount: 3.14, sourceCurrency: 'USD', targetAmount: 110.01, targetCurrency: 'VES', rateSource: 'MANUAL' });
    expect(collection.appliedRate).toBeCloseTo(20 / 700, 10);
    expect(await db.debts.get(debtId)).toMatchObject({ status: 'SETTLED', paidAmount: 110.01 });
  });

  it('permite editar la descripción y desvincula ambos destinos desde el pago de la deuda', async () => {
    const collection = await applyAdvance();
    await updateTransactionSafely(db, transactionId, { description: 'Depósito de mamá' });
    await expect(updateTransactionSafely(db, transactionId, { amount: 21 })).rejects.toThrow(/Desvincula/);
    await unlinkTransactionApplication(db, transactionId, { applicationId: collection.id });
    expect(await apps()).toHaveLength(0);
    expect(await advance()).toBeUndefined();
    expect(await db.debts.get(debtId)).toMatchObject({ status: 'ACTIVE', paidAmount: 0, totalAmount: 1 });
    expect(await db.transactions.get(transactionId)).toMatchObject({ description: 'Depósito de mamá', amount: 20, tagId: 7 });
    expect(await db.accounts.get(accountId)).toMatchObject({ balance: 12 });
    expect(await apps(expenseId)).toHaveLength(1);
  });

  it('protege el anticipo usado por un gasto y permite revertir el depósito tras corregir su aplicación', async () => {
    await applyAdvance();
    const payable = await advance();
    const outId = await db.transactions.add({ type: 'OUT', accountId, currency: 'USD', amount: 5, date });
    await applyTransactionToMultipleDebts(db, {
      transactionId: outId, thirdPartyId, allocations: [{ debtId: payable.id, sourceAmount: 5 }],
    });
    expect(await db.debts.get(payable.id)).toMatchObject({ totalAmount: 19, paidAmount: 5, status: 'ACTIVE' });
    await expect(unlinkTransactionApplication(db, transactionId)).rejects.toThrow(/ya se utilizó/);
    await expect(deleteTransactionSafely(db, { id: transactionId })).rejects.toThrow(/ya se utilizó/);
    expect(await apps()).toHaveLength(2);
    expect(await apps(outId)).toHaveLength(1);
    expect(await db.debts.get(debtId)).toMatchObject({ status: 'SETTLED', paidAmount: 1 });
    expect(await db.accounts.get(accountId)).toMatchObject({ balance: 12 });
    await unlinkTransactionApplication(db, outId);
    await deleteTransactionSafely(db, { id: transactionId });
    expect(await advance()).toBeUndefined();
    expect(await db.transactions.get(transactionId)).toBeUndefined();
    expect(await db.transactions.get(outId)).toMatchObject({ amount: 5 });
    expect(await db.accounts.get(accountId)).toMatchObject({ balance: -8 });
    expect(await db.debts.get(debtId)).toMatchObject({ status: 'ACTIVE', paidAmount: 0 });
  });

  it('deja aplicar un anticipo de una unidad mínima en moneda de tres decimales', async () => {
    await db.currencies.where('code').equals('USD').modify({ decimalPlaces: 3 });
    await db.transactions.update(transactionId, { amount: 1.001 });
    await applyAdvance();
    const payable = await advance();
    expect(payable).toMatchObject({ totalAmount: 0.001, status: 'ACTIVE' });
    const outId = await db.transactions.add({ type: 'OUT', accountId, currency: 'USD', amount: 0.001, date });
    await applyTransactionToMultipleDebts(db, {
      transactionId: outId, thirdPartyId, allocations: [{ debtId: payable.id, sourceAmount: 0.001 }],
      currencies: await db.currencies.toArray(),
    });
    expect(await db.debts.get(payable.id)).toMatchObject({ paidAmount: 0.001, status: 'SETTLED' });
  });

  it('protege ambos lados de una compensación que usa el saldo a favor', async () => {
    await applyAdvance();
    const payable = await advance();
    const nextDebtId = await db.debts.add({ thirdPartyId, type: 'COBRAR', currency: 'USD', totalAmount: 4, status: 'ACTIVE' });
    const { compensationGroupId } = await compensateDebts(db, {
      receivableDebtId: nextDebtId, payableDebtId: payable.id, receivableAmount: 4, payableAmount: 4,
    });
    await expect(unlinkTransactionApplication(db, transactionId)).rejects.toThrow(/compensaciones/);
    expect(await db.debts.get(nextDebtId)).toMatchObject({ paidAmount: 4, status: 'SETTLED' });
    await unlinkDebtCompensation(db, compensationGroupId);
    await unlinkTransactionApplication(db, transactionId);
    expect(await db.debts.get(nextDebtId)).toMatchObject({ paidAmount: 0, status: 'ACTIVE' });
    expect(await advance()).toBeUndefined();
  });

  it('conserva ambos destinos si el lote del depósito impide eliminar el movimiento', async () => {
    await db.app_config.put({ key: 'lotCurrency', value: 'USD' });
    await db.transaction('rw', db.lots, () => createCurrencyLot(db, {
      transactionId, accountId, currency: 'USD', amount: 20, costCurrency: 'VES', costAmount: 700, date,
    }));
    await applyAdvance();
    await db.transaction('rw', db.lots, () => consumeCurrencyLots(db, { accountId, currency: 'USD', amount: 5 }));
    await expect(deleteTransactionSafely(db, { id: transactionId })).rejects.toThrow(/lote/);
    expect(await apps()).toHaveLength(2);
    expect(await advance()).toMatchObject({ totalAmount: 19 });
    expect(await db.debts.get(debtId)).toMatchObject({ status: 'SETTLED' });
    expect(await db.accounts.get(accountId)).toMatchObject({ balance: 12 });
  });

  it('revierte todo si falla la escritura del origen del anticipo', async () => {
    const failOrigin = (_key, application) => {
      if (application.transactionId === transactionId && application.kind === 'DEBT_ORIGIN') throw new Error('Fallo de prueba');
    };
    db.transaction_applications.hook('creating', failOrigin);
    try {
      await expect(applyAdvance()).rejects.toThrow('Fallo de prueba');
    } finally {
      db.transaction_applications.hook('creating').unsubscribe(failOrigin);
    }
    expect(await apps()).toHaveLength(0);
    expect(await advance()).toBeUndefined();
    expect(await db.debts.get(debtId)).toMatchObject({ status: 'ACTIVE', paidAmount: 0 });
    expect(await db.transactions.get(transactionId)).toMatchObject({ amount: 20, tagId: 7 });
  });
});
