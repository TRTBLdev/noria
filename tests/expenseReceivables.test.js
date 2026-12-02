import { beforeEach, afterAll, expect, it } from 'vitest';
import { db } from '../src/db/db.js';
import { compensateDebts, unlinkDebtCompensation } from '../src/db/debtCompensation.js';
import * as ledger from '../src/db/transactionApplications.js';
import { createReceiptExpense, deleteReceiptGroup } from '../src/db/receipts.js';

let person, account;
beforeEach(async () => {
  await db.delete();
  await db.open();
  person = await db.third_parties.add({ name: 'Ana' });
  account = await db.accounts.add({ currency: 'USD', balance: 300 });
});
afterAll(() => db.close());

const expense = (amount = 100, fields = {}) => db.transactions.add({
  type: 'OUT', currency: 'USD', amount, accountId: account, tagId: 5, pillar: 'NEED', baseAmount: amount, baseCurrency: 'USD', ...fields,
});
const assign = (transactionId, fields = {}) => ledger.applyExpenseReceivable(db, { transactionId, thirdPartyId: person, ...fields });
const payment = async (targetId, amount) => ledger.applyExistingTransaction(db, {
  transactionId: await db.transactions.add({ type: 'IN', currency: 'USD', amount, accountId: account }),
  targetType: 'DEBT', targetId, kind: 'DEBT_PAYMENT',
});

it('creates a receivable from an expense, accumulates explicitly and deletes it when empty', async () => {
  expect(ledger.applyExpenseReceivable).toBeTypeOf('function');
  const first = await expense();
  const second = await expense(30);
  const { targetId } = await assign(first);
  await expect(assign(second)).rejects.toThrow();
  await assign(second, { targetId });
  expect(await db.debts.get(targetId)).toMatchObject({ amount: 130, type: 'COBRAR', thirdPartyId: person });
  const linked = await db.transactions.get(first);
  expect(linked).toMatchObject({ cashflowKind: 'RECEIVABLE_ADVANCE', tagId: null });
  expect(ledger.getPersonalExpensePortion(linked)).toBeNull();
  await ledger.unlinkTransactionApplication(db, first);
  expect(await db.debts.get(targetId)).toMatchObject({ amount: 30 });
  expect(await db.transactions.get(first)).toMatchObject({ tagId: 5, pillar: 'NEED', amount: 100 });
  await ledger.unlinkTransactionApplication(db, second);
  expect(await db.debts.get(targetId)).toBeUndefined();
});

it('keeps the original cash movement and categorizes only the proportional remainder', async () => {
  const txId = await expense(100, { baseAmount: 20 });
  const { targetId } = await assign(txId, { sourceAmount: 40 });
  const tx = await db.transactions.get(txId);
  expect(tx).toMatchObject({ amount: 100, baseAmount: 20, tagId: null });
  expect(ledger.getPersonalExpensePortion(tx)).toMatchObject({ amount: 60, baseAmount: 12, tagId: 5, pillar: 'NEED' });
  expect(await db.debts.get(targetId)).toMatchObject({ amount: 40 });
  expect(await db.accounts.get(account)).toMatchObject({ balance: 300 });
});

it('preserves manual principal and requires an explicit foreign equivalent', async () => {
  const targetId = await db.debts.add({ thirdPartyId: person, type: 'COBRAR', currency: 'VES', amount: 500, status: 'ACTIVE' });
  const id = await expense(10);
  await expect(assign(id, { targetId })).rejects.toThrow(/equivalente/i);
  await assign(id, { targetId, manualTargetAmount: 600 });
  expect(await db.debts.get(targetId)).toMatchObject({ amount: 1100 });
  await ledger.unlinkTransactionApplication(db, id);
  expect(await db.debts.get(targetId)).toMatchObject({ amount: 500 });
});

it('excludes linked income and blocks unlinking only when collections exceed the projected total', async () => {
  const first = await expense(100);
  const second = await expense(30);
  const { targetId } = await assign(first);
  await assign(second, { targetId });
  const collected = await payment(targetId, 40);
  expect(ledger.isBudgetIncomeTransaction(await db.transactions.get(collected.transactionId))).toBe(false);
  await ledger.unlinkTransactionApplication(db, second);
  await expect(ledger.unlinkTransactionApplication(db, first)).rejects.toThrow(/cobro/i);
  expect(await db.debts.get(targetId)).toMatchObject({ amount: 100, paidAmount: 40, status: 'ACTIVE' });
  await payment(targetId, 60);
  expect(await db.debts.get(targetId)).toMatchObject({ paidAmount: 100, status: 'SETTLED' });
});

