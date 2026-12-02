import { beforeEach, afterAll, expect, it } from 'vitest';
import { db } from '../src/db/db.js';
import * as operations from '../src/db/operationFees.js';
import { consumeCurrencyLots, createCurrencyLot, parseLotConsumption } from '../src/db/currencyLots.js';
import { deleteTransactionSafely, updateTransactionSafely } from '../src/db/transactionSafety.js';
import { createReceiptExpense, updateTransactionGroup, deleteReceiptGroup, splitExistingTransaction, loadTransactionGroupForEdit } from '../src/db/receipts.js';
import { isPersonalExpenseTransaction } from '../src/db/transactionApplications.js';

let source, target, instrument, tag;
const date = '2026-12-02';
beforeEach(async () => {
  await db.delete();
  await db.open();
  await db.app_config.bulkPut([{ key: 'baseCurrency', value: 'USD' }, { key: 'lotCurrency', value: 'VES' }]);
  source = await db.accounts.add({ currency: 'VES', balance: 200, name: 'Origen' });
  target = await db.accounts.add({ currency: 'VES', balance: 0, name: 'Destino' });
  instrument = await db.instruments.add({ accountId: source, feePercentage: 10, feeFixed: 0 });
  tag = await db.tags.add({ name: 'Banco', kind: 'EXPENSE', pillar: 'NEED' });
  for (const [amount, costAmount, day] of [[100, 10, 1], [100, 5, 2]]) {
    await createCurrencyLot(db, { accountId: source, currency: 'VES', amount, costCurrency: 'USD', costAmount, date: new Date(2026, 10, day) });
  }
});
afterAll(() => db.close());
const transfer = fields => operations.registerOwnTransfer(db, { sourceId: source, targetId: target, amount: 100, received: 100, date, ...fields });
const fee = fields => ({ automatic: true, tagId: tag, ...fields });
const receipt = fields => ({
  accountId: source, instrumentId: instrument, date, invoiceCurrency: 'VES', invoiceTotal: 100, paymentAmount: 100,
  hasTaxBreakdown: false, parts: [{ grossAmount: 100, tagId: tag }], ...fields,
});

it.each([[undefined, {}, 0], ['instrument', {}, 10], ['instrument', { automatic: false, manual: 3 }, 3],
  ['instrument', { manual: 2 }, 12]])('applies transfer fees and reverses both sides (%s, %j)', async (method, options, charge) => {
  expect(typeof operations.registerOwnTransfer).toBe('function');
  const result = await transfer({ instrumentId: method ? instrument : null, feeConfig: fee(options) });
  const rows = await db.transactions.where('transferId').equals(result.transferId).toArray();
  const out = rows.find(tx => tx.type === 'TRANSFER_OUT');
  const incoming = rows.find(tx => tx.type === 'TRANSFER_IN');
  const child = rows.find(tx => tx.isTransferFee);
  expect(out.amount).toBe(100);
  expect(incoming.amount).toBe(100);
  expect((await db.accounts.get(source)).balance).toBe(100 - charge);
  expect((await db.accounts.get(target)).balance).toBe(100);
  const moved = await db.lots.where('transactionId').equals(result.transferId).toArray();
  expect(moved).toMatchObject([{ amount: 100, costAmount: 10, accountId: target }]);
  if (charge) {
    expect(child).toMatchObject({ amount: charge, tagId: tag, instrumentId: instrument, baseAmount: charge / 20 });
    expect(parseLotConsumption(child.lotConsumption)[0].lotId).not.toBe(parseLotConsumption(out.lotConsumption)[0].lotId);
    expect(isPersonalExpenseTransaction(child)).toBe(true);
    await expect(deleteTransactionSafely(db, child)).rejects.toThrow(/principal/i);
  } else expect(child).toBeUndefined();
  await deleteTransactionSafely(db, incoming);
  expect((await db.accounts.get(source)).balance).toBe(200);
  expect((await db.accounts.get(target)).balance).toBe(0);
  expect(await db.transactions.count()).toBe(0);
  expect((await db.lots.toArray()).map(lot => lot.remainingAmount)).toEqual([100, 100]);
});

