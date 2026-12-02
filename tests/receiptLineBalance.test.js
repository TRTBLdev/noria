import { expect, it } from 'vitest';
import * as money from '../src/utils/moneyAllocation.js';

it('closes a gross receipt using only the missing cents', () => {
  expect(money.getReceiptLineBalance).toBeTypeOf('function');
  const result = money.getReceiptLineBalance({ invoiceTotal: 10, parts: [{ amount: 3.33 }, { amount: 3.33 }] });
  expect(result).toMatchObject({ assigned: 6.66, total: 10, remaining: 3.34, overage: 0, balanced: false });
  expect(result.closingLines).toEqual([{ amount: '3.34', taxTreatment: null }]);
});

it('keeps tax on the missing taxable base and closes both fiscal buckets', () => {
  const input = { hasTaxBreakdown: true, invoiceTotal: 126, taxableBase: 100, exemptBase: 10, taxAmount: 16 };
  const parts = [{ amount: 60, taxTreatment: 'TAXABLE' }, { amount: 5, taxTreatment: 'EXEMPT' }];
  const result = money.getReceiptLineBalance({ ...input, parts });
  expect(result).toMatchObject({ assigned: 74.6, total: 126, remaining: 51.4, taxShares: [9.6, 0] });
  expect(result.closingLines).toEqual([{ amount: '40', taxTreatment: 'TAXABLE' }, { amount: '5', taxTreatment: 'EXEMPT' }]);
  expect(money.getReceiptLineBalance({ ...input, parts: [...parts, ...result.closingLines] }))
    .toMatchObject({ assigned: 126, remaining: 0, balanced: true, taxShares: [9.6, 0, 6.4, 0], closingLines: [] });
});

it('reports an excess even when the other fiscal bucket is short by the same amount', () => {
  const result = money.getReceiptLineBalance({
    hasTaxBreakdown: true, invoiceTotal: 24, taxableBase: 10, exemptBase: 14, taxAmount: 0,
    parts: [{ amount: 12, taxTreatment: 'TAXABLE' }, { amount: 12, taxTreatment: 'EXEMPT' }],
  });
  expect(result).toMatchObject({ assigned: 24, remaining: 2, overage: 2, balanced: false, closingLines: [] });
});
