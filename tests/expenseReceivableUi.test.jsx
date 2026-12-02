import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import DebtPaymentSheet from '../src/components/DebtPaymentSheet.jsx';
import TransactionApplicationSheet from '../src/components/TransactionApplicationSheet.jsx';

it('offers the entire original expense before any receivable is selected', () => {
  const html = renderToStaticMarkup(<TransactionApplicationSheet isOpen
    transaction={{ id: 'expense', type: 'OUT', accountId: 1, currency: 'USD', amount: 37.5 }} />);
  expect(html).toContain('id="application-receivable-person"');
  expect(html).toMatch(/id="application-expense-share"[^>]*value="37\.5"/);
  expect(html).not.toContain('id="application-receivable-choice"');
});

it('shares the collection sheet between an identified debt and the quick-entry picker', () => {
  const quick = renderToStaticMarkup(<DebtPaymentSheet isOpen selectReceivable />);
  expect(quick).toContain('Registrar cobro');
  expect(quick).toContain('id="collection-person"');
  expect(quick).not.toContain('id="debt-payment-form"');
  const fromDebt = renderToStaticMarkup(<DebtPaymentSheet isOpen
    debt={{ id: 10, type: 'COBRAR', currency: 'USD', amount: 37.5, description: 'Compra' }} />);
  expect(fromDebt).toContain('Registrar cobro');
  expect(fromDebt).toContain('id="debt-payment-form"');
  expect(fromDebt).toContain('id="payment-amount"');
  expect(fromDebt).not.toContain('id="collection-person"');
});
