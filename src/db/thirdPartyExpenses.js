import { convertAmountToBase } from '../utils/currency.js';

export const THIRD_PARTY_CURRENCIES = ['VES', 'USD'];

export async function validateThirdPartyPayment(db, thirdPartyId, currency) {
  if (!THIRD_PARTY_CURRENCIES.includes(currency)) throw new Error('Selecciona VES o USD como moneda del pago.');
  if (!thirdPartyId || !await db.third_parties.get(Number(thirdPartyId))) {
    throw new Error('Selecciona quién pagó el gasto.');
  }
  return Number(thirdPartyId);
}

export function thirdPartyBaseAmount({ amount, currency, baseCurrency, currencies, documentBaseAmount, manualBaseAmount }) {
  const converted = currency === baseCurrency ? amount
    : documentBaseAmount ?? convertAmountToBase(amount, currency, baseCurrency, [], currencies);
  if (converted != null) return converted;
  const manual = Number(manualBaseAmount);
  if (!baseCurrency || !Number.isFinite(manual) || manual <= 0) {
    throw new Error('Indica un equivalente positivo en la moneda base del presupuesto.');
  }
  return manual;
}

export async function assertThirdPartyPayableEditable(db, id) {
  if (!id) return;
  const payments = await db.transaction_applications.where('[targetType+targetId]').equals(['DEBT', id])
    .filter(app => app.kind === 'DEBT_PAYMENT').count();
  if (payments) throw new Error('Desvincula primero los abonos o las compensaciones desde Deudas.');
}

export async function saveThirdPartyPayable(db, id, { amount, currency, thirdPartyId, description, date, ...origin }) {
  if (!(amount > 0)) {
    if (id) await db.debts.delete(id);
    return null;
  }
  const fields = {
    amount, totalAmount: amount, currency, thirdPartyId, type: 'PAGAR', description: description || 'Gasto pagado por un tercero',
    createdAt: date, generatedFromThirdPartyExpense: true, ...origin,
  };
  if (id) {
    if (!await db.debts.update(id, fields)) throw new Error('La deuda del gasto ya no existe.');
    return id;
  }
  return db.debts.add({ ...fields, paidAmount: 0, status: 'ACTIVE', dueDate: null });
}