it('rolls back when the balance or the FIFO cannot cover the combined debit', async () => {
  await expect(transfer({ amount: 195, received: 195, instrumentId: instrument, feeConfig: fee() })).rejects.toThrow();
  await db.accounts.update(source, { balance: 300 });
  await expect(transfer({ amount: 195, received: 195, instrumentId: instrument, feeConfig: fee() })).rejects.toThrow();
  expect(await db.transactions.count()).toBe(0);
  expect((await db.lots.toArray()).map(lot => lot.remainingAmount)).toEqual([100, 100]);
  expect((await db.accounts.get(source)).balance).toBe(300);
});

it('keeps quick expense principal net and recalculates the linked fee using its historical tariff', async () => {
  const { id } = await operations.registerOwnExpense(db, { accountId: source, instrumentId: instrument, amount: 100, date, tagId: tag, feeConfig: fee() });
  let parent = await db.transactions.get(id);
  expect(parent.amount).toBe(100);
  expect(await db.transactions.get(parent.feeTransactionId)).toMatchObject({ amount: 10, feeParentTransactionId: id });
  await db.instruments.update(instrument, { feePercentage: 50 });
  await updateTransactionSafely(db, id, { amount: 90 });
  parent = await db.transactions.get(id);
  expect(parent.amount).toBe(90);
  expect(await db.transactions.get(parent.feeTransactionId)).toMatchObject({ amount: 9 });
  await deleteTransactionSafely(db, parent);
  expect(await db.transactions.count()).toBe(0);
  expect((await db.accounts.get(source)).balance).toBe(200);
});

it('keeps receipt fragments and VAT net and rebuilds or deletes the commission with the receipt', async () => {
  const result = await createReceiptExpense(db, receipt({
    feeConfig: fee(), hasTaxBreakdown: true, taxableBase: 80, exemptBase: 7.2, taxAmount: 12.8,
    parts: [{ baseAmount: 80, taxTreatment: 'TAXABLE', tagId: tag }, { baseAmount: 7.2, taxTreatment: 'EXEMPT', tagId: tag }],
  }));
  const { receiptId } = result;
  expect(result.transactions.reduce((sum, tx) => sum + tx.amount, 0)).toBe(100);
  expect(result.transactions[0]).toMatchObject({ invoiceTaxAmount: 12.8, invoiceSettlementAmount: 92.8 });
  expect(await db.transactions.filter(tx => tx.isOperationFee).first()).toMatchObject({ amount: 10, receiptId });
  await updateTransactionGroup(db, receiptId, receipt({ feeConfig: fee({ automatic: false, manual: 2 }) }));
  expect(await db.transactions.filter(tx => tx.isOperationFee).first()).toMatchObject({ amount: 2, receiptId });
  await deleteReceiptGroup(db, receiptId);
  expect(await db.transactions.count()).toBe(0);
  expect((await db.accounts.get(source)).balance).toBe(200);
});

it('preserves an embedded legacy receipt fee when no separated policy is supplied', async () => {
  const result = await createReceiptExpense(db, receipt({ feeAmount: 8 }));
  expect(result.transactions[0]).toMatchObject({ amount: 108, fee: 8 });
  expect(await db.transactions.count()).toBe(1);
  await deleteReceiptGroup(db, result.receiptId);
  expect((await db.accounts.get(source)).balance).toBe(200);
});

it('rejects a historical tariff instrument when a receipt is moved to a different account', async () => {
  const { receiptId } = await createReceiptExpense(db, receipt({ feeConfig: fee() }));
  await createCurrencyLot(db, { accountId: target, currency: 'VES', amount: 200, costCurrency: 'USD', costAmount: 20, date: new Date(2026, 10, 1) });
  await db.accounts.update(target, { balance: 200 });
  await expect(updateTransactionGroup(db, receiptId, receipt({ accountId: target, feeConfig: fee() }))).rejects.toThrow(/instrumento/i);
  expect((await db.receipts.get(receiptId)).accountId).toBe(source);
  expect((await db.accounts.get(source)).balance).toBe(90);
  expect((await db.accounts.get(target)).balance).toBe(200);
});

