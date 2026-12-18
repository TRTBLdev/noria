import { getDebtRemainingAmount } from './debtAllocation.js';
import { roundMoney } from './moneyAllocation.js';

const toTimestamp = value => {
  if (!value) return 0;
  const parsed = value instanceof Date
    ? value
    : (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
      ? new Date(`${value}T12:00:00`)
      : new Date(value));
  const time = parsed.getTime();
  return Number.isFinite(time) ? time : 0;
};

const getDebtNextDueDate = debt => {
  if (debt?.isRecurring && Array.isArray(debt.debtAnchors) && debt.debtAnchors.length > 0) {
    const pending = [...debt.debtAnchors]
      .filter(anchor => anchor.status === 'PENDING')
      .sort((left, right) => (left.installmentNumber ?? 0) - (right.installmentNumber ?? 0))[0];
    if (pending?.nextDueDate) return pending.nextDueDate;
  }
  return debt?.dueDate || null;
};

/**
 * Groups active debts by (thirdPartyId, currency) when a third party has 2+ debts in the same currency.
 * Preserves single debts and unlinked debts as individual rows without redundant wrappers.
 */
export function groupActiveDebtsByPartyAndCurrency(debts = [], referenceDate = new Date()) {
  const buckets = new Map();
  const entries = [];

  for (const debt of debts) {
    if (!debt) continue;
    if (debt.thirdPartyId == null || debt.thirdPartyId === '') {
      entries.push({ kind: 'SINGLE', key: `debt-${debt.id}`, debt });
      continue;
    }

    const bucketKey = `${debt.type || 'DEBT'}:${debt.thirdPartyId}:${debt.currency || ''}`;
    if (!buckets.has(bucketKey)) {
      const bucket = [];
      buckets.set(bucketKey, bucket);
      entries.push({ kind: 'BUCKET', key: bucketKey, bucket });
    }
    buckets.get(bucketKey).push(debt);
  }

  const todayStart = new Date(referenceDate);
  todayStart.setHours(0, 0, 0, 0);

  return entries.map(entry => {
    if (entry.kind === 'SINGLE') return entry;

    const { bucket, key } = entry;
    if (bucket.length === 1) {
      const debt = bucket[0];
      return { kind: 'SINGLE', key: `debt-${debt.id}`, debt };
    }

    const orderedDebts = [...bucket].sort((left, right) => {
      const timeDiff = toTimestamp(left.createdAt) - toTimestamp(right.createdAt);
      if (timeDiff !== 0) return timeDiff;
      return (Number(left.id) || 0) - (Number(right.id) || 0);
    });

    const first = orderedDebts[0];
    let totalAmount = 0;
    let paidAmount = 0;
    let remaining = 0;
    let earliestCreatedAt = null;
    let latestCreatedAt = null;
    let nextDueDate = null;
    let hasOverdue = false;

    for (const debt of orderedDebts) {
      const debtTotal = Number(debt.totalAmount ?? debt.amount) || 0;
      const debtPaid = Number(debt.paidAmount) || 0;
      const debtRemaining = getDebtRemainingAmount(debt);
      totalAmount += debtTotal;
      paidAmount += debtPaid;
      remaining += debtRemaining;

      if (debt.createdAt) {
        const ts = toTimestamp(debt.createdAt);
        if (ts > 0 && (!earliestCreatedAt || ts < toTimestamp(earliestCreatedAt))) {
          earliestCreatedAt = debt.createdAt;
        }
        if (ts > 0 && (!latestCreatedAt || ts > toTimestamp(latestCreatedAt))) {
          latestCreatedAt = debt.createdAt;
        }
      }

      const candidateDue = getDebtNextDueDate(debt);
      if (candidateDue) {
        const dueTs = toTimestamp(candidateDue);
        if (dueTs > 0) {
          if (!nextDueDate || dueTs < toTimestamp(nextDueDate)) {
            nextDueDate = candidateDue;
          }
          if (dueTs < todayStart.getTime()) {
            hasOverdue = true;
          }
        }
      }
    }

    return {
      kind: 'GROUP',
      key,
      thirdPartyId: first.thirdPartyId,
      thirdPartyName: first.thirdParty?.name || first.thirdPartyName || 'Tercero',
      currency: first.currency,
      type: first.type,
      debts: orderedDebts,
      count: orderedDebts.length,
      totalAmount,
      paidAmount,
      remaining,
      earliestCreatedAt,
      latestCreatedAt,
      nextDueDate,
      hasOverdue,
    };
  });
}

/**
 * Computes net balance per (thirdPartyId, currency) across all active COBRAR and PAGAR debts.
 * net > 0 => third party owes user (Por cobrar); net < 0 => user owes third party (Por pagar).
 */
