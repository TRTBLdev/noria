import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import DebtGroupField from '../src/components/DebtGroupField.jsx';
import DebtPaymentSheet from '../src/components/DebtPaymentSheet.jsx';
import TransactionApplicationSheet from '../src/components/TransactionApplicationSheet.jsx';

it('filtra grupos e individuales por persona y limpia el nombre de splits históricos', () => {
  const debt = { type: 'COBRAR', currency: 'USD', amount: 10, thirdPartyId: 1, status: 'ACTIVE' };
  const debts = [
    { ...debt, id: 1, topic: 'Salud' },
    { ...debt, id: 2, topic: 'Ajeno', thirdPartyId: 2 },
    { ...debt, id: 3, topic: 'Cerrado', status: 'SETTLED' },
    { ...debt, id: 4, description: 'Farmatodo (por cobrar)', splitGroupId: 55 },
    { ...debt, id: 5, description: 'Otra persona', thirdPartyId: 2 },
  ];
  const html = renderToStaticMarkup(<DebtGroupField debts={debts} personId="1" value={{ creating: true, memberIds: [4] }} onChange={() => {}} />);
  expect(html).toContain('>Salud</option>');
  expect(html).toContain('Farmatodo');
  expect(html).toContain('checked=""');
  expect(html).toContain('>X</span>');
  expect(html).not.toMatch(/por cobrar|Ajeno|Cerrado|Otra persona/);
  expect(html.match(/type="checkbox"/g)).toHaveLength(1);
});


it('offers the entire original expense before any receivable is selected', () => {
  const html = renderToStaticMarkup(<TransactionApplicationSheet isOpen
    transaction={{ id: 'expense', type: 'OUT', accountId: 1, currency: 'USD', amount: 37.5 }} />);
  expect(html).toContain('id="application-receivable-person"');
  expect(html).toMatch(/id="application-expense-share"[^>]*value="37\.5"/);
  expect(html).toContain('Individual (sin grupo)');
  expect(html).toContain('+ Crear grupo nuevo…');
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

it('allows creating a receivable in editMode instead of trapping the user in empty payables', () => {
  const html = renderToStaticMarkup(<TransactionApplicationSheet isOpen editMode
    transaction={{ id: 530, type: 'OUT', accountId: 1, currency: 'VES', amount: 10000, cashflowKind: 'DEBT_PAYMENT', description: 'Farmacia' }} />);
  expect(html).toContain('id="application-receivable-person"');
  expect(html).toContain('id="application-receivable-description"');
  expect(html).not.toContain('Esta persona no tiene deudas por pagar abiertas');
});

it('allows registering an unlinked IN transaction as a PAGAR saldo a favor when no COBRAR debt exists', () => {
  const html = renderToStaticMarkup(<TransactionApplicationSheet isOpen
    transaction={{ id: 601, type: 'IN', accountId: 1, currency: 'VES', amount: 30000, description: 'Pago móvil Mami' }} />);
  expect(html).toContain('id="application-payable-person"');
  expect(html).toContain('id="application-income-share"');
  expect(html).toContain('Individual (sin grupo)');
  expect(html).not.toContain('Sumar a deuda existente');
  expect(html).toContain('id="application-payable-description"');
});
