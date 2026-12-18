import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import CompensationBreakdown, { CompensationRows } from '../src/components/CompensationBreakdown.jsx';

const props = {
  groupId: 'group',
  currentDebtId: 2,
  debts: [
    { id: 1, type: 'COBRAR', description: 'Factura', status: 'SETTLED' },
    { id: 2, type: 'PAGAR', description: 'Anticipo' },
  ],
  applications: [
    { id: 1, compensationGroupId: 'group', targetId: 1, targetAmount: 10.25, targetCurrency: 'VES' },
    { id: 2, compensationGroupId: 'group', targetId: 1, targetAmount: 29.75, targetCurrency: 'VES' },
    { id: 3, compensationGroupId: 'group', targetId: 2, targetAmount: 1, targetCurrency: 'USD', sourceAmount: 40 },
    { id: 4, compensationGroupId: 'other', targetId: 2, targetAmount: 99, targetCurrency: 'USD' },
  ],
};

it('starts collapsed without rendering the rows', () => {
  const html = renderToStaticMarkup(<CompensationBreakdown {...props} />);
  expect(html).toContain('aria-expanded="false"');
  expect(html).toContain('Ver desglose del cruce');
  expect(html).not.toContain('Subtotal');
});

it('includes every application in the group and highlights the current debt', () => {
  const html = renderToStaticMarkup(<CompensationRows {...props} />);
  const [receivable, payable] = html.split('</section>');
  expect(receivable).toContain('Por cobrar (2)');
  expect(receivable.match(/#1 Factura/g)).toHaveLength(2);
  expect(receivable).toContain('40.00 VES');
  expect(receivable).not.toContain('aria-current');
  expect(payable).toContain('Por pagar (1)');
  expect(payable).toContain('aria-current="true"');
  expect(payable).toContain('#2 Anticipo');
  expect(payable.match(/1\.00 USD/g)).toHaveLength(2);
  expect(payable).not.toContain('99.00 USD');
});
