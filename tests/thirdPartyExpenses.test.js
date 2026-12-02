import { beforeEach, afterAll, expect, it } from 'vitest';
import { db } from '../src/db/db.js';
import * as safety from '../src/db/transactionSafety.js';
import { createReceiptExpense, updateTransactionGroup, deleteReceiptGroup } from '../src/db/receipts.js';
import { applyExistingTransaction, isPersonalExpenseTransaction, unlinkTransactionApplication } from '../src/db/transactionApplications.js';
import * as compensation from '../src/db/debtCompensation.js';

let thirdPartyId, tagId, accountId;
const date = '2026-11-30';
beforeEach(async () => {
  await db.delete();
  await db.open();
  await db.app_config.bulkPut([{ key: 'baseCurrency', value: 'VES' }, { key: 'lotCurrency', value: 'USD' }]);
  thirdPartyId = await db.third_parties.add({ name: 'Ana' });
  tagId = await db.tags.add({ name: 'Comida', kind: 'EXPENSE', pillar: 'NEED' });
  accountId = await db.accounts.add({ currency: 'USD', balance: 100 });
});
afterAll(() => db.close());

const receipt = (fields = {}) => ({
  thirdPartyId, tagId, date, accountId: null, paymentCurrency: 'USD', paymentAmount: 10,
  invoiceCurrency: 'USD', invoiceTotal: 10, manualBaseAmount: 500,
  hasTaxBreakdown: false, parts: [{ grossAmount: 10, tagId }], ...fields,
});

it('registra y edita un OUT de tercero sin tocar cuentas o lotes', async () => {
  expect(safety.createThirdPartyExpense).toBeTypeOf('function');
  const { id, thirdPartyPayableId } = await safety.createThirdPartyExpense(db, {
    thirdPartyId, tagId, date, currency: 'USD', amount: 10, manualBaseAmount: 500,
  });
  expect(await db.transactions.get(id)).toMatchObject({ accountId: null, type: 'OUT', tagId, baseAmount: 500 });
  expect(await db.debts.get(thirdPartyPayableId)).toMatchObject({ type: 'PAGAR', thirdPartyId, amount: 10, currency: 'USD' });
  await safety.updateTransactionSafely(db, id, { amount: 12, manualBaseAmount: 600 });
  expect(await db.debts.get(thirdPartyPayableId)).toMatchObject({ amount: 12 });
  expect(await db.accounts.get(accountId)).toMatchObject({ balance: 100 });
  expect(await db.lots.count()).toBe(0);
  await safety.deleteTransactionSafely(db, { id });
  expect(await db.debts.count()).toBe(0);
  expect(await db.transactions.count()).toBe(0);
});

it('registra ticket simple, mantiene ambos registros ante un error y los elimina juntos', async () => {
  const input = receipt();
  const { receiptId, transactions } = await createReceiptExpense(db, input);
  const original = await db.receipts.get(receiptId);
  const debtId = original.thirdPartyPayableId;
  expect(original).toMatchObject({ accountId: null, thirdPartyId });
  expect(transactions[0]).toMatchObject({ accountId: null, baseAmount: 500, tagId });
  expect(isPersonalExpenseTransaction(transactions[0])).toBe(true);
  await expect(updateTransactionGroup(db, receiptId, { ...input, parts: [{ grossAmount: 9, tagId }] })).rejects.toThrow();
  expect(await db.receipts.get(receiptId)).toEqual(original);
  expect(await db.debts.get(debtId)).toMatchObject({ amount: 10 });
  await updateTransactionGroup(db, receiptId, receipt({ paymentAmount: 12, invoiceTotal: 12, parts: [{ grossAmount: 12, tagId }] }));
  expect(await db.debts.get(debtId)).toMatchObject({ amount: 12 });
  await deleteReceiptGroup(db, receiptId);
  expect(await db.receipts.count()).toBe(0);
  expect(await db.transactions.count()).toBe(0);
  expect(await db.debts.count()).toBe(0);
});

it('cuadra IVA de 16 % y cuenta solo la parte propia en un ticket mixto', async () => {
  const { receiptId, transactions } = await createReceiptExpense(db, receipt({
    paymentCurrency: 'VES', invoiceCurrency: 'VES', hasTaxBreakdown: true,
    paymentAmount: 116, taxableBase: 100, taxAmount: 16,
    parts: [{ baseAmount: 60, taxTreatment: 'TAXABLE', tagId },
      { baseAmount: 40, taxTreatment: 'TAXABLE', isPayerShare: true }],
  }));
  expect(transactions.map(tx => tx.invoiceTaxAmount)).toEqual([9.6, 6.4]);
  expect(transactions.map(tx => tx.amount)).toEqual([69.6, 46.4]);
  expect(transactions.filter(isPersonalExpenseTransaction)).toHaveLength(1);
  expect(transactions[1].tagId).toBeNull();
  const { thirdPartyPayableId } = await db.receipts.get(receiptId);
  expect(await db.debts.get(thirdPartyPayableId)).toMatchObject({ amount: 69.6, currency: 'VES' });
});

