import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import * as currency from '../src/utils/currency.js';
import ThirdPartyPaymentFields, * as fields from '../src/components/ThirdPartyPaymentFields.jsx';
import { readReceiptDraft, receiptDraftLocation } from '../src/utils/receiptDraft.js';

const vesRate = { currency: 'VES', conversionMode: 'RATE', rate: '100' };

it('uses VES per USD for both payment directions', () => {
  expect(currency.getManualBaseAmount).toBeTypeOf('function');
  expect(currency.getManualBaseAmount({ amount: 1200, payment: vesRate, baseCurrency: 'USD' })).toBe(12);
  expect(currency.getManualBaseAmount({ amount: 12, payment: { ...vesRate, currency: 'USD' }, baseCurrency: 'VES' })).toBe(1200);
});

it('recalculates from the carried rate and respects the base currency precision', () => {
  const { state } = receiptDraftLocation({ paymentCurrency: 'VES', amount: '100', payer: { ...vesRate, rate: '3' } });
  const draft = readReceiptDraft(state, false);
  const config = { payment: draft.payer, baseCurrency: 'USD', currencies: [{ code: 'USD', decimalPlaces: 3 }] };
  expect(currency.getManualBaseAmount({ ...config, amount: draft.amount })).toBe(33.333);
  expect(currency.getManualBaseAmount({ ...config, amount: '200' })).toBe(66.667);
  expect(currency.getManualBaseAmount({ ...config, amount: '200', payment: { ...vesRate, rate: '0', equivalent: '42' } })).toBeNull();
  expect(currency.getManualBaseAmount({ ...config, amount: '200', payment: { currency: 'VES', equivalent: '42' } })).toBe(42);
});

it('renders both editable conversion fields with the rate-origin equivalent', () => {
  const props = { id: 'pay', value: { ...vesRate, name: 'Ana', id: '7' }, amount: '1200', thirdParties: [], baseCurrency: 'USD' };
  const html = renderToStaticMarkup(<ThirdPartyPaymentFields {...props} needsEquivalent />);
  expect(html).toContain('VES por 1 USD');
  expect(html).toMatch(/id="pay-rate"[^>]*value="100"/);
  expect(html).toMatch(/id="pay-equivalent"[^>]*value="12"/);
  expect(html).not.toContain('id="pay-conversion"');
  const automatic = renderToStaticMarkup(<ThirdPartyPaymentFields {...props} needsEquivalent={false} />);
  expect(automatic).not.toContain('id="pay-rate"');
  expect(automatic).not.toContain('id="pay-equivalent"');
});

it('derives a rate from an entered equivalent in both currency directions', () => {
  expect(currency.getManualExchangeRate).toBeTypeOf('function');
  expect(currency.getManualExchangeRate({ amount: 1200, payment: { currency: 'VES', equivalent: '12' }, baseCurrency: 'USD' })).toBe(100);
  expect(currency.getManualExchangeRate({ amount: 24, payment: { currency: 'USD', equivalent: '1200' }, baseCurrency: 'VES' })).toBe(50);
  expect(currency.getManualExchangeRate({ amount: 0, payment: { currency: 'VES', equivalent: '12' }, baseCurrency: 'USD' })).toBeNull();
});

it('keeps the entered equivalent when the amount changes and renders its new rate', () => {
  const value = { name: 'Ana', id: '7', currency: 'VES', conversionMode: 'AMOUNT', equivalent: '12', rate: '' };
  const props = { id: 'pay', value, amount: '2400', thirdParties: [], baseCurrency: 'USD', needsEquivalent: true };
  const html = renderToStaticMarkup(<ThirdPartyPaymentFields {...props} />);
  expect(html).toMatch(/id="pay-rate"[^>]*value="200"/);
  expect(html).toMatch(/id="pay-equivalent"[^>]*value="12"/);
  expect(currency.getManualBaseAmount({ amount: 2400, payment: value, baseCurrency: 'USD' })).toBe(12);
});

it('marks each payment origin when selected', () => {
  expect(fields.PaymentOriginChoice).toBeTypeOf('function');
  const own = renderToStaticMarkup(<fields.PaymentOriginChoice value="OWN" />);
  expect(own).toMatch(/<button[^>]*aria-pressed="true"[^>]*>Cuenta propia/);
  expect(own).toMatch(/<button[^>]*aria-pressed="false"[^>]*>Pagado por un tercero/);
  const thirdParty = renderToStaticMarkup(<fields.PaymentOriginChoice value="THIRD_PARTY" />);
  expect(thirdParty).toMatch(/<button[^>]*aria-pressed="true"[^>]*>Pagado por un tercero/);
});
