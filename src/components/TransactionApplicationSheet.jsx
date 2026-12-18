import React, { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db/db.js';
import {
  APPLICATION_KINDS,
  APPLICATION_TARGETS,
  applyExistingTransaction,
  applyExpenseReceivable,
  applyIncomePayable,
  isBudgetIncomeTransaction,
  isOpenReceivable,
  isPersonalExpenseTransaction,
  OUTGOING_REMAINDER_ACTIONS,
  resolveApplicationEquivalent,
  applyTransactionToMultipleDebts,
} from '../db/transactionApplications.js';
import { buildMultiDebtDestination, getIncomeDebtRemainder, INCOME_REMAINDER_ACTIONS } from '../utils/debtAllocation.js';
import { debtName } from '../utils/debtGrouping.js';
import DebtGroupField from './DebtGroupField.jsx';
import { ThirdPartyPicker } from './ThirdPartyPaymentFields.jsx';
import { getCurrencyDecimals, roundMoney } from '../utils/moneyAllocation.js';
import CurrencyAmount from './CurrencyAmount.jsx';
import MultiDebtAllocationPanel, { createEmptyMultiDebtState, IncomeRemainderChoice } from './MultiDebtAllocationPanel.jsx';
import {
  FormActions,
  FormField,
  FormSheet,
  NumberInput,
  SegmentedChoice,
  SelectInput,
  TextInput,
} from './FormSystem.jsx';

export default function TransactionApplicationSheet({
  isOpen,
  onClose,
  onSaved,
  transaction: fixedTransaction = null,
  presetTargetType = null,
  presetTargetId = null,
  groupTarget = null,
  editMode = false,
}) {
  const transactions = useLiveQuery(() => db.transactions.toArray()) || [];
  const applications = useLiveQuery(() => db.transaction_applications.toArray()) || [];
  const debts = useLiveQuery(() => db.debts.toArray()) || [];
  const goals = useLiveQuery(() => db.spending_goals.toArray()) || [];
  const currencies = useLiveQuery(() => db.currencies.toArray()) || [];
  const anchors = useLiveQuery(() => db.anchors.toArray()) || [];
  const thirdParties = useLiveQuery(() => db.third_parties.toArray()) || [];
  const tags = useLiveQuery(() => db.tags.toArray()) || [];
  const baseCurrencyConfig = useLiveQuery(() => db.app_config.get('baseCurrency'));
  const baseCurrency = baseCurrencyConfig?.value || '';

  const [transactionId, setTransactionId] = useState('');
  const [targetType, setTargetType] = useState('DEBT');
  const [targetId, setTargetId] = useState('');
  const [outgoingAction, setOutgoingAction] = useState('RECEIVABLE');
  const [receivablePerson, setReceivablePerson] = useState({ name: '', id: '' });
  const [receivableDescription, setReceivableDescription] = useState('');
  const [receivableGroup, setReceivableGroup] = useState({});
  const [expenseShare, setExpenseShare] = useState(null);
  const [incomingAction, setIncomingAction] = useState('PAYMENT');
  const [payablePerson, setPayablePerson] = useState({ name: '', id: '' });
  const [payableDescription, setPayableDescription] = useState('');
  const [payableGroup, setPayableGroup] = useState({});
  const [incomeShare, setIncomeShare] = useState(null);
  const [selectedThirdPartyId, setSelectedThirdPartyId] = useState('');
  const [payableLinkMode, setPayableLinkMode] = useState('SINGLE'); // 'SINGLE' | 'MULTI'
  const [multiDebtState, setMultiDebtState] = useState(createEmptyMultiDebtState);
  const [incomeRemainderAction, setIncomeRemainderAction] = useState('');
  const [outgoingRemainderAction, setOutgoingRemainderAction] = useState('');
  const [manualTargetAmount, setManualTargetAmount] = useState('');
  const [manualExchangeRate, setManualExchangeRate] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const selectedTransaction = fixedTransaction || transactions.find(transaction => String(transaction.id) === transactionId);
  const selectedDebt = groupTarget || debts.find(debt => debt.id === Number(presetTargetType === 'DEBT' ? presetTargetId : targetId));
  const selectedGoal = goals.find(goal => goal.id === Number(presetTargetType === 'SPENDING_GOAL' ? presetTargetId : targetId));
  const selectedTarget = targetType === 'DEBT' ? selectedDebt : selectedGoal;

  // Virtual credit when editing an already-linked transaction so its paid amounts reappear as available
  const virtualCreditByDebtId = useMemo(() => {
    if (!editMode || !selectedTransaction) return {};
    const map = {};
    for (const app of applications) {
      if (app.transactionId === selectedTransaction.id && app.targetType === 'DEBT' && app.kind === 'DEBT_PAYMENT') {
        map[app.targetId] = (map[app.targetId] || 0) + (Number(app.targetAmount) || 0);
      }
    }
    return map;
  }, [editMode, selectedTransaction, applications]);

  const paidByDebtId = useMemo(() => {
    const map = {};
    for (const app of applications) {
      if (app.targetType === 'DEBT' && app.kind === APPLICATION_KINDS.DEBT_PAYMENT) {
        map[app.targetId] = (map[app.targetId] || 0) + (Number(app.targetAmount) || 0);
      }
    }
    return map;
  }, [applications]);

  const openPayablesAll = useMemo(() => {
    return debts
      .filter(debt => {
        if (debt.type !== 'PAGAR' || ['WRITTEN_OFF', 'CANCELLED'].includes(debt.status)) return false;
        const credit = virtualCreditByDebtId[debt.id] || 0;
        if (debt.status === 'SETTLED' && credit <= 0) return false;
        const total = Number(debt.totalAmount || debt.amount || 0);
        const livePaid = paidByDebtId[debt.id] || 0;
        const remaining = Math.max(0, roundMoney(total - Math.max(0, livePaid - credit), 8));
        return remaining > 0;
      })
      .map(debt => {
        const credit = virtualCreditByDebtId[debt.id] || 0;
        const total = Number(debt.totalAmount || debt.amount || 0);
        const adjustedPaid = Math.max(0, (paidByDebtId[debt.id] || 0) - credit);
        const remaining = Math.max(0, roundMoney(total - adjustedPaid, 8));
        return {
          ...debt,
          paidAmount: adjustedPaid,
          remaining,
          status: remaining > 0 ? 'ACTIVE' : debt.status,
        };
      });
  }, [debts, virtualCreditByDebtId, paidByDebtId]);

  const thirdPartiesWithOpenPayables = useMemo(() => {
    const ids = new Set(openPayablesAll.map(d => Number(d.thirdPartyId)).filter(Boolean));
    return thirdParties.filter(tp => ids.has(Number(tp.id)));
  }, [openPayablesAll, thirdParties]);

  const openReceivablesAll = useMemo(
    () => debts.filter(debt => isOpenReceivable({ ...debt, paidAmount: paidByDebtId[debt.id] || 0 })),
    [debts, paidByDebtId]
  );

  const isOutgoingDebtMode = targetType === 'DEBT' && selectedTransaction?.type === 'OUT';
  const isEligibleOutExpense = Boolean(
    selectedTransaction?.type === 'OUT'
    && selectedTransaction.accountId != null
    && selectedTransaction.paymentOrigin !== 'THIRD_PARTY'
    && !selectedTransaction.isPayerShare
    && !selectedTransaction.isThirdPartyExpenseReimbursement
    && !selectedTransaction.isOperationFee
    && !selectedTransaction.isTransferFee
    && (editMode
      ? selectedTransaction.cashflowKind !== 'LOAN_DISBURSEMENT'
      : isPersonalExpenseTransaction(selectedTransaction))
  );
  const canCreateReceivable = isEligibleOutExpense && !presetTargetId;
  const isExpenseOriginMode = isOutgoingDebtMode && canCreateReceivable && (
    outgoingAction === 'RECEIVABLE'
    || openPayablesAll.length === 0
  );
  const isOutgoingMultiMode = isOutgoingDebtMode && !isExpenseOriginMode && payableLinkMode === 'MULTI';

  const isIncomingDebtMode = targetType === 'DEBT' && selectedTransaction?.type === 'IN';
  const canCreatePayable = Boolean(
    !presetTargetId && !editMode
    && isBudgetIncomeTransaction(selectedTransaction)
    && selectedTransaction.accountId != null
    && !selectedTransaction.isOperationFee
    && !selectedTransaction.isTransferFee
    && !selectedTransaction.receiptId
    && !selectedTransaction.splitGroupId
  );
  const isIncomeOriginMode = isIncomingDebtMode && canCreatePayable && (
    incomingAction === 'PAYABLE' || openReceivablesAll.length === 0
  );

  const shareDecimals = getCurrencyDecimals(selectedTransaction?.currency, currencies);
  const fullExpense = roundMoney(selectedTransaction?.amount ?? 0, shareDecimals);
  const shareInput = expenseShare ?? (fullExpense > 0 ? String(fullExpense) : '');
  const incomeShareInput = incomeShare ?? (fullExpense > 0 ? String(fullExpense) : '');
  const shareStep = 1 / 10 ** shareDecimals;

  const resetReceivableDestination = () => setReceivableGroup({});
  const resetPayableDestination = () => setPayableGroup({});

  useEffect(() => {
    if (!isOpen) return;
    setTransactionId(fixedTransaction?.id != null ? String(fixedTransaction.id) : '');
    setTargetType(presetTargetType || 'DEBT');
    setTargetId(presetTargetId != null ? String(presetTargetId) : '');
    setManualTargetAmount('');
    setManualExchangeRate('');
    setOutgoingRemainderAction('');
    setOutgoingAction('RECEIVABLE');
    setPayableLinkMode('SINGLE');
    setReceivablePerson({ name: '', id: '' });
    setReceivableDescription(fixedTransaction?.description || '');
    setExpenseShare(null);
    resetReceivableDestination();
    setIncomingAction(openReceivablesAll.length > 0 ? 'PAYMENT' : 'PAYABLE');
    setPayablePerson({ name: '', id: '' });
    setPayableDescription(fixedTransaction?.description || '');
    setIncomeShare(null);
    resetPayableDestination();
    setError('');

    if (fixedTransaction && (presetTargetType || 'DEBT') === 'DEBT' && fixedTransaction.type === 'OUT') {
      const txApps = applications.filter(app => app.transactionId === fixedTransaction.id);
      const paymentApps = txApps.filter(app => app.kind === APPLICATION_KINDS.DEBT_PAYMENT);
      const originApp = txApps.find(app => app.kind === APPLICATION_KINDS.DEBT_ORIGIN);
      const firstDebt = paymentApps[0] ? debts.find(d => d.id === paymentApps[0].targetId) : (presetTargetId ? debts.find(d => d.id === Number(presetTargetId)) : null);
      const resolvedTp = fixedTransaction.beneficiaryThirdPartyId
        || firstDebt?.thirdPartyId
        || fixedTransaction.thirdPartyId
        || '';
      const hasOpenPayable = resolvedTp && thirdPartiesWithOpenPayables.some(tp => Number(tp.id) === Number(resolvedTp));
      setSelectedThirdPartyId((presetTargetId || hasOpenPayable) ? String(resolvedTp) : '');

      if (editMode && paymentApps.length > 0) {
        setOutgoingAction('PAYABLE');
        setPayableLinkMode(paymentApps.length > 1 || originApp ? 'MULTI' : 'SINGLE');
        if (paymentApps.length === 1 && !originApp) {
          setTargetId(String(paymentApps[0].targetId));
          const debt = debts.find(d => d.id === paymentApps[0].targetId);
          if (debt && debt.currency !== fixedTransaction.currency) {
            setManualTargetAmount(String(paymentApps[0].targetAmount));
          }
        }
        const manualRows = {};
        const selectedDebtIds = [];
        for (const app of paymentApps) {
          selectedDebtIds.push(app.targetId);
          manualRows[app.targetId] = {
            sourceAmount: String(app.sourceAmount),
            targetAmount: String(app.targetAmount),
            appliedRate: app.appliedRate ? String(app.appliedRate) : '',
            isManual: true,
          };
        }
        setMultiDebtState(createEmptyMultiDebtState({
          selectedDebtIds,
          manualRows,
          remainderAction: originApp ? 'CREATE_RECEIVABLE' : '',
        }));
      } else if (presetTargetId) {
        setMultiDebtState(createEmptyMultiDebtState({ selectedDebtIds: [Number(presetTargetId)] }));
      } else {
        setMultiDebtState(createEmptyMultiDebtState());
      }
    } else {
      const presetDebt = presetTargetId ? debts.find(d => d.id === Number(presetTargetId)) : null;
      setSelectedThirdPartyId(presetDebt?.thirdPartyId ? String(presetDebt.thirdPartyId) : '');
      setMultiDebtState(presetTargetId ? createEmptyMultiDebtState({ selectedDebtIds: [Number(presetTargetId)] }) : createEmptyMultiDebtState());
    }
  }, [isOpen, fixedTransaction?.id, presetTargetType, presetTargetId, editMode]);

  const appliedTransactionIds = useMemo(
    () => new Set(applications.map(application => String(application.transactionId))),
    [applications]
  );

  const pendingAnchor = useMemo(() => {
    if (!selectedDebt?.isRecurring) return null;
    return anchors
      .filter(a => a.debtId === selectedDebt.id && a.status === 'PENDING')
      .sort((a, b) => (a.installmentNumber ?? 0) - (b.installmentNumber ?? 0))[0] ?? null;
  }, [anchors, selectedDebt]);

  const debtRemaining = useMemo(() => {
    if (!selectedDebt) return null;
    if (groupTarget) return groupTarget.totalAmount;
    const paid = applications
      .filter(a => a.targetType === 'DEBT' && a.targetId === selectedDebt.id && a.kind === 'DEBT_PAYMENT')
      .reduce((sum, a) => sum + (Number(a.targetAmount) || 0), 0);
    return Math.max(0, Number(selectedDebt.totalAmount || selectedDebt.amount || 0) - paid);
  }, [applications, selectedDebt, groupTarget]);

  const compatibleTransactions = transactions.filter(transaction => {
    if (transaction.isOperationFee || transaction.isTransferFee || transaction.paymentOrigin === 'THIRD_PARTY') return false;
    if (appliedTransactionIds.has(String(transaction.id))) return false;
    if (transaction.type?.startsWith('TRANSFER_') || ['BALANCE_ADJUSTMENT', 'OPENING_BALANCE'].includes(transaction.type)) return false;
    if (targetType === 'SPENDING_GOAL') return transaction.type === 'OUT';
    if (!selectedDebt) return transaction.type === 'OUT' || transaction.type === 'IN';
    if (selectedDebt.type === 'PAGAR') return transaction.type === 'OUT';
    if (selectedDebt.type === 'COBRAR') return transaction.type === 'IN';
    return false;
  });

  const effectiveThirdPartyDebts = useMemo(() => {
    const tpId = Number(selectedThirdPartyId);
    if (!tpId) return [];
    return openPayablesAll.filter(debt => Number(debt.thirdPartyId) === tpId);
  }, [openPayablesAll, selectedThirdPartyId]);

  const sourceDefinition = currencies.find(currency => currency.code === selectedTransaction?.currency);
  const targetDefinition = currencies.find(currency => currency.code === selectedTarget?.currency);
  const sourceHasBaseEquivalent = (selectedTransaction?.baseCurrency === baseCurrency && Number.isFinite(Number(selectedTransaction?.baseAmount)))
    || selectedTransaction?.currency === baseCurrency
    || sourceDefinition?.baseRelation === 'PARITY';
  const targetUsesBaseEquivalent = selectedTarget?.currency === baseCurrency
    || targetDefinition?.baseRelation === 'PARITY';
  const isIncomingDebt = !isIncomeOriginMode && targetType === 'DEBT' && selectedTransaction?.type === 'IN' && selectedDebt?.type === 'COBRAR';
  const isOutgoingSinglePayable = isOutgoingDebtMode && !isExpenseOriginMode && !isOutgoingMultiMode && selectedDebt?.type === 'PAGAR';
  const needsManual = !isExpenseOriginMode && !isOutgoingMultiMode && !isIncomeOriginMode && selectedTransaction && selectedTarget
    && selectedTransaction.currency !== selectedTarget.currency
    && !(selectedTransaction.invoiceCurrency === selectedTarget.currency && Number(selectedTransaction.invoiceSettlementAmount) > 0)
    && (targetType === 'DEBT' || !(sourceHasBaseEquivalent && targetUsesBaseEquivalent));

  const syncRateAndEquivalent = (sourceAmount, targetCurrency, field, rawValue, setRate, setEquiv) => {
    const src = Number(sourceAmount);
    const val = Number(rawValue);
    const tgtDecimals = getCurrencyDecimals(targetCurrency, currencies);
    if (field === 'rate') {
      setRate(rawValue);
      if (Number.isFinite(src) && src > 0 && Number.isFinite(val) && val > 0) {
        setEquiv(roundMoney(src / val, tgtDecimals).toFixed(tgtDecimals));
      } else {
        setEquiv('');
      }
    } else {
      setEquiv(rawValue);
      if (Number.isFinite(src) && src > 0 && Number.isFinite(val) && val > 0) {
        setRate((src / val).toFixed(6));
      } else {
        setRate('');
      }
    }
  };

  useEffect(() => {
    if (!isOpen || !needsManual || manualTargetAmount || isIncomingDebt) return;
    if (targetType === 'DEBT' && selectedDebt) {
      const suggestedAmount = pendingAnchor ? pendingAnchor.amount : (debtRemaining > 0 ? debtRemaining : null);
      if (suggestedAmount != null && suggestedAmount > 0) {
        const formatted = suggestedAmount.toFixed(2);
        setManualTargetAmount(formatted);
        const src = Number(selectedTransaction?.amount);
        if (Number.isFinite(src) && src > 0) {
          setManualExchangeRate((src / suggestedAmount).toFixed(6));
        }
      }
    }
  }, [isOpen, needsManual, targetType, selectedDebt, pendingAnchor, debtRemaining, manualTargetAmount, isIncomingDebt, selectedTransaction?.amount]);

  useEffect(() => {
    setIncomeRemainderAction('');
    setOutgoingRemainderAction('');
  }, [isOpen, selectedTransaction?.id, targetType, selectedDebt?.id, manualTargetAmount]);

  let incomeSplit = null;
  if (isIncomingDebt && (!needsManual || Number(manualTargetAmount) > 0)) {
    try {
      const equivalent = resolveApplicationEquivalent({
        transaction: selectedTransaction, targetCurrency: selectedDebt.currency,
        manualTargetAmount, baseCurrency, currencies,
      });
      incomeSplit = getIncomeDebtRemainder(equivalent, debtRemaining, currencies);
    } catch {
      // The submit path reports an unavailable equivalent.
    }
  }
  const incomePerson = incomeSplit ? thirdParties.find(person => Number(person.id) === Number(selectedDebt.thirdPartyId)) : null;
  const canSubmitIncomeSplit = !incomeSplit || (
    incomeSplit.sourceAmount > 0 && incomeSplit.remainderSource > 0
    && (incomeRemainderAction === INCOME_REMAINDER_ACTIONS.FREE_INCOME
      || (incomeRemainderAction === INCOME_REMAINDER_ACTIONS.CREATE_PAYABLE && incomePerson))
  );

  let outgoingSplit = null;
  if (isOutgoingSinglePayable && !editMode && (!needsManual || Number(manualTargetAmount) > 0)) {
    try {
      const equivalent = resolveApplicationEquivalent({
        transaction: selectedTransaction, targetCurrency: selectedDebt.currency,
        manualTargetAmount, baseCurrency, currencies,
      });
      outgoingSplit = getIncomeDebtRemainder(equivalent, debtRemaining, currencies);
    } catch {
      // The submit path reports an unavailable equivalent.
    }
  }
  const outgoingPerson = outgoingSplit ? thirdParties.find(person => Number(person.id) === Number(selectedDebt.thirdPartyId)) : null;
  const canSubmitOutgoingSplit = !outgoingSplit || (
    outgoingSplit.sourceAmount > 0 && outgoingSplit.remainderSource > 0
    && (outgoingRemainderAction === OUTGOING_REMAINDER_ACTIONS.PERSONAL_EXPENSE
      || (outgoingRemainderAction === OUTGOING_REMAINDER_ACTIONS.CREATE_RECEIVABLE && outgoingPerson))
  );
  const canSubmit = canSubmitIncomeSplit && canSubmitOutgoingSplit;

  if (!isOpen) return null;

  const principalAvailable = selectedTransaction
    ? (Number(selectedTransaction.paymentPrincipalAmount) > 0 ? Number(selectedTransaction.paymentPrincipalAmount) : Number(selectedTransaction.amount))
    : 0;

  const handleSubmit = async event => {
    event.preventDefault();
    setError('');
    if (saving || !canSubmit) return;
    if (!selectedTransaction) { setError('Selecciona una transacción.'); return; }
    setSaving(true);
    try {
      if (isExpenseOriginMode) {
        await applyExpenseReceivable(db, {
          transactionId: selectedTransaction.id,
          thirdPartyId: receivablePerson.id,
          sourceAmount: shareInput,
          createNew: true,
          description: receivableDescription,
          ...receivableGroup,
          replaceExisting: editMode,
        });
      } else if (isIncomeOriginMode) {
        await applyIncomePayable(db, {
          transactionId: selectedTransaction.id,
          thirdPartyId: payablePerson.id,
          sourceAmount: incomeShareInput,
          createNew: true,
          description: payableDescription,
          ...payableGroup,
        });
      } else if (isOutgoingMultiMode) {
        if (!selectedThirdPartyId) throw new Error('Selecciona la persona titular de las deudas.');
        const destination = buildMultiDebtDestination({
          panelState: multiDebtState,
          availableAmount: principalAvailable,
          sourceCurrency: selectedTransaction.currency,
          openDebts: effectiveThirdPartyDebts,
          currencies,
        });
        await applyTransactionToMultipleDebts(db, {
          transactionId: selectedTransaction.id,
          thirdPartyId: Number(selectedThirdPartyId),
          allocations: destination.allocations,
          remainderAction: destination.remainder?.type || '',
          remainderTagId: destination.remainder?.tagId || null,
          remainderDescription: destination.remainder?.description || '',
          baseCurrency,
          currencies,
        });
      } else if (isOutgoingDebtMode && editMode) {
        const chosenDebtId = Number(presetTargetId || targetId);
        const chosenDebt = openPayablesAll.find(d => d.id === chosenDebtId);
        if (!chosenDebt) throw new Error('Selecciona una deuda por pagar.');
        const equivalent = resolveApplicationEquivalent({
          transaction: selectedTransaction,
          targetCurrency: chosenDebt.currency,
          manualTargetAmount: manualTargetAmount ? Number(manualTargetAmount) : null,
          baseCurrency,
          currencies,
        });
        await applyTransactionToMultipleDebts(db, {
          transactionId: selectedTransaction.id,
          thirdPartyId: chosenDebt.thirdPartyId,
          allocations: [{
            debtId: chosenDebt.id,
            sourceAmount: equivalent.sourceAmount,
            targetAmount: equivalent.targetAmount,
            rateSource: equivalent.rateSource,
          }],
          baseCurrency,
          currencies,
        });
      } else {
        const resolvedTargetId = Number(presetTargetId || targetId);
        if (!resolvedTargetId) { setError('Selecciona un destino.'); setSaving(false); return; }
        await applyExistingTransaction(db, {
          groupTarget,
          transactionId: selectedTransaction.id,
          targetType,
          targetId: resolvedTargetId,
          kind: targetType === APPLICATION_TARGETS.DEBT
            ? APPLICATION_KINDS.DEBT_PAYMENT
            : APPLICATION_KINDS.GOAL_PROGRESS,
          manualTargetAmount: manualTargetAmount ? Number(manualTargetAmount) : null,
          remainderAction: outgoingSplit
            ? outgoingRemainderAction
            : (incomeSplit ? incomeRemainderAction : undefined),
          baseCurrency,
          currencies,
        });
      }
      onSaved?.();
      onClose();
    } catch (applyError) {
      setError(applyError.message || 'No se pudo vincular la transacción.');
    } finally {
      setSaving(false);
    }
  };

  const transactionLabel = transaction => `${new Date(transaction.date).toLocaleDateString('es-VE')} · ${transaction.description || 'Sin descripción'} · ${transaction.amount.toFixed?.(2) || transaction.amount} ${transaction.currency}`;

  const debtLabel = debt => {
    const person = thirdParties.find(item => Number(item.id) === Number(debt.thirdPartyId))?.name;
    const livePaid = debt.remaining != null
      ? Number(debt.totalAmount || debt.amount || 0) - Number(debt.remaining)
      : (paidByDebtId[debt.id] || 0);
    const remaining = Math.max(0, Number(debt.totalAmount || debt.amount || 0) - livePaid);
    return `${person ? `${person} · ` : ''}${debtName(debt)} · ${remaining.toFixed(2)} ${debt.currency}`;
  };

  return (
    <FormSheet title={editMode ? 'Editar reparto en deudas' : 'Vincular transacción'} onClose={onClose}>
      <form onSubmit={handleSubmit} className="space-y-4">
        {fixedTransaction ? (
          <div className="border border-[#1A1A1A]/30 p-3">
            <p className="text-[13px] font-[600]">{fixedTransaction.description || 'Sin descripción'}</p>
            <CurrencyAmount amount={principalAvailable} currencyCode={fixedTransaction.currency} className="font-mono text-[12px]" />
          </div>
        ) : (
          <FormField label={groupTarget ? `Vincular · ${groupTarget.description} · ${groupTarget.totalAmount} ${groupTarget.currency}` : 'Transacción'} htmlFor="application-transaction">
            <SelectInput
              id="application-transaction"
              value={transactionId}
              onChange={event => {
                setTransactionId(event.target.value);
                setManualTargetAmount('');
                setExpenseShare(null);
                resetReceivableDestination();
                if (presetTargetId) {
                  setMultiDebtState(createEmptyMultiDebtState({ selectedDebtIds: [Number(presetTargetId)] }));
                }
              }}
              required
            >
              <option value="" disabled>Selecciona...</option>
              {compatibleTransactions.map(transaction => <option key={transaction.id} value={transaction.id}>{transactionLabel(transaction)}</option>)}
            </SelectInput>
          </FormField>
        )}

        {!presetTargetType && !editMode && (
          <FormField label="Tipo de destino" htmlFor="application-target-type">
            <SelectInput id="application-target-type" value={targetType} onChange={event => { setTargetType(event.target.value); setTargetId(''); }}>
              <option value="DEBT">Deuda</option>
              <option value="SPENDING_GOAL">Objetivo de gasto</option>
            </SelectInput>
          </FormField>
        )}

        {isOutgoingDebtMode && canCreateReceivable && openPayablesAll.length > 0 && (
          <FormField label="Aplicar gasto" htmlFor="application-outgoing-action">
            <SelectInput id="application-outgoing-action" value={outgoingAction} onChange={event => setOutgoingAction(event.target.value)}>
              <option value="RECEIVABLE">Cobrar este gasto (↗ Cobrar)</option>
              <option value="PAYABLE">Descontar de deuda por pagar (↙ Pagar)</option>
            </SelectInput>
          </FormField>
        )}

        {isIncomingDebtMode && canCreatePayable && openReceivablesAll.length > 0 && (
          <FormField label="Aplicar ingreso" htmlFor="application-incoming-action">
            <SelectInput id="application-incoming-action" value={incomingAction} onChange={event => setIncomingAction(event.target.value)}>
              <option value="PAYMENT">Aplicar a una deuda por cobrar</option>
              <option value="PAYABLE">Registrar como saldo a favor (Por pagar)</option>
            </SelectInput>
          </FormField>
        )}

        {isExpenseOriginMode ? (
          <div className="space-y-3">
            <ThirdPartyPicker id="application-receivable-person" label="Quién debe este gasto"
              inputValue={receivablePerson.name} selectedId={receivablePerson.id} thirdParties={thirdParties}
              required onChange={(name, id) => {
                setReceivablePerson({ name, id });
                if (id !== receivablePerson.id) resetReceivableDestination();
              }} />
            <FormField label={`Importe por cobrar (${selectedTransaction.currency})`} htmlFor="application-expense-share">
              <NumberInput id="application-expense-share" value={shareInput} max={fullExpense}
                min={shareStep} step={shareStep}
                inputMode="decimal" required onChange={event => setExpenseShare(event.target.value)} />
            </FormField>
            {Number(shareInput) > 0 && Number(shareInput) < fullExpense && (
              <p className="text-[11px] text-noria-muted">El restante queda como gasto propio en su categoría original.</p>
            )}
            <FormField label="Nombre de la deuda (opcional)" htmlFor="application-receivable-description">
              <TextInput
                id="application-receivable-description"
                value={receivableDescription}
                onChange={event => setReceivableDescription(event.target.value)}
                placeholder={selectedTransaction.description || 'Ej. Tomografía mami'}
              />
            </FormField>
            <DebtGroupField debts={debts} personId={receivablePerson.id} value={receivableGroup} onChange={setReceivableGroup} />
          </div>
        ) : isIncomeOriginMode ? (
          <div className="space-y-3">
            <ThirdPartyPicker id="application-payable-person" label="Saldo a favor de quién"
              inputValue={payablePerson.name} selectedId={payablePerson.id} thirdParties={thirdParties}
              required onChange={(name, id) => {
                setPayablePerson({ name, id });
                if (id !== payablePerson.id) resetPayableDestination();
              }} />
            <FormField label={`Importe del saldo a favor (${selectedTransaction.currency})`} htmlFor="application-income-share">
              <NumberInput id="application-income-share" value={incomeShareInput} max={fullExpense}
                min={shareStep} step={shareStep}
                inputMode="decimal" required onChange={event => setIncomeShare(event.target.value)} />
            </FormField>
            {Number(incomeShareInput) > 0 && Number(incomeShareInput) < fullExpense && (
              <p className="text-[11px] text-noria-muted">El restante queda como ingreso libre.</p>
            )}
            <FormField label="Concepto del saldo a favor (opcional)" htmlFor="application-payable-description">
              <TextInput
                id="application-payable-description"
                value={payableDescription}
                onChange={event => setPayableDescription(event.target.value)}
                placeholder={payablePerson.name ? `Saldo a favor de ${payablePerson.name}` : 'Ej. Saldo a favor'}
              />
            </FormField>
            <DebtGroupField debts={debts} personId={payablePerson.id} value={payableGroup} onChange={setPayableGroup} />
          </div>
        ) : isOutgoingMultiMode ? (
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-noria-muted">Reparto en múltiples deudas (FIFO)</span>
              <button
                type="button"
                onClick={() => setPayableLinkMode('SINGLE')}
                className="font-mono text-[10px] uppercase font-[700] text-[#647C78] hover:underline focus:outline-none"
              >
                Elegir una deuda puntual
              </button>
            </div>
            <FormField label="Persona con deudas abiertas" htmlFor="application-third-party">
              <SelectInput
                id="application-third-party"
                value={selectedThirdPartyId}
                onChange={event => {
                  setSelectedThirdPartyId(event.target.value);
                  setMultiDebtState(createEmptyMultiDebtState());
                }}
                required
              >
                <option value="" disabled>Selecciona…</option>
                {thirdPartiesWithOpenPayables.map(tp => (
                  <option key={tp.id} value={tp.id}>{tp.name}</option>
                ))}
              </SelectInput>
            </FormField>
            {selectedThirdPartyId && (
              <MultiDebtAllocationPanel
                idPrefix="sheet-multi"
                availableAmount={principalAvailable}
                sourceCurrency={selectedTransaction.currency}
                openDebts={effectiveThirdPartyDebts}
                value={multiDebtState}
                onChange={setMultiDebtState}
                tags={tags}
                currencies={currencies}
              />
            )}
          </div>
        ) : (
          <>
            {!presetTargetId && targetType === 'DEBT' && (
              <div className="space-y-2">
                <FormField label={isOutgoingDebtMode ? 'Deuda por pagar' : 'Deuda'} htmlFor="application-debt">
                  <SelectInput id="application-debt" value={targetId} onChange={event => { setTargetId(event.target.value); setManualTargetAmount(''); }} required>
                    <option value="" disabled>Selecciona...</option>
                    {(isOutgoingDebtMode
                      ? openPayablesAll
                      : openReceivablesAll
                    ).map(debt => <option key={debt.id} value={debt.id}>{debtLabel(debt)}</option>)}
                  </SelectInput>
                </FormField>
                {isOutgoingDebtMode && thirdPartiesWithOpenPayables.length > 0 && openPayablesAll.length > 1 && (
                  <button
                    type="button"
                    onClick={() => {
                      const chosen = openPayablesAll.find(d => String(d.id) === String(targetId));
                      if (chosen?.thirdPartyId) setSelectedThirdPartyId(String(chosen.thirdPartyId));
                      setPayableLinkMode('MULTI');
                    }}
                    className="font-mono text-[10px] uppercase font-[700] text-[#647C78] hover:underline focus:outline-none"
                  >
                    Repartir en varias deudas (FIFO) →
                  </button>
                )}
              </div>
            )}

            {!presetTargetId && targetType === 'SPENDING_GOAL' && (
              <FormField label="Objetivo" htmlFor="application-goal">
                <SelectInput id="application-goal" value={targetId} onChange={event => { setTargetId(event.target.value); setManualTargetAmount(''); }} required>
                  <option value="" disabled>Selecciona...</option>
                  {goals.filter(goal => goal.status !== 'ARCHIVED').map(goal => <option key={goal.id} value={goal.id}>{goal.name} · {goal.currency}</option>)}
                </SelectInput>
              </FormField>
            )}

            {needsManual && (
              <div className="space-y-2">
                <div className="grid grid-cols-2 gap-3">
                  <FormField
                    label={`Tasa (${selectedTransaction?.currency || ''}/${selectedTarget?.currency || ''})`}
                    htmlFor="application-rate"
                  >
                    <NumberInput
                      id="application-rate"
                      value={manualExchangeRate}
                      min="0"
                      step="any"
                      inputMode="decimal"
                      placeholder="Tasa"
                      onChange={event => syncRateAndEquivalent(
                        selectedTransaction?.amount,
                        selectedTarget?.currency,
                        'rate',
                        event.target.value,
                        setManualExchangeRate,
                        setManualTargetAmount
                      )}
                    />
                  </FormField>
                  <FormField
                    label={`${isIncomingDebt ? 'Equivalente ingreso' : 'Equivalente'} (${selectedTarget?.currency || ''})`}
                    htmlFor="application-equivalent"
                  >
                    <NumberInput
                      id="application-equivalent"
                      value={manualTargetAmount}
                      onChange={event => syncRateAndEquivalent(
                        selectedTransaction?.amount,
                        selectedTarget?.currency,
                        'equivalent',
                        event.target.value,
                        setManualExchangeRate,
                        setManualTargetAmount
                      )}
                      step={isIncomingDebt ? 1 / 10 ** getCurrencyDecimals(selectedTarget.currency, currencies) : '0.01'}
                      required
                    />
                  </FormField>
                </div>
                <p className="font-mono text-[10px] text-noria-muted">
                  {isIncomingDebt
                    ? 'Ingresa tasa o equivalente en la moneda de la deuda; el otro campo se calcula automáticamente.'
                    : targetType === 'DEBT' && pendingAnchor
                      ? `Sugerido: ${pendingAnchor.installmentNumber === 0 ? 'Inicial' : `Cuota ${pendingAnchor.installmentNumber}`} (${pendingAnchor.amount.toFixed(2)} ${selectedTarget?.currency || ''})`
                      : (targetType === 'DEBT' && debtRemaining != null
                        ? `Sugerido: saldo restante (${debtRemaining.toFixed(2)} ${selectedTarget?.currency || ''})`
                        : 'Ingresa tasa o equivalente; el otro campo se calcula automáticamente.')}
                </p>
              </div>
            )}
            {incomeSplit && (incomeSplit.sourceAmount > 0 && incomeSplit.remainderSource > 0 ? (
              <IncomeRemainderChoice split={incomeSplit} sourceCurrency={selectedTransaction.currency}
                debtCurrency={selectedDebt.currency} person={incomePerson} value={incomeRemainderAction}
                onChange={action => { setIncomeRemainderAction(action); setError(''); }} />
            ) : (
              <p className="text-[12px] text-[#9F2F2D]">Revisa el equivalente. El reparto es menor que la unidad mínima de la moneda del ingreso.</p>
            ))}
            {outgoingSplit && (outgoingSplit.sourceAmount > 0 && outgoingSplit.remainderSource > 0 ? (
              <div className="space-y-2 border-l-2 border-[#647C78] pl-3">
                <p className="text-[12px]">
                  Se aplican <CurrencyAmount amount={outgoingSplit.targetAmount} currencyCode={selectedDebt.currency} />
                  {selectedTransaction.currency !== selectedDebt.currency && (
                    <> con <CurrencyAmount amount={outgoingSplit.sourceAmount} currencyCode={selectedTransaction.currency} /> del gasto</>
                  )} (salda la deuda).
                </p>
                <p className="text-[12px]">
                  Excedente: <CurrencyAmount amount={outgoingSplit.remainderSource} currencyCode={selectedTransaction.currency} />
                </p>
                <SegmentedChoice
                  label="Destino del excedente"
                  value={outgoingRemainderAction}
                  onChange={action => { setOutgoingRemainderAction(action); setError(''); }}
                  options={[
                    { value: OUTGOING_REMAINDER_ACTIONS.CREATE_RECEIVABLE, label: outgoingPerson ? `Deuda por cobrar (${outgoingPerson.name})` : 'Crear deuda por cobrar', disabled: !outgoingPerson },
                    { value: OUTGOING_REMAINDER_ACTIONS.PERSONAL_EXPENSE, label: 'Dejar como gasto personal' },
                  ]}
                />
              </div>
            ) : (
              <p className="text-[12px] text-[#9F2F2D]">Revisa el equivalente. El reparto es menor que la unidad mínima de la moneda del gasto.</p>
            ))}
            {manualTargetAmount && selectedTransaction && (
              <p className="font-mono text-[10px] text-noria-muted">
                Tasa implícita: {(Number(selectedTransaction.amount) / Number(manualTargetAmount)).toFixed(6)} {selectedTransaction.currency}/{selectedTarget?.currency}
              </p>
            )}
          </>
        )}

        {error && <p className="text-[12px] text-[#9F2F2D]">{error}</p>}
        <FormActions primaryLabel={saving ? 'Guardando...' : (editMode ? 'Guardar reparto' : 'Vincular')}
          isSubmitting={saving} primaryDisabled={!canSubmit} />
      </form>
    </FormSheet>
  );
}