it('records partial and final fresh collections and credits the account only once per collection', async () => {
  expect(ledger.registerDebtPayment).toBeTypeOf('function');
  const { targetId: debtId } = await assign(await expense(75));
  await db.app_config.put({ key: 'baseCurrency', value: 'USD' });
  const first = await ledger.registerDebtPayment(db, { debtId, accountId: account, debtAmount: 25, date: '2026-12-02' });
  expect(await db.transactions.get(first.transactionId)).toMatchObject({ type: 'IN', cashflowKind: 'DEBT_PAYMENT', amount: 25 });
  expect(await db.debts.get(debtId)).toMatchObject({ paidAmount: 25, status: 'ACTIVE' });
  await expect(ledger.registerDebtPayment(db, { debtId, accountId: account, debtAmount: 51 })).rejects.toThrow();
  expect(await db.accounts.get(account)).toMatchObject({ balance: 325 });
  await ledger.registerDebtPayment(db, { debtId, accountId: account, debtAmount: 50 });
  expect(await db.debts.get(debtId)).toMatchObject({ paidAmount: 75, status: 'SETTLED' });
  expect(await db.accounts.get(account)).toMatchObject({ balance: 375 });
});

it('preserves outside origins when deleting a receipt that first created the receivable', async () => {
  const { receiptId } = await createReceiptExpense(db, {
    accountId: account, date: '2026-12-02', description: 'Compra',
    invoiceCurrency: 'USD', paymentAmount: 100, invoiceTotal: 100, hasTaxBreakdown: false,
    parts: [{ grossAmount: 100, ownerThirdPartyId: person, destination: { type: 'CREATE_RECEIVABLE' } }],
  });
  const target = await db.debts.where('thirdPartyId').equals(person).first();
  await assign(await expense(30), { targetId: target.id });
  await payment(target.id, 25);
  await deleteReceiptGroup(db, receiptId);
  expect(await db.debts.get(target.id)).toMatchObject({ amount: 30, paidAmount: 25, receiptId: null });
  expect(await db.transaction_applications.where('targetId').equals(target.id).count()).toBe(2);
});

it('keeps installment receivables out of expense accumulation', async () => {
  const targetId = await db.debts.add({ thirdPartyId: person, type: 'COBRAR', currency: 'USD', amount: 100, isRecurring: true });
  const id = await expense(50);
  await expect(assign(id, { targetId })).rejects.toThrow(/cuotas/);
  const added = await assign(id, { createNew: true });
  expect(added.targetId).not.toBe(targetId);
  expect(await db.debts.get(targetId)).toMatchObject({ amount: 100 });
});

it('keeps a collectible minor unit open in a three-decimal debt', async () => {
  await db.currencies.put({ code: 'USD', decimalPlaces: 3 });
  const { targetId: debtId } = await assign(await expense(1));
  await ledger.registerDebtPayment(db, { debtId, accountId: account, debtAmount: 0.999 });
  const debt = await db.debts.get(debtId);
  expect(debt.status).toBe('ACTIVE');
  expect(ledger.isOpenReceivable(debt)).toBe(true);
  await ledger.registerDebtPayment(db, { debtId, accountId: account, debtAmount: 0.001 });
  expect(await db.debts.get(debtId)).toMatchObject({ paidAmount: 1, status: 'SETTLED' });
});

it('records a collection in a lot currency without treating it as budget income', async () => {
  await db.app_config.bulkPut([{ key: 'baseCurrency', value: 'USD' }, { key: 'lotCurrency', value: 'VES' }]);
  const vesAccount = await db.accounts.add({ currency: 'VES', balance: 20 });
  const { targetId: debtId } = await assign(await expense(50));
  const applied = await ledger.registerDebtPayment(db, { debtId, accountId: vesAccount, debtAmount: 10, accountAmount: 1200 });
  expect(applied).toMatchObject({ sourceAmount: 1200, targetAmount: 10, kind: 'DEBT_PAYMENT' });
  expect(await db.accounts.get(vesAccount)).toMatchObject({ balance: 1220 });
  expect(await db.lots.filter(lot => lot.accountId === vesAccount).first()).toMatchObject({ amount: 1200, costAmount: 10 });
  expect(ledger.isBudgetIncomeTransaction(await db.transactions.get(applied.transactionId))).toBe(false);
});

it('includes compensation among collections that protect accumulated origins', async () => {
  const first = await expense(70);
  const second = await expense(30);
  const { targetId: receivableDebtId } = await assign(first);
  await assign(second, { targetId: receivableDebtId });
  const payableDebtId = await db.debts.add({ type: 'PAGAR', currency: 'USD', amount: 40, thirdPartyId: person, status: 'ACTIVE' });
  const { compensationGroupId } = await compensateDebts(db, {
    receivableDebtId, payableDebtId, receivableAmount: 40, payableAmount: 40,
  });
  await expect(ledger.unlinkTransactionApplication(db, first)).rejects.toThrow(/compensación/);
  await unlinkDebtCompensation(db, compensationGroupId);
  await ledger.unlinkTransactionApplication(db, first);
  expect(await db.debts.get(receivableDebtId)).toMatchObject({ amount: 30, paidAmount: 0 });
});
