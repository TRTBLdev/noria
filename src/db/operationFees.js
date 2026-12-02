import { consumeCurrencyLots, createCurrencyLot, stringifyLotConsumption } from './currencyLots.js';
import { convertAmountToBase } from '../utils/currency.js';
import { getCurrencyDecimals, roundMoney } from '../utils/moneyAllocation.js';

export const TRANSFER_FEE_TAG_KEY = 'lastTransferFeeTagId';
export const EXPENSE_FEE_TAG_KEY = 'lastExpenseFeeTagId';

export function calculateOperationFee(amount, tariff, automatic = true, manual = '', decimals = 2) {
  const percentage = Math.max(0, Number(tariff?.feePercentage) || 0);
  const fixed = Math.max(0, Number(tariff?.feeFixed) || 0);
  const automaticAmount = roundMoney(Math.max(0, Number(amount) || 0) * percentage / 100 + fixed, decimals);
  const additional = Number(manual ?? '');
  return {
    hasTariff: percentage > 0 || fixed > 0,
    automaticAmount,
    total: roundMoney((automatic ? automaticAmount : 0) + (Number.isFinite(additional) && additional > 0 ? additional : 0), decimals),
  };
}

export async function readOperationContext(db) {
  const [currencies, base, lot] = await Promise.all([
    db.currencies.toArray(), db.app_config.get('baseCurrency'), db.app_config.get('lotCurrency'),
  ]);
  return { currencies, baseCurrency: base?.value || '', lotCurrency: lot?.value || '' };
}

export function operationDate(value) {
  const date = value instanceof Date ? value : new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? value + 'T12:00:00' : value);
  if (!Number.isFinite(date.getTime())) throw new Error('Selecciona una fecha válida.');
  return date;
}

export async function resolveOperationFee(db, { account, amount, instrumentId, feeConfig = {}, currencies, previousPolicy }) {
  const instrumentKey = Number(instrumentId) || null;
  const instrument = instrumentKey ? await db.instruments.get(instrumentKey) : null;
  const historical = previousPolicy && (previousPolicy.instrumentId ?? null) === instrumentKey;
  if (instrumentKey && !historical && instrument?.accountId !== account.id) {
    throw new Error('El instrumento no corresponde a la cuenta de origen.');
  }
  const tariff = historical ? previousPolicy : instrument;
  const decimals = getCurrencyDecimals(account.currency, currencies);
  const automatic = feeConfig.automatic !== false;
  const manual = Number(feeConfig.manual ?? '');
  if (!Number.isFinite(manual) || manual < 0) throw new Error('Indica una comisión manual válida.');
  const { total } = calculateOperationFee(amount, tariff, automatic, manual, decimals);
  if (!Number.isFinite(total)) throw new Error('La comisión calculada no es válida.');
  const tag = total > 0 && feeConfig.tagId ? await db.tags.get(Number(feeConfig.tagId)) : null;
  if (total > 0 && (!tag || (tag.kind || 'EXPENSE') !== 'EXPENSE')) {
    throw new Error('Selecciona una categoría de gasto para la comisión.');
  }
  return {
    total, tag,
    policy: { instrumentId: instrumentKey, automatic, manual, tagId: tag?.id ?? null,
      feePercentage: Number(tariff?.feePercentage) || 0, feeFixed: Number(tariff?.feeFixed) || 0 },
  };
}

export async function debitValuation(db, context, account, amount, date) {
  if (account.currency === context.lotCurrency) {
    const consumed = await consumeCurrencyLots(db, {
      accountId: account.id, currency: account.currency, amount, throughDate: date,
    });
    return {
      baseAmount: consumed.baseAmount, baseCurrency: consumed.baseCurrency,
      lotConsumption: stringifyLotConsumption(consumed.consumptions),
    };
  }
  const baseAmount = convertAmountToBase(amount, account.currency, context.baseCurrency, [], context.currencies);
  return { baseAmount, baseCurrency: baseAmount === null ? null : context.baseCurrency, lotConsumption: null };
}

export async function writeOperationFee(db, { fee, context, account, date, links, preferenceKey }) {
  if (fee.total <= 0) return null;
  const valuation = await debitValuation(db, context, account, fee.total, date);
  const id = await db.transactions.add({
    type: 'OUT', cashflowKind: 'EXPENSE', description: 'Comisión bancaria', isOperationFee: true,
    accountId: account.id, currency: account.currency, amount: fee.total, date,
    instrumentId: fee.policy.instrumentId, tagId: fee.tag.id, pillar: fee.tag.pillar ?? null,
    ...valuation, ...links,
  });
  await db.app_config.put({ key: preferenceKey, value: fee.tag.id });
  return id;
}