it('keeps every row intact if even a fractional destination lot has been spent', async () => {
  await db.currencies.put({ code: 'VES', decimalPlaces: 3 });
  const { outId, transferId } = await transfer({ instrumentId: instrument, feeConfig: fee() });
  await consumeCurrencyLots(db, { accountId: target, currency: 'VES', amount: 0.001, throughDate: new Date(2026, 11, 2) });
  await expect(deleteTransactionSafely(db, { id: outId })).rejects.toThrow(/consumido/);
  expect(await db.transactions.where('transferId').equals(transferId).count()).toBe(3);
  expect((await db.accounts.get(source)).balance).toBe(90);
  expect((await db.lots.where('transactionId').equals(transferId).first()).remainingAmount).toBe(99.999);
});

it('reassigns the fee to a retrospective split and restores the full cash debit on deletion', async () => {
  const { id, feeTransactionId } = await operations.registerOwnExpense(db, {
    accountId: source, instrumentId: instrument, amount: 100, date, tagId: tag, feeConfig: fee(),
  });
  const split = await splitExistingTransaction(db, id, [{ amount: 40, tagId: tag }, { amount: 60, tagId: tag }]);
  expect(await db.transactions.get(feeTransactionId)).toMatchObject({ receiptId: split.receiptId, feeParentTransactionId: null });
  const loaded = await loadTransactionGroupForEdit(db, split.receiptId);
  expect(loaded.transactions.map(tx => tx.amount)).toEqual([40, 60]);
  await deleteReceiptGroup(db, split.receiptId);
  expect(await db.transactions.count()).toBe(0);
  expect((await db.accounts.get(source)).balance).toBe(200);
});

it('keeps maceta allocation deltas separate from commission and restores them with the transfer', async () => {
  const macetaId = await db.macetas.add({ name: 'Reserva', currency: 'VES', currentAmount: 120 });
  const allocationId = await db.maceta_allocations.add({ macetaId, accountId: source, amount: 120, currency: 'VES', locked: false });
  const result = await transfer({ instrumentId: instrument, feeConfig: fee(), sourceMacetaId: macetaId, targetMacetaId: macetaId });
  expect((await db.maceta_allocations.get(allocationId)).amount).toBe(20);
  expect((await db.macetas.get(macetaId)).currentAmount).toBe(120);
  await deleteTransactionSafely(db, { id: result.outId });
  expect(await db.maceta_allocations.toArray()).toMatchObject([{ id: allocationId, accountId: source, amount: 120 }]);
  expect((await db.accounts.get(source)).balance).toBe(200);
});

it('rejects an edit if the only available extra FIFO is dated later than the expense', async () => {
  const { id, feeTransactionId } = await operations.registerOwnExpense(db, {
    accountId: source, instrumentId: instrument, amount: 180, date, tagId: tag, feeConfig: fee(),
  });
  await createCurrencyLot(db, { accountId: source, currency: 'VES', amount: 100, costCurrency: 'USD', costAmount: 10, date: new Date(2026, 11, 3) });
  await expect(updateTransactionSafely(db, id, { amount: 190 })).rejects.toThrow(/lotes/i);
  expect(await db.transactions.get(id)).toMatchObject({ amount: 180, feeTransactionId });
  expect(await db.transactions.get(feeTransactionId)).toMatchObject({ amount: 18 });
  expect((await db.accounts.get(source)).balance).toBe(2);
});

it('keeps the fee out of the transferred exchange rate and the destination FIFO cost', async () => {
  const usd = await db.accounts.add({ currency: 'USD', balance: 30, name: 'USD' });
  const usdInstrument = await db.instruments.add({ accountId: usd, feePercentage: 10 });
  const { transferId, outId, inId } = await transfer({ sourceId: usd, targetId: target,
    amount: 10, received: 1200, instrumentId: usdInstrument, feeConfig: fee() });
  expect(await db.transactions.get(outId)).toMatchObject({ amount: 10, exchangeRate: 120 });
  expect(await db.transactions.get(inId)).toMatchObject({ amount: 1200, baseAmount: 10 });
  expect(await db.lots.where('transactionId').equals(transferId).first()).toMatchObject({ amount: 1200, costAmount: 10 });
  expect((await db.accounts.get(usd)).balance).toBe(19);
  expect((await db.app_config.get('lastTransferFeeTagId')).value).toBe(tag);
  expect(await db.app_config.get('lastExpenseFeeTagId')).toBeUndefined();
  await deleteTransactionSafely(db, { id: outId });
  expect((await db.accounts.get(usd)).balance).toBe(30);
});
