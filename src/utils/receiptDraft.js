export function receiptDraftLocation(draft) {
  return {
    pathname: '/transactions/receipt',
    state: draft ? { receiptDraft: draft } : null,
  };
}

export function openReceiptDraft(navigate, draft) {
  const { pathname, state } = receiptDraftLocation(draft);
  navigate(pathname, { state });
}

export function readReceiptDraft(state, isEditing) {
  const draft = state?.receiptDraft;
  if (isEditing || !draft) return {};
  return {
    ...draft,
    invoiceCurrency: draft.paymentCurrency,
    invoiceTotal: draft.amount,
  };
}

export function getReceiptLineOptions({ thirdPartyPaid, includesOtherItems, ownerMode }) {
  return {
    owners: includesOtherItems ? ['SELF', thirdPartyPaid ? 'PAYER' : 'PERSON'] : [],
    canAssignGoal: !thirdPartyPaid && ownerMode === 'SELF',
  };
}