export async function reparentExpenseFee(db, parent, receiptId) {
  if (!parent.feeTransactionId) return;
  const child = await db.transactions.get(parent.feeTransactionId);
  if (!child?.isOperationFee || child.feeParentTransactionId !== parent.id) {
    throw new Error('No se encontró la comisión vinculada al gasto.');
  }
  await db.transactions.update(child.id, { receiptId, feeParentTransactionId: null });
}

function amountInCurrency(value, account, currencies) {
  const result = roundMoney(Number(value), getCurrencyDecimals(account.currency, currencies));
  if (!Number.isFinite(result) || result <= 0) throw new Error('Indica un importe mayor a cero.');
  return result;
}

async function getActiveAccount(db, id) {
  const account = await db.accounts.get(Number(id));
  if (!account || account.isArchived) throw new Error('Selecciona una cuenta activa.');
  return account;
}

export function registerOwnExpense(db, input) {
  return db.transaction('rw', [db.accounts, db.transactions, db.lots, db.instruments, db.tags,
    db.app_config, db.currencies, db.third_parties], async () => {
    const account = await getActiveAccount(db, input.accountId);
    const context = await readOperationContext(db);
    const amount = amountInCurrency(input.amount, account, context.currencies);
    const date = operationDate(input.date);
    const fee = await resolveOperationFee(db, { ...input, account, amount, currencies: context.currencies });
    const tag = input.tagId ? await db.tags.get(Number(input.tagId)) : null;
    if (input.tagId && (!tag || (tag.kind || 'EXPENSE') !== 'EXPENSE')) throw new Error('Selecciona una categoría de gasto válida.');
    let thirdPartyId = Number(input.thirdPartyId) || null;
    const merchant = input.merchant?.trim();
    if (merchant) {
      const existing = await db.third_parties.filter(item => item.name.toLowerCase() === merchant.toLowerCase()).first();
      thirdPartyId = existing?.id ?? await db.third_parties.add({ name: merchant });
    }
    const valuation = await debitValuation(db, context, account, amount, date);
    const id = await db.transactions.add({
      type: 'OUT', cashflowKind: 'EXPENSE', accountId: account.id, date, amount, currency: account.currency,
      tagId: tag?.id ?? null, pillar: tag?.pillar || 'NEED', thirdPartyId, description: input.description || '',
      instrumentId: fee.policy.instrumentId, feePolicy: fee.policy, ...valuation,
    });
    const feeTransactionId = await writeOperationFee(db, {
      fee, context, account, date, links: { feeParentTransactionId: id }, preferenceKey: EXPENSE_FEE_TAG_KEY,
    });
    if (feeTransactionId) await db.transactions.update(id, { feeTransactionId });
    await db.accounts.update(account.id, { balance: account.balance - amount - fee.total });
    return { id, feeTransactionId };
  });
}

async function updateMacetaTotal(db, macetaId) {
  const rows = await db.maceta_allocations.where('macetaId').equals(macetaId).toArray();
  await db.macetas.update(macetaId, { currentAmount: rows.reduce((sum, item) => sum + item.amount, 0) });
}

async function writeMacetaChange(db, macetaId, account, delta) {
  if (!macetaId) return null;
  const maceta = await db.macetas.get(Number(macetaId));
  if (!maceta) throw new Error('La meta asociada ya no existe.');
  const before = await db.maceta_allocations.where('macetaId').equals(maceta.id).filter(row => row.accountId === account.id).first();
  const amount = Math.max(0, Number(before?.amount || 0) + delta);
  if (!before && !amount) return null;
  let after = null;
  if (before && amount <= 0.001) {
    await db.maceta_allocations.delete(before.id);
  } else if (before) {
    after = { ...before, amount };
    await db.maceta_allocations.put(after);
  } else {
    after = { macetaId: maceta.id, accountId: account.id, amount, currency: maceta.currency || account.currency, locked: false };
    after.id = await db.maceta_allocations.add(after);
  }
  await updateMacetaTotal(db, maceta.id);
  return { macetaId: maceta.id, accountId: account.id, before: before ?? null, after, name: maceta.name };
}

