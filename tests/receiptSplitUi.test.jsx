import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Route, Routes } from 'react-router-dom';
import { StaticRouter } from 'react-router-dom/server';
import { expect, it } from 'vitest';
import TransactionsScreen from '../src/screens/TransactionsScreen.jsx';
import ReceiptSplitScreen, * as receipt from '../src/screens/ReceiptSplitScreen.jsx';
import { openReceiptDraft } from '../src/utils/receiptDraft.js';

const renderRoute = (location, path, Screen) => renderToStaticMarkup(
  <StaticRouter location={location}><Routes><Route path={path} element={<Screen />} /></Routes></StaticRouter>
);

it('shows the history shortcut and hydrates the receipt from router state', () => {
  expect(renderRoute('/transactions', '/transactions', TransactionsScreen)).toContain('Dividir ticket');
  let location;
  openReceiptDraft((pathname, options) => { location = { pathname, state: options.state }; }, {
    date: '2026-11-29', amount: '151.25', description: 'Market draft', thirdPartyPaid: true,
    payer: { name: 'Ana Gomez', id: '7', currency: 'VES', equivalent: '' }, paymentCurrency: 'VES',
  });
  const html = renderRoute(location, '/transactions/receipt', ReceiptSplitScreen);
  expect(html).toMatch(/id="group-date"[^>]+value="2026-11-29"/);
  expect(html).toMatch(/id="group-payment"[^>]+value="151\.25"/);
  expect(html).toMatch(/id="group-description"[^>]+value="Market draft"/);
  expect(html).toMatch(/id="receipt-third-party-payer"[^>]+value="Ana Gomez"/);
  expect(html).toMatch(/id="receipt-total"[^>]+value="151\.25"/);
  const edit = renderRoute({ ...location, pathname: '/transactions/receipt/existing' }, '/transactions/receipt/:receiptId', ReceiptSplitScreen);
  expect(edit).not.toContain('Market draft');
  expect(edit).not.toContain('Ana Gomez');
});

it('hides goal controls in receipt markup even when a legacy line still has a goal', () => {
  expect(receipt.ReceiptFields).toBeTypeOf('function');
  const props = {
    activeCurrencies: [], currencies: [], invoiceCurrency: 'USD', paymentCurrency: 'USD',
    receiptParts: [{ key: 1, amount: '10', ownerMode: 'SELF', destinationType: 'GOAL', targetId: '7' }],
    receiptBalance: { assigned: 10, total: 10, remaining: 0, overage: 0, balanced: true, closingLines: [] },
    receiptPreview: [], thirdParties: [], goals: [{ id: 7, name: 'Existing goal', currency: 'USD' }], tags: [],
    includesOtherItems: true,
  };
  const own = renderToStaticMarkup(<receipt.ReceiptFields {...props} thirdPartyPaid={false} />);
  expect(own).toContain('Existing goal');
  expect(own).toContain('Otra persona');
  const external = renderToStaticMarkup(<receipt.ReceiptFields {...props} thirdPartyPaid />);
  expect(external).toContain('Parte de quien pag');
  expect(external).not.toContain('Existing goal');
  expect(external).not.toContain('id="part-destination-0"');
  expect(external).not.toContain('id="part-goal-0"');
});
