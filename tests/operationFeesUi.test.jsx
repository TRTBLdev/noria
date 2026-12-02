import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import OperationFeeFields, { selectedFeeConfig } from '../src/components/OperationFeeFields.jsx';
import PaymentMethodSelector from '../src/components/PaymentMethodSelector.jsx';
import { openReceiptDraft, readReceiptDraft } from '../src/utils/receiptDraft.js';

const tags = [{ id: 8, name: 'Servicios bancarios', kind: 'EXPENSE' }];

it('renders the switch, category and total when an instrument fee applies', () => {
  const props = { id: 'fee', currency: 'VES', amount: 100, currencies: [], tariff: { feePercentage: 2 }, tags, onChange() {} };
  const settings = selectedFeeConfig({ automatic: true, manual: '3' }, null, tags);
  const active = renderToStaticMarkup(<OperationFeeFields {...props} value={settings} />);
  expect(active).toMatch(/id="fee-automatic"[^>]*aria-pressed="true"/);
  expect(active).toContain('Categoría de la comisión');
  expect(active).toMatch(/Débito total en cuenta origen[^]*105\.00/);
  const disabled = renderToStaticMarkup(<OperationFeeFields {...props} value={{ automatic: false, manual: '' }} />);
  expect(disabled).not.toContain('id="fee-category"');
});

it('shows the mobile payment name under its source account', () => {
  const html = renderToStaticMarkup(<PaymentMethodSelector label="Cuenta / Instrumento origen"
    value="inst-8" onChange={() => {}} activeAccounts={[{ id: 1, name: 'Banesco', currency: 'VES' }]}
    instruments={[{ id: 8, accountId: 1, type: 'MOBILE_PAYMENT' }]} />);
  expect(html).toContain('Cuenta / Instrumento origen');
  expect(html).toMatch(/value="inst-8" selected="">Banesco — Pago Móvil \(VES\)/);
});

it('passes commission input with the original payment method to the ticket draft', () => {
  const feeConfig = { automatic: false, manual: '5', tagId: 8 };
  let locationState;
  openReceiptDraft((path, { state }) => { locationState = state; }, { amount: '100', paymentMethod: 'inst-8', feeConfig });
  expect(readReceiptDraft(locationState, false)).toMatchObject({ paymentMethod: 'inst-8', feeConfig });
  expect(readReceiptDraft(locationState, true)).toEqual({});
});