export async function revertTransferMacetas(db, changes = []) {
  for (const { macetaId, accountId, before, after } of changes) {
    const current = await db.maceta_allocations.where('macetaId').equals(macetaId).filter(row => row.accountId === accountId).first();
    const unchanged = after ? current && ['id', 'amount', 'currency', 'locked'].every(key => current[key] === after[key]) : !current;
    if (!unchanged || !await db.macetas.get(macetaId)) {
      throw new Error('La asignación a la meta cambió después de esta transferencia. Revisa la meta antes de revertir.');
    }
    if (before) await db.maceta_allocations.put(before);
    else if (current) await db.maceta_allocations.delete(current.id);
    await updateMacetaTotal(db, macetaId);
  }
}

export function registerOwnTransfer(db, input) {
  return db.transaction('rw', [db.accounts, db.transactions, db.lots, db.instruments, db.tags,
    db.app_config, db.currencies, db.maceta_allocations, db.macetas], async () => {
    const source = await getActiveAccount(db, input.sourceId);
    const target = await getActiveAccount(db, input.targetId);
    if (source.id === target.id) throw new Error('Las cuentas de origen y destino deben ser distintas.');
    const context = await readOperationContext(db);
    const amount = amountInCurrency(input.amount, source, context.currencies);
    const sameCurrency = source.currency === target.currency;
    const received = amountInCurrency(input.received ?? (sameCurrency ? amount : undefined), target, context.currencies);
    if (sameCurrency && received !== amount) throw new Error('Usa el mismo principal y registra el cargo en Comisión.');
    const date = operationDate(input.date);
    const fee = await resolveOperationFee(db, { ...input, account: source, amount, currencies: context.currencies });
    const decimals = getCurrencyDecimals(source.currency, context.currencies);
    const debit = roundMoney(amount + fee.total, decimals);
    if (!Number.isFinite(source.balance) || roundMoney(source.balance, decimals) < debit) throw new Error('El saldo de origen no cubre la transferencia y su comisión.');

    if (!Number.isFinite(target.balance)) throw new Error('La cuenta de destino no tiene un saldo válido.');

    const transferId = 'TX-' + Date.now() + '-' + Math.random().toString(36).slice(2, 9);
    const valuation = await debitValuation(db, context, source, amount, date);
    const feeTransactionId = await writeOperationFee(db, {
      fee, context, account: source, date, preferenceKey: TRANSFER_FEE_TAG_KEY,
      links: { transferId, isTransferFee: true },
    });

    const targetBaseAmount = target.currency === context.lotCurrency ? valuation.baseAmount
      : convertAmountToBase(received, target.currency, context.baseCurrency, [], context.currencies);
    if (target.currency === context.lotCurrency) {
      const lots = valuation.lotConsumption ? JSON.parse(valuation.lotConsumption) : [{
        amountConsumed: received, costConsumed: valuation.baseAmount, costCurrency: valuation.baseCurrency,
      }];
      for (const lot of lots) {
        await createCurrencyLot(db, {
          transactionId: transferId, accountId: target.id, currency: target.currency,
          amount: lot.amountConsumed, costCurrency: lot.costCurrency, costAmount: lot.costConsumed, date, sourceType: 'TRANSFER',
        });
      }
    }

    const sourceChange = await writeMacetaChange(db, input.sourceMacetaId, source, -amount);
    const targetChange = await writeMacetaChange(db, input.targetMacetaId, target, received);
    const common = { transferId, date, exchangeRate: sameCurrency ? 1 : received / amount };
    const outId = await db.transactions.add({
      ...common, ...valuation, type: 'TRANSFER_OUT', amount, currency: source.currency, accountId: source.id,
      instrumentId: fee.policy.instrumentId, targetAmount: received, targetCurrency: target.currency, targetAccountId: target.id,
      description: (input.description || 'Transferencia a ' + target.name) + (sourceChange ? ' · Retiro de meta: ' + sourceChange.name : ''),
      feeTransactionId, transferMetaChanges: [sourceChange, targetChange].filter(Boolean),
    });
    const inId = await db.transactions.add({
      ...common, type: 'TRANSFER_IN', amount: received, currency: target.currency, accountId: target.id,
      targetAmount: amount, targetCurrency: source.currency, targetAccountId: source.id,
      baseAmount: targetBaseAmount, baseCurrency: targetBaseAmount === null ? null : (target.currency === context.lotCurrency ? valuation.baseCurrency : context.baseCurrency),
      description: (input.description || 'Transferencia desde ' + source.name) + (targetChange ? ' · Reposición a meta: ' + targetChange.name : ''),
    });
    await db.accounts.update(source.id, { balance: source.balance - debit });
    await db.accounts.update(target.id, { balance: target.balance + received });
    return { transferId, outId, inId, feeTransactionId };
  });
}
