import { expect, it } from 'vitest';
import * as draft from '../src/utils/receiptDraft.js';

it('preserves the quick expense payment method and ignores location state on edits', () => {
  expect(draft.receiptDraftLocation).toBeTypeOf('function');
  const input = { date: '2026-11-29', amount: '11.60', description: 'Market', paymentMethod: 'inst-4', paymentCurrency: 'USD' };
  const location = draft.receiptDraftLocation(input);
  expect(location).toEqual({ pathname: '/transactions/receipt', state: { receiptDraft: input } });
  expect(draft.readReceiptDraft(location.state, false)).toMatchObject({
    ...input, invoiceCurrency: 'USD', invoiceTotal: '11.60',
  });
  expect(draft.readReceiptDraft(location.state, true)).toEqual({});
  expect(draft.readReceiptDraft(draft.receiptDraftLocation({ ...input, paymentMethod: 'acc-3' }).state, false).paymentMethod).toBe('acc-3');
  expect(draft.readReceiptDraft(draft.receiptDraftLocation().state, false)).toEqual({});
});

it('preserves payer, currency and manual equivalent', () => {
  const payer = { name: 'Ana', id: '7', currency: 'VES', equivalent: '20' };
  const { state } = draft.receiptDraftLocation({ thirdPartyPaid: true, payer, amount: '1200', paymentCurrency: 'VES' });
  expect(draft.readReceiptDraft(state, false)).toMatchObject({ thirdPartyPaid: true, payer, invoiceTotal: '1200', invoiceCurrency: 'VES' });
});

it('shows only applicable owner options and hides goals for external payment', () => {
  expect(draft.getReceiptLineOptions({ thirdPartyPaid: true, includesOtherItems: false, ownerMode: 'SELF' }))
    .toEqual({ owners: [], canAssignGoal: false });
  expect(draft.getReceiptLineOptions({ thirdPartyPaid: true, includesOtherItems: true, ownerMode: 'SELF' }))
    .toEqual({ owners: ['SELF', 'PAYER'], canAssignGoal: false });
  expect(draft.getReceiptLineOptions({ thirdPartyPaid: false, includesOtherItems: true, ownerMode: 'PERSON' }))
    .toEqual({ owners: ['SELF', 'PERSON'], canAssignGoal: false });
  expect(draft.getReceiptLineOptions({ thirdPartyPaid: false, includesOtherItems: false, ownerMode: 'SELF' }).canAssignGoal).toBe(true);
});