export function buildPartyNetBalances(debts = []) {
  const map = new Map();

  for (const debt of debts) {
    if (!debt || debt.thirdPartyId == null || debt.thirdPartyId === '') continue;
    if (['SETTLED', 'WRITTEN_OFF', 'CANCELLED'].includes(debt.status)) continue;
    const remaining = roundMoney(getDebtRemainingAmount(debt), 8);
    if (remaining <= 0) continue;

    const currency = debt.currency || '';
    const key = `${debt.thirdPartyId}:${currency}`;
    if (!map.has(key)) {
      map.set(key, {
        key,
        thirdPartyId: debt.thirdPartyId,
        thirdParty: debt.thirdParty || { id: debt.thirdPartyId, name: debt.thirdPartyName || 'Tercero' },
        thirdPartyName: debt.thirdParty?.name || debt.thirdPartyName || 'Tercero',
        currency,
        cobrarTotal: 0,
        pagarTotal: 0,
        net: 0,
        cobrarDebts: [],
        pagarDebts: [],
        canCompensate: false,
      });
    }

    const entry = map.get(key);
    if (debt.type === 'COBRAR') {
      entry.cobrarTotal = roundMoney(entry.cobrarTotal + remaining, 8);
      entry.cobrarDebts.push(debt);
    } else if (debt.type === 'PAGAR') {
      entry.pagarTotal = roundMoney(entry.pagarTotal + remaining, 8);
      entry.pagarDebts.push(debt);
    }
  }

  return [...map.values()]
    .map(entry => ({
      ...entry,
      net: roundMoney(entry.cobrarTotal - entry.pagarTotal, 8),
      canCompensate: entry.cobrarDebts.length > 0 && entry.pagarDebts.length > 0,
    }))
    .sort((left, right) => {
      if (left.canCompensate !== right.canCompensate) return left.canCompensate ? -1 : 1;
      const magDiff = Math.max(right.cobrarTotal, right.pagarTotal) - Math.max(left.cobrarTotal, left.pagarTotal);
      if (magDiff !== 0) return magDiff;
      return left.thirdPartyName.localeCompare(right.thirdPartyName);
    });
}

/**
 * Consolidates active debts into ONE visual card per person, listing all their currencies side-by-side
 * (e.g. VES and USD) without merging currencies in DB, plus per-currency net & same-currency netting flags.
 */
export function buildConsolidatedPartyCards(debts = []) {
  const byPartyCurrency = buildPartyNetBalances(debts);
  const byParty = new Map();

  for (const entry of byPartyCurrency) {
    const key = String(entry.thirdPartyId);
    if (!byParty.has(key)) {
      byParty.set(key, {
        key: `party-${entry.thirdPartyId}`,
        thirdPartyId: entry.thirdPartyId,
        thirdParty: entry.thirdParty,
        thirdPartyName: entry.thirdPartyName,
        currencies: [],
        allCobrarDebts: [],
        allPagarDebts: [],
        totalCount: 0,
        compensatableCurrencies: [],
        canCompensate: false,
      });
    }
    const card = byParty.get(key);
    card.currencies.push(entry);
    card.allCobrarDebts.push(...entry.cobrarDebts);
    card.allPagarDebts.push(...entry.pagarDebts);
    card.totalCount += entry.cobrarDebts.length + entry.pagarDebts.length;
    if (entry.canCompensate) {
      card.compensatableCurrencies.push(entry.currency);
      card.canCompensate = true;
    }
  }

  return [...byParty.values()].sort((left, right) => {
    if (left.canCompensate !== right.canCompensate) return left.canCompensate ? -1 : 1;
    if (left.currencies.length !== right.currencies.length) return right.currencies.length - left.currencies.length;
    return left.thirdPartyName.localeCompare(right.thirdPartyName);
  });
}

export function debtName(debt) {
  return debt.splitGroupId && debt.type === 'COBRAR'
    ? debt.description?.replace(/\s*\(por cobrar\)\s*$/i, '') : debt.description;
}

export function isActiveDebt(debt) {
  return debt && !['SETTLED', 'WRITTEN_OFF', 'CANCELLED'].includes(debt.status)
    && getDebtRemainingAmount(debt) > 0;
}

export async function assignGroupMembers(database, personId, { topic, creating, memberIds = [] }) {
  if (!creating) return;
  if (!topic?.trim() || !personId) throw new Error('Indica la persona y el nombre del grupo.');
  const active = (await database.debts.where('thirdPartyId').equals(personId).toArray()).filter(isActiveDebt);
  if (active.some(d => d.topic?.trim().toLowerCase() === topic.trim().toLowerCase())) {
    throw new Error('Este grupo ya existe. Selecciónalo en Grupo.');
  }
  for (const id of memberIds) {
    if (!active.some(d => d.id === id && !d.topic?.trim())) throw new Error('Revisa las deudas seleccionadas.');
    await database.debts.update(id, { topic: topic.trim() });
  }
}

/**
 * Groups active debts visually by topic/label (e.g. "Salud Mami") with totals per currency side-by-side.
 */
export function buildTopicDebtGroups(debts = []) {
  const byTopic = new Map();

  for (const debt of debts) {
    if (!isActiveDebt(debt)) continue;
    const label = debt.topic?.trim();
    if (!label) continue;
    const remaining = roundMoney(getDebtRemainingAmount(debt), 8);
    const key = String(debt.thirdPartyId) + ':' + label.toLowerCase();
    if (!byTopic.has(key)) {
      byTopic.set(key, {
        key: `topic-${key}`,
        label,
        debts: [],
        totalsByCurrency: new Map(),
      });
    }
    const group = byTopic.get(key);
    group.debts.push(debt);
    const curr = debt.currency || '';
    if (!group.totalsByCurrency.has(curr)) {
      group.totalsByCurrency.set(curr, { currency: curr, cobrar: 0, pagar: 0, net: 0 });
    }
    const bucket = group.totalsByCurrency.get(curr);
    if (debt.type === 'COBRAR') bucket.cobrar = roundMoney(bucket.cobrar + remaining, 8);
    else if (debt.type === 'PAGAR') bucket.pagar = roundMoney(bucket.pagar + remaining, 8);
    bucket.net = roundMoney(bucket.cobrar - bucket.pagar, 8);
  }

  return [...byTopic.values()]
    .map(group => ({
      key: group.key,
      label: group.label,
      debts: group.debts,
      count: group.debts.length,
      currencies: [...group.totalsByCurrency.values()],
    }))
    .sort((left, right) => right.count - left.count || left.label.localeCompare(right.label));
}