it('bloquea por abonos y compensaciones y permite editar tras desvincularlos', async () => {
  const input = receipt();
  const { receiptId } = await createReceiptExpense(db, input);
  const { thirdPartyPayableId: targetId } = await db.receipts.get(receiptId);
  const paymentId = await db.transactions.add({ accountId, type: 'OUT', currency: 'USD', amount: 3 });
  await applyExistingTransaction(db, { transactionId: paymentId, targetType: 'DEBT', targetId, kind: 'DEBT_PAYMENT' });
  expect(isPersonalExpenseTransaction(await db.transactions.get(paymentId))).toBe(false);
  await expect(deleteReceiptGroup(db, receiptId)).rejects.toThrow(/desvincula/i);
  await unlinkTransactionApplication(db, paymentId);
  const receivableDebtId = await db.debts.add({ thirdPartyId, type: 'COBRAR', amount: 4, currency: 'USD' });
  const { compensationGroupId } = await compensation.compensateDebts(db, {
    receivableDebtId, payableDebtId: targetId, receivableAmount: 4, payableAmount: 4,
  });
  await expect(updateTransactionGroup(db, receiptId, input)).rejects.toThrow(/desvincula/i);
  await compensation.unlinkDebtCompensation(db, compensationGroupId);
  expect(await db.debts.get(receivableDebtId)).toMatchObject({ paidAmount: 0 });
  await updateTransactionGroup(db, receiptId, input);
});
it('rechaza un abono desde el gasto original y conserva el bloqueo para un OUT con pagos', async () => {
  const { id, thirdPartyPayableId: targetId } = await safety.createThirdPartyExpense(db, {
    thirdPartyId, tagId, date, currency: 'VES', amount: 25,
  });
  const options = { targetType: 'DEBT', targetId, kind: 'DEBT_PAYMENT' };
  await expect(applyExistingTransaction(db, { ...options, transactionId: id })).rejects.toThrow();
  const paymentId = await db.transactions.add({ accountId, type: 'OUT', currency: 'VES', amount: 7 });
  await applyExistingTransaction(db, { ...options, transactionId: paymentId });
  await expect(safety.updateTransactionSafely(db, id, { description: 'Cambio' })).rejects.toThrow(/desvincula/i);
  await expect(safety.deleteTransactionSafely(db, { id })).rejects.toThrow(/desvincula/i);
  expect(await db.debts.get(targetId)).toMatchObject({ amount: 25, paidAmount: 7 });
});

it('reparte el total del documento en moneda base y elimina la deuda si todo pasa a ser del pagador', async () => {
  const input = receipt({
    invoiceCurrency: 'VES', invoiceTotal: 501, manualBaseAmount: null,
    parts: [{ grossAmount: 151, tagId }, { grossAmount: 350, isPayerShare: true }],
  });
  const { receiptId, transactions } = await createReceiptExpense(db, input);
  expect(transactions.map(tx => tx.baseAmount)).toEqual([151, 350]);
  expect(await db.debts.toArray()).toMatchObject([{ amount: 3.01 }]);
  await updateTransactionGroup(db, receiptId, { ...input, parts: [{ grossAmount: 501, isPayerShare: true }] });
  expect(await db.debts.count()).toBe(0);
  expect(await db.receipts.get(receiptId)).toMatchObject({ thirdPartyPayableId: null });
});

it('rechaza una compensacion que excede el saldo vigente de la deuda automatica', async () => {
  const { receiptId } = await createReceiptExpense(db, receipt());
  const { thirdPartyPayableId: payableDebtId } = await db.receipts.get(receiptId);
  const receivableDebtId = await db.debts.add({ thirdPartyId, type: 'COBRAR', amount: 20, currency: 'USD' });
  const input = { receivableDebtId, payableDebtId, receivableAmount: 6, payableAmount: 6 };
  await compensation.compensateDebts(db, input);
  await expect(compensation.compensateDebts(db, input)).rejects.toThrow(/saldo/i);
  expect(await db.transaction_applications.count()).toBe(2);
});
