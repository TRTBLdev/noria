import { getDebtRemainingAmount } from './debtAllocation.js';

const toTimestamp = value => {
  if (!value) return 0;
  const ts = new Date(value).getTime();
  return Number.isFinite(ts) ? ts : 0;
};

const sortFifo = debts => [...debts].sort((left, right) => {
  const diff = toTimestamp(left.createdAt) - toTimestamp(right.createdAt);
  if (diff !== 0) return diff;
  return (Number(left.id) || 0) - (Number(right.id) || 0);
});

export function allocateDebtFifo(debts, amount, decimals) {
  const factor = 10 ** decimals;
  let left = Math.round(amount * factor);
  return sortFifo(debts).map(debt => {
    const remaining = Math.round(getDebtRemainingAmount(debt) * factor);
    const applied = Math.min(left, remaining);
    left -= applied;
    return {
      debtId: debt.id,
      description: debt.description,
      currency: debt.currency,
      remainingBefore: remaining / factor,
      appliedAmount: applied / factor,
      remainingAfter: (remaining - applied) / factor,
      willSettle: applied > 0 && remaining === applied,
    };
  }).filter(row => row.appliedAmount > 0);
}
