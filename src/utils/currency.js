import { getCurrencyDecimals, roundMoney } from './moneyAllocation.js';

export const getParityUnitsPerBase = (currency, currencies = []) => {
  const definition = currencies.find(item => item.code === currency);
  const unitsPerBase = Number(definition?.unitsPerBase);
  return definition?.baseRelation === 'PARITY' && Number.isFinite(unitsPerBase) && unitsPerBase > 0
    ? unitsPerBase
    : null;
};

export const convertAmountToBase = (amt, currency, baseCurrency, lots = [], currencies = []) => {
  if (!currency || !baseCurrency) return null;
  if (currency === baseCurrency) return amt;
  const parityUnits = getParityUnitsPerBase(currency, currencies);
  if (parityUnits) return amt / parityUnits;
  const currencyLots = lots.filter(l => l.currency === currency && l.remainingAmount > 0);
  const totalRemaining = currencyLots.reduce((sum, l) => sum + l.remainingAmount, 0);
  const totalBaseCost = currencyLots
    .filter(l => l.costCurrency === baseCurrency)
    .reduce((sum, l) => sum + (Number(l.remainingCostAmount) || 0), 0);
  if (totalRemaining <= 0 || totalBaseCost <= 0) return null;
  return amt * (totalBaseCost / totalRemaining);
};

export function getManualRateQuote(currency, baseCurrency) {
  if ((currency === 'VES' && baseCurrency === 'USD') || (currency === 'USD' && baseCurrency === 'VES')) {
    return { units: 'VES', per: 'USD' };
  }
  return { units: currency, per: baseCurrency };
}

export function getManualBaseAmount({ amount, payment, baseCurrency, currencies = [] }) {
  if (payment.conversionMode !== 'RATE') {
    const equivalent = Number(payment.equivalent);
    return Number.isFinite(equivalent) && equivalent > 0 ? equivalent : null;
  }

  const rate = Number(payment.rate);
  const paymentAmount = Number(amount);
  if (!payment.currency || !baseCurrency || payment.currency === baseCurrency
      || !Number.isFinite(rate) || rate <= 0 || !Number.isFinite(paymentAmount) || paymentAmount <= 0) return null;

  const { per } = getManualRateQuote(payment.currency, baseCurrency);
  const roundedPayment = roundMoney(paymentAmount, getCurrencyDecimals(payment.currency, currencies));
  const converted = payment.currency === per ? roundedPayment * rate : roundedPayment / rate;
  const equivalent = roundMoney(converted, getCurrencyDecimals(baseCurrency, currencies));
  return Number.isFinite(equivalent) && equivalent > 0 ? equivalent : null;
}

export function getManualExchangeRate({ amount, payment, baseCurrency, currencies = [] }) {
  if (!payment.currency || !baseCurrency || payment.currency === baseCurrency) return null;

  const roundedPayment = roundMoney(Number(amount), getCurrencyDecimals(payment.currency, currencies));
  const equivalent = Number(payment.equivalent);
  if (!Number.isFinite(roundedPayment) || roundedPayment <= 0
      || !Number.isFinite(equivalent) || equivalent <= 0) return null;

  const { per } = getManualRateQuote(payment.currency, baseCurrency);
  const rate = payment.currency === per ? equivalent / roundedPayment : roundedPayment / equivalent;
  return Number.isFinite(rate) && rate > 0 ? rate : null;
}
