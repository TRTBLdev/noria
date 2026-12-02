import ThirdPartyPaymentFields, { emptyThirdPartyPayment, ThirdPartyPicker } from '../components/ThirdPartyPaymentFields.jsx';
import { getManualBaseAmount, getParityUnitsPerBase } from '../utils/currency.js';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { Plus, Trash2, ChevronDown, ChevronUp } from 'lucide-react';
import { db } from '../db/db.js';
import Header from '../components/Header.jsx';
import BottomNav from '../components/BottomNav.jsx';
import OperationFeeFields, { emptyFeeConfig, selectedFeeConfig } from '../components/OperationFeeFields.jsx';
import { EXPENSE_FEE_TAG_KEY } from '../db/operationFees.js';
import PaymentMethodSelector from '../components/PaymentMethodSelector.jsx';
import CategorySelect from '../components/CategorySelect.jsx';
import CurrencyAmount from '../components/CurrencyAmount.jsx';
import AllocationBalance from '../components/AllocationBalance.jsx';
import { getReceiptLineOptions, readReceiptDraft } from '../utils/receiptDraft.js';
import NoriaSwitch from '../components/NoriaSwitch.jsx';
import MultiDebtAllocationPanel, { createEmptyMultiDebtState } from '../components/MultiDebtAllocationPanel.jsx';
import {
  DateInput,
  FormActions,
  FormField,
  NumberInput,
  SegmentedChoice,
  SelectInput,
  TextInput,
} from '../components/FormSystem.jsx';
import {
  createTransactionGroup,
  loadTransactionGroupForEdit,
  TRANSACTION_GROUP_KINDS,
  updateTransactionGroup,
} from '../db/receipts.js';
import { APPLICATION_KINDS, APPLICATION_TARGETS } from '../db/transactionApplications.js';
import { buildMultiDebtDestination } from '../utils/debtAllocation.js';
import {
  allocateAmount,
  getCurrencyDecimals,
  getReceiptLineBalance,
  getSharedConsumptionShares,
  roundMoney,
} from '../utils/moneyAllocation.js';

const MODE_OPTIONS = [
  { value: TRANSACTION_GROUP_KINDS.RECEIPT, label: 'Factura / ticket' },
  { value: TRANSACTION_GROUP_KINDS.SHARED_EXPENSE, label: 'Cuenta compartida' },
  { value: TRANSACTION_GROUP_KINDS.DEBT_DISTRIBUTION, label: 'Pago de deudas' },
];

const MODE_DESCRIPTIONS = {
  [TRANSACTION_GROUP_KINDS.RECEIPT]: 'Conserva el total, la base y el IVA. Puedes asignar partes a terceros, crear cuentas por cobrar o compensar múltiples deudas (FIFO).',
  [TRANSACTION_GROUP_KINDS.SHARED_EXPENSE]: 'Divide un subtotal entre personas, con propina opcional, creando deuda por cobrar o compensando deudas abiertas.',
  [TRANSACTION_GROUP_KINDS.DEBT_DISTRIBUTION]: 'Distribuye un envío entre múltiples deudas abiertas en FIFO con montos editables y manejo de remanente.',
};

const newReceiptPart = (fields = {}) => ({
  description: '',
  amount: '',
  taxTreatment: 'TAXABLE',
  tagId: '',
  ownerMode: 'SELF',
  ownerName: '',
  ownerThirdPartyId: '',
  destinationType: 'NONE',
  targetId: '',
  manualTargetAmount: '',
  multiDebt: createEmptyMultiDebtState(),
  ...fields,
});

const newParticipant = index => ({
  isUser: index === 0,
  name: index === 0 ? 'Tú' : '',
  thirdPartyId: '',
  amount: '',
  destinationType: 'CREATE_RECEIVABLE',
  multiDebt: createEmptyMultiDebtState(),
});

const getAccountIdFromMethod = (value, instruments) => {
  if (!value) return null;
  if (value.startsWith('inst-')) {
    return instruments.find(item => item.id === Number(value.replace('inst-', '')))?.accountId || null;
  }
  return Number(value.replace('acc-', '')) || null;
};

const getInstrumentIdFromMethod = value => value?.startsWith('inst-')
  ? Number(value.replace('inst-', ''))
  : null;

const formatMoneyForMessage = (value, decimals) => Number(value || 0).toLocaleString('es-VE', {
  minimumFractionDigits: decimals,
  maximumFractionDigits: decimals,
});

const toLocalDateStr = value => {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return new Date().toISOString().slice(0, 10);
  const yr = date.getFullYear();
  const mo = String(date.getMonth() + 1).padStart(2, '0');
  const dy = String(date.getDate()).padStart(2, '0');
  return `${yr}-${mo}-${dy}`;
};

function buildMultiDebtStateFromApps(paymentApps, originApp, remainderExpenseTx, originDebt) {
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
  let remainderAction = '';
  let remainderTagId = '';
  let remainderDescription = '';
  if (remainderExpenseTx) {
    remainderAction = 'PERSONAL_EXPENSE';
    remainderTagId = remainderExpenseTx.tagId ? String(remainderExpenseTx.tagId) : '';
    remainderDescription = remainderExpenseTx.description || '';
  } else if (originApp) {
    remainderAction = 'CREATE_RECEIVABLE';
    remainderDescription = originDebt?.description || '';
  }
  return createEmptyMultiDebtState({
    selectedDebtIds,
    manualRows,
    remainderAction,
    remainderTagId,
    remainderDescription,
  });
}

function SectionTitle({ children, aside }) {
  return (
    <div className="flex items-center justify-between gap-3 border-b border-[#1A1A1A] pb-2">
      <h2 className="text-[17px] font-[600] text-noria-text">{children}</h2>
      {aside}
    </div>
  );
}

export default function ReceiptSplitScreen({ initialMode = TRANSACTION_GROUP_KINDS.RECEIPT }) {
  const navigate = useNavigate();
  const { receiptId: editingReceiptId } = useParams();
  const isEditing = Boolean(editingReceiptId);
  const { state } = useLocation();
  const draft = readReceiptDraft(state, isEditing || initialMode !== TRANSACTION_GROUP_KINDS.RECEIPT);
  const loadedReceiptRef = useRef(null);
  const nextReceiptLineKey = useRef(0);
  const createReceiptLine = fields => newReceiptPart({
    ...fields, taxTreatment: fields.taxTreatment ?? 'TAXABLE', key: nextReceiptLineKey.current++,
  });

  const accounts = useLiveQuery(() => db.accounts.toArray()) || [];
  const institutions = useLiveQuery(() => db.institutions.toArray()) || [];
  const instruments = useLiveQuery(() => db.instruments.toArray()) || [];
  const currencies = useLiveQuery(() => db.currencies.toArray()) || [];
  const tags = useLiveQuery(() => db.tags.toArray()) || [];
  const thirdParties = useLiveQuery(() => db.third_parties.toArray()) || [];
  const debts = useLiveQuery(() => db.debts.toArray()) || [];
  const goals = useLiveQuery(() => db.spending_goals.toArray()) || [];
  const baseCurrencyConfig = useLiveQuery(() => db.app_config.get('baseCurrency'));
  const baseCurrency = baseCurrencyConfig?.value || '';
  const activeAccounts = accounts.filter(account => !account.isArchived);
  const activeCurrencies = currencies.filter(currency => currency.isActive);

  const [mode, setMode] = useState(initialMode);
  const [date, setDate] = useState(() => draft.date || new Date().toISOString().slice(0, 10));
  const [description, setDescription] = useState(draft.description ?? '');
  const [thirdPartyOrigin, setThirdPartyOrigin] = useState(Boolean(draft.thirdPartyPaid));
  const [payer, setPayer] = useState(draft.payer ?? emptyThirdPartyPayment);
  const thirdPartyPaid = thirdPartyOrigin && mode === TRANSACTION_GROUP_KINDS.RECEIPT;
  const [paymentMethod, setPaymentMethod] = useState(draft.paymentMethod ?? '');
  const [feeConfig, setFeeConfig] = useState(draft.feeConfig ?? emptyFeeConfig);
  const [historicalFeePolicy, setHistoricalFeePolicy] = useState(null);
  const [legacyEmbeddedFee, setLegacyEmbeddedFee] = useState(null);
  const rememberedFeeTag = useLiveQuery(() => db.app_config.get(EXPENSE_FEE_TAG_KEY))?.value;
  const operationFee = selectedFeeConfig(feeConfig, rememberedFeeTag, tags);
  const [amountInput, setAmountInput] = useState(draft.amount ?? '');
  const [counterpartyName, setCounterpartyName] = useState('');
  const [counterpartyId, setCounterpartyId] = useState('');

  const [invoiceCurrency, setInvoiceCurrency] = useState(draft.invoiceCurrency || baseCurrency);
  const [includeTax, setIncludeTax] = useState(false);
  const [invoiceTotalInput, setInvoiceTotalInput] = useState(draft.invoiceTotal ?? '');
  const [taxableBase, setTaxableBase] = useState('');
  const [exemptBase, setExemptBase] = useState('');
  const [taxAmount, setTaxAmount] = useState('');
  const [receiptParts, setReceiptParts] = useState([]);
  const [includesOtherItems, setIncludesOtherItems] = useState(false);

  const [splitMethod, setSplitMethod] = useState('EQUAL');
  const [numberPeople, setNumberPeople] = useState(2);
  const [tipPercentage, setTipPercentage] = useState('');
  const [participants, setParticipants] = useState([newParticipant(0), newParticipant(1)]);
  const [sharedTagId, setSharedTagId] = useState('');

  const [debtDistributionState, setDebtDistributionState] = useState(createEmptyMultiDebtState);
  const [virtualDebtCreditsById, setVirtualDebtCreditsById] = useState({});
  const [loadingEdit, setLoadingEdit] = useState(false);

  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!isEditing && !invoiceCurrency && baseCurrency) setInvoiceCurrency(baseCurrency);
  }, [baseCurrency, invoiceCurrency, isEditing]);

  useEffect(() => {
    setParticipants(current => Array.from({ length: numberPeople }, (_, index) => current[index] || newParticipant(index)));
  }, [numberPeople]);

  useEffect(() => {
    if (!editingReceiptId || loadedReceiptRef.current === editingReceiptId) return;
    loadedReceiptRef.current = editingReceiptId;
    setLoadingEdit(true);
    setError('');
    (async () => {
      try {
        const loaded = await loadTransactionGroupForEdit(db, editingReceiptId);
        const { receipt, transactions: txs, appsByTx, virtualDebtCreditsById: credits } = loaded;
        setVirtualDebtCreditsById(credits || {});

        const loadedMode = receipt.groupKind || TRANSACTION_GROUP_KINDS.RECEIPT;
        setMode(loadedMode);
        setDate(toLocalDateStr(receipt.date));
        setDescription(receipt.description || '');
        setPaymentMethod(receipt.instrumentId ? `inst-${receipt.instrumentId}` : `acc-${receipt.accountId}`);

        setHistoricalFeePolicy(receipt.feePolicy ?? null);
        setFeeConfig(receipt.feePolicy ? { ...receipt.feePolicy, manual: receipt.feePolicy.manual || '' } : emptyFeeConfig);
        setLegacyEmbeddedFee(!receipt.feePolicy && Number(receipt.feeAmount) > 0 ? Number(receipt.feeAmount) : null);
        setThirdPartyOrigin(receipt.paymentOrigin === 'THIRD_PARTY');
        const payerId = receipt.thirdPartyId;
        const person = payerId ? await db.third_parties.get(payerId) : null;
        setPayer({ name: person?.name || '', id: payerId ? String(payerId) : '', currency: receipt.paymentCurrency, equivalent: String(receipt.manualBaseAmount ?? '') });
        const cpId = receipt.counterpartyThirdPartyId || receipt.merchantThirdPartyId;
        if (cpId) {
          const cp = await db.third_parties.get(Number(cpId));
          setCounterpartyId(String(cpId));
          setCounterpartyName(cp?.name || '');
        } else {
          setCounterpartyId('');
          setCounterpartyName('');
        }

        // Group sibling remainder expense fragments with their parent MULTI_DEBT fragment
        const logicalUnits = [];
        for (let idx = 0; idx < txs.length; idx += 1) {
          const tx = txs[idx];
          const next = txs[idx + 1];
          const apps = appsByTx.get(tx.id) || [];
          const hasPaymentApps = apps.some(a => a.kind === APPLICATION_KINDS.DEBT_PAYMENT);
          if (hasPaymentApps && next?.isRemainderExpense && next.remainderOriginThirdPartyId === tx.beneficiaryThirdPartyId) {
            logicalUnits.push({ tx, apps, remainderExpenseTx: next });
            idx += 1;
          } else {
            logicalUnits.push({ tx, apps, remainderExpenseTx: null });
          }
        }

        if (loadedMode === TRANSACTION_GROUP_KINDS.RECEIPT) {
          setAmountInput(String(receipt.paymentAmount ?? ''));
          setInvoiceCurrency(receipt.invoiceCurrency || receipt.paymentCurrency || '');
          setIncludeTax(Boolean(receipt.hasTaxBreakdown));
          if (receipt.hasTaxBreakdown) {
            setTaxableBase(String(receipt.taxableBase ?? '0'));
            setExemptBase(String(receipt.exemptBase ?? '0'));
            setTaxAmount(String(receipt.taxAmount ?? '0'));
            setInvoiceTotalInput('');
          } else {
            setInvoiceTotalInput(String(receipt.invoiceTotal ?? receipt.paymentAmount ?? ''));
          }

          const documentCurrency = receipt.invoiceCurrency || receipt.paymentCurrency;
          const definition = documentCurrency ? await db.currencies.get(documentCurrency) : null;
          const documentDecimals = getCurrencyDecimals(documentCurrency, definition ? [definition] : []);
          const builtParts = [];
          for (const unit of logicalUnits) {
            const { tx, apps, remainderExpenseTx } = unit;
            const ownerId = tx.beneficiaryThirdPartyId || apps.find(a => a.kind === APPLICATION_KINDS.DEBT_PAYMENT)?.targetId ? tx.beneficiaryThirdPartyId : null;
            const owner = ownerId ? await db.third_parties.get(Number(ownerId)) : null;
            const paymentApps = apps.filter(a => a.kind === APPLICATION_KINDS.DEBT_PAYMENT);
            const originApp = apps.find(a => a.kind === APPLICATION_KINDS.DEBT_ORIGIN);
            const goalApp = apps.find(a => a.kind === APPLICATION_KINDS.GOAL_PROGRESS);
            const originDebt = originApp ? await db.debts.get(originApp.targetId) : null;

            const partBaseOrGross = receipt.hasTaxBreakdown
              ? (Number(tx.invoiceBaseAmount || 0) + Number(remainderExpenseTx?.invoiceBaseAmount || 0))
              : (Number(tx.invoiceGrossAmount ?? tx.paymentPrincipalAmount ?? tx.amount) + Number(remainderExpenseTx?.invoiceGrossAmount ?? remainderExpenseTx?.paymentPrincipalAmount ?? 0));

            let destinationType = 'NONE';
            let targetId = '';
            let manualTargetAmount = '';
            let multiDebt = createEmptyMultiDebtState();

            if (paymentApps.length > 0) {
              destinationType = 'MULTI_DEBT';
              multiDebt = buildMultiDebtStateFromApps(paymentApps, originApp, remainderExpenseTx, originDebt);
            } else if (originApp) {
              destinationType = 'CREATE_RECEIVABLE';
            } else if (goalApp) {
              destinationType = 'GOAL';
              targetId = String(goalApp.targetId);
              if (goalApp.rateSource === 'MANUAL') manualTargetAmount = String(goalApp.targetAmount);
            }

            builtParts.push(createReceiptLine({
              description: tx.description || '',
              amount: String(roundMoney(partBaseOrGross, documentDecimals)),
              taxTreatment: tx.taxTreatment || 'TAXABLE',
              tagId: tx.tagId ? String(tx.tagId) : '',
              ownerMode: tx.isPayerShare ? 'PAYER' : ownerId ? 'PERSON' : 'SELF',
              ownerName: owner?.name || '',
              ownerThirdPartyId: ownerId ? String(ownerId) : '',
              destinationType,
              targetId,
              manualTargetAmount,
              multiDebt,
            }));
          }
          setReceiptParts(builtParts);
          setIncludesOtherItems(builtParts.some(part => part.ownerMode !== 'SELF'));
        } else if (loadedMode === TRANSACTION_GROUP_KINDS.SHARED_EXPENSE) {
          const tip = Number(receipt.tipAmount) || 0;
          const subtotal = Math.max(0, roundMoney((Number(receipt.paymentAmount) || 0) - tip, 2));
          setAmountInput(String(subtotal));
          setTipPercentage(tip > 0 && subtotal > 0 ? String(roundMoney((tip / subtotal) * 100, 2)) : '');
          setSplitMethod('MANUAL');
          setNumberPeople(Math.max(2, logicalUnits.length));

          const builtParticipants = [];
          for (let index = 0; index < logicalUnits.length; index += 1) {
            const { tx, apps, remainderExpenseTx } = logicalUnits[index];
            const paymentApps = apps.filter(a => a.kind === APPLICATION_KINDS.DEBT_PAYMENT);
            const originApp = apps.find(a => a.kind === APPLICATION_KINDS.DEBT_ORIGIN);
            const originDebt = originApp ? await db.debts.get(originApp.targetId) : null;
            const totalWithTipShare = Number(tx.paymentPrincipalAmount ?? tx.amount) + Number(remainderExpenseTx?.paymentPrincipalAmount ?? 0);
            const ratioWithoutTip = (Number(receipt.paymentAmount) || 1) > 0 ? subtotal / Number(receipt.paymentAmount) : 1;
            const consumptionOnly = roundMoney(totalWithTipShare * ratioWithoutTip, 2);

            if (index === 0) {
              setSharedTagId(tx.tagId ? String(tx.tagId) : '');
              builtParticipants.push({
                isUser: true,
                name: 'Tú',
                thirdPartyId: '',
                amount: String(consumptionOnly),
                destinationType: 'CREATE_RECEIVABLE',
                multiDebt: createEmptyMultiDebtState(),
              });
            } else {
              const ownerId = tx.beneficiaryThirdPartyId ? String(tx.beneficiaryThirdPartyId) : '';
              const owner = ownerId ? await db.third_parties.get(Number(ownerId)) : null;
              const isMulti = paymentApps.length > 0;
              builtParticipants.push({
                isUser: false,
                name: owner?.name || '',
                thirdPartyId: ownerId,
                amount: String(consumptionOnly),
                destinationType: isMulti ? 'MULTI_DEBT' : 'CREATE_RECEIVABLE',
                multiDebt: isMulti
                  ? buildMultiDebtStateFromApps(paymentApps, originApp, remainderExpenseTx, originDebt)
                  : createEmptyMultiDebtState(),
              });
            }
          }
          setParticipants(builtParticipants);
        } else {
          setAmountInput(String(receipt.paymentAmount ?? ''));
          const allPaymentApps = [];
          let originApp = null;
          let remainderExpenseTx = null;
          for (const unit of logicalUnits) {
            for (const app of unit.apps) {
              if (app.kind === APPLICATION_KINDS.DEBT_PAYMENT) allPaymentApps.push(app);
              if (app.kind === APPLICATION_KINDS.DEBT_ORIGIN) originApp = app;
            }
            if (unit.remainderExpenseTx) remainderExpenseTx = unit.remainderExpenseTx;
          }
          const originDebt = originApp ? await db.debts.get(originApp.targetId) : null;
          setDebtDistributionState(buildMultiDebtStateFromApps(allPaymentApps, originApp, remainderExpenseTx, originDebt));
        }
      } catch (loadError) {
        setError(loadError.message || 'No se pudo cargar el movimiento para editar.');
      } finally {
        setLoadingEdit(false);
      }
    })();
  }, [editingReceiptId]);

  const getEffectiveOpenDebts = targetThirdPartyId => {
    const id = Number(targetThirdPartyId);
    if (!id) return [];
    return debts
      .filter(debt => debt.type === 'PAGAR' && debt.thirdPartyId === id && !['WRITTEN_OFF', 'CANCELLED'].includes(debt.status))
      .map(debt => {
        const credit = virtualDebtCreditsById[debt.id] || 0;
        const total = Number(debt.totalAmount || debt.amount || 0);
        const adjustedPaid = Math.max(0, (Number(debt.paidAmount) || 0) - credit);
        const remaining = Math.max(0, total - adjustedPaid);
        return {
          ...debt,
          paidAmount: adjustedPaid,
          remaining,
          status: remaining > 0.001 ? 'ACTIVE' : debt.status,
        };
      })
      .filter(debt => debt.remaining > 0.001);
  };

  const accountId = getAccountIdFromMethod(paymentMethod, instruments);
  const selectedAccount = activeAccounts.find(account => account.id === accountId);
  const paymentCurrency = thirdPartyPaid ? payer.currency : selectedAccount?.currency;
  const instrumentId = thirdPartyPaid ? null : getInstrumentIdFromMethod(paymentMethod);
  const selectedInstrument = instruments.find(instrument => instrument.id === instrumentId);
  const parsedAmount = Math.max(0, Number(amountInput) || 0);
  const paymentDecimals = getCurrencyDecimals(paymentCurrency, currencies);
  const parsedTipPercentage = Math.max(0, Number(tipPercentage) || 0);
  const tipAmount = mode === TRANSACTION_GROUP_KINDS.SHARED_EXPENSE
    ? roundMoney(parsedAmount * parsedTipPercentage / 100, paymentDecimals)
    : 0;
  const paymentAmount = roundMoney(parsedAmount + tipAmount, paymentDecimals);
  const separateFee = !thirdPartyPaid && legacyEmbeddedFee === null
    && (mode === TRANSACTION_GROUP_KINDS.RECEIPT || historicalFeePolicy != null);
  const feeTariff = historicalFeePolicy?.instrumentId === instrumentId ? historicalFeePolicy : selectedInstrument;
  const feeAmount = thirdPartyPaid || separateFee ? 0 : legacyEmbeddedFee ?? roundMoney(selectedInstrument
    ? (paymentAmount * (Number(selectedInstrument.feePercentage) || 0) / 100) + (Number(selectedInstrument.feeFixed) || 0)
    : 0, paymentDecimals);
  const tolerance = 0.5 / (10 ** paymentDecimals);

  const parsedTaxable = Math.max(0, Number(taxableBase) || 0);
  const parsedExempt = Math.max(0, Number(exemptBase) || 0);
  const parsedTax = Math.max(0, Number(taxAmount) || 0);
  const invoiceTotal = includeTax
    ? parsedTaxable + parsedExempt + parsedTax
    : Math.max(0, Number(invoiceTotalInput) || 0);

  const invoiceDecimals = getCurrencyDecimals(invoiceCurrency, currencies);
  const receiptBalance = useMemo(() => getReceiptLineBalance({
    hasTaxBreakdown: includeTax,
    invoiceTotal,
    taxableBase: parsedTaxable,
    exemptBase: parsedExempt,
    taxAmount: parsedTax,
    parts: receiptParts,
    decimals: invoiceDecimals,
  }), [includeTax, invoiceTotal, parsedTaxable, parsedExempt, parsedTax, receiptParts, invoiceDecimals]);

  const sharedConsumptionResult = useMemo(() => getSharedConsumptionShares({
    subtotal: parsedAmount,
    participantAmounts: participants.map(person => person.amount),
    splitMethod,
    decimals: paymentDecimals,
  }), [splitMethod, participants, parsedAmount, paymentDecimals]);
  const sharedConsumptions = sharedConsumptionResult.shares;
  const sharedTipShares = useMemo(() => {
    try {
      return allocateAmount(tipAmount, sharedConsumptions, paymentDecimals);
    } catch {
      return participants.map(() => 0);
    }
  }, [tipAmount, sharedConsumptions, paymentDecimals, participants]);
  const sharedShares = sharedConsumptions.map((consumption, index) => roundMoney(consumption + sharedTipShares[index], paymentDecimals));
  const sharedOverage = sharedConsumptionResult.overage;

  const openCounterpartyDebts = useMemo(
    () => getEffectiveOpenDebts(counterpartyId),
    [debts, counterpartyId, virtualDebtCreditsById]
  );

  const receiptPreview = useMemo(() => {
    try {
      const { taxShares: taxes } = receiptBalance;
      const gross = receiptParts.map((part, index) => roundMoney(
        Math.max(0, Number(part.amount) || 0) + taxes[index], invoiceDecimals
      ));
      const paid = allocateAmount(paymentAmount, [...gross, receiptBalance.remaining], paymentDecimals).slice(0, gross.length);
      const isDebtPart = part => ['DEBT', 'MULTI_DEBT'].includes(part.destinationType);
      const hasDebtPart = receiptParts.some(isDebtPart);
      const nonDebtIndexes = receiptParts.map((part, idx) => (!isDebtPart(part) ? idx : -1)).filter(idx => idx >= 0);
      let fees;
      if (feeAmount > 0 && hasDebtPart && nonDebtIndexes.length > 0) {
        const nonDebtFees = allocateAmount(feeAmount, nonDebtIndexes.map(idx => paid[idx]), paymentDecimals);
        fees = receiptParts.map(() => 0);
        nonDebtIndexes.forEach((partIdx, i) => { fees[partIdx] = nonDebtFees[i]; });
      } else {
        fees = allocateAmount(feeAmount, paid, paymentDecimals);
      }
      return receiptParts.map((part, index) => ({
        tax: taxes[index],
        gross: gross[index],
        principal: paid[index],
        fee: fees[index],
        debit: paid[index] + fees[index],
      }));
    } catch {
      return receiptParts.map(() => ({ tax: 0, gross: 0, principal: 0, fee: 0, debit: 0 }));
    }
  }, [receiptParts, receiptBalance, invoiceDecimals, paymentAmount, paymentDecimals, feeAmount]);

  const updateReceiptPart = (index, fields) => {
    setReceiptParts(current => current.map((part, position) => position === index ? { ...part, ...fields } : part));
  };
  const addReceiptLines = (lines = [{}]) => {
    const added = lines.map(fields => createReceiptLine(fields));
    setReceiptParts(current => [...current, ...added]);
  };
  const updateParticipant = (index, fields) => {
    setParticipants(current => current.map((person, position) => position === index ? { ...person, ...fields } : person));
  };

  const handleSave = async event => {
    event.preventDefault();
    setError('');
    if (!thirdPartyPaid && !selectedAccount) { setError('Selecciona el medio de pago.'); return; }
    if (paymentAmount <= 0) { setError('Indica un monto mayor a cero.'); return; }
    setSaving(true);
    try {
      let parts;
      const groupInput = {
        groupKind: mode,
        date,
        description,
        counterpartyThirdPartyId: counterpartyId ? Number(counterpartyId) : null,
        accountId: thirdPartyPaid ? null : selectedAccount.id,
        ...(thirdPartyPaid ? { paymentOrigin: 'THIRD_PARTY', thirdPartyId: Number(payer.id), paymentCurrency, manualBaseAmount: getManualBaseAmount({ amount: paymentAmount, payment: payer, baseCurrency, currencies: currencies }) } : {}),
        instrumentId,
        paymentAmount,
        feeAmount,
        ...(separateFee ? { feeConfig: operationFee } : {}),
      };

      if (mode === TRANSACTION_GROUP_KINDS.RECEIPT) {
        if (!invoiceCurrency) throw new Error('Selecciona la moneda del ticket.');
        const overallocatedBucket = receiptBalance.buckets.find(bucket => bucket.overage > 0);
        if (overallocatedBucket) {
          const currencyLabel = currencies.find(currency => currency.code === invoiceCurrency)?.symbol || invoiceCurrency;
          const bucketAdjective = overallocatedBucket.key === 'TAXABLE' ? 'gravados' : 'exentos';
          const bucketLabel = overallocatedBucket.key === 'GROSS'
            ? 'el total del ticket'
            : `la base ${overallocatedBucket.key === 'TAXABLE' ? 'gravada' : 'exenta'}`;
          throw new Error(
            `Los fragmentos ${overallocatedBucket.key === 'GROSS' ? '' : `${bucketAdjective} `}`
            + `asignados suman ${currencyLabel} ${formatMoneyForMessage(overallocatedBucket.assigned, invoiceDecimals)} y ${bucketLabel} es ${currencyLabel} ${formatMoneyForMessage(overallocatedBucket.total, invoiceDecimals)}. `
            + `Sobran ${currencyLabel} ${formatMoneyForMessage(overallocatedBucket.overage, invoiceDecimals)}; reduce un fragmento o corrige ${bucketLabel}.`
          );
        }
        if (!receiptBalance.balanced || receiptParts.length === 0) {
          throw new Error('Completa el cuadre del ticket antes de guardarlo.');
        }
        if (receiptParts.some(part => !Number.isFinite(Number(part.amount)) || roundMoney(Number(part.amount), invoiceDecimals) <= 0)) {
          throw new Error('Cada línea del ticket debe tener un importe positivo.');
        }
        parts = receiptParts.map((part, index) => {
          let destination = null;
          if (part.destinationType === 'MULTI_DEBT') {
            if (!part.ownerThirdPartyId) throw new Error('Selecciona la persona titular de las deudas.');
            const partPrincipal = receiptPreview[index]?.principal || 0;
            destination = buildMultiDebtDestination({
              panelState: part.multiDebt,
              availableAmount: partPrincipal,
              sourceCurrency: paymentCurrency,
              openDebts: getEffectiveOpenDebts(part.ownerThirdPartyId),
              currencies,
            });
          } else if (part.destinationType !== 'NONE') {
            destination = {
              type: part.destinationType,
              targetId: part.targetId ? Number(part.targetId) : null,
              manualTargetAmount: part.manualTargetAmount ? Number(part.manualTargetAmount) : null,
            };
          }

          return {
            description: part.description,
            ...(includeTax ? { baseAmount: Number(part.amount), taxTreatment: part.taxTreatment } : { grossAmount: Number(part.amount) }),
            isPayerShare: thirdPartyPaid && part.ownerMode === 'PAYER',
            tagId: part.tagId ? Number(part.tagId) : null,
            ownerThirdPartyId: part.ownerMode === 'PERSON' ? Number(part.ownerThirdPartyId) : null,
            destination,
          };
        });
        Object.assign(groupInput, {
          hasTaxBreakdown: includeTax,
          invoiceCurrency,
          invoiceTotal,
          taxableBase: parsedTaxable,
          exemptBase: parsedExempt,
          taxAmount: parsedTax,
          parts,
        });
      } else if (mode === TRANSACTION_GROUP_KINDS.SHARED_EXPENSE) {
        if (sharedOverage > tolerance) {
          throw new Error(`Los consumos de las otras personas superan el subtotal por ${formatMoneyForMessage(sharedOverage, paymentDecimals)} ${selectedAccount.currency}. Reduce uno de esos consumos o corrige el subtotal.`);
        }
        if (!sharedTagId) throw new Error('Selecciona la categoría de tu parte.');
        const participantIds = new Set();
        participants.slice(1).forEach((participant, index) => {
          if (!participant.thirdPartyId) throw new Error(`Selecciona o crea el tercero para la persona ${index + 2}.`);
          if (participantIds.has(participant.thirdPartyId)) throw new Error('Una persona no puede aparecer dos veces en la misma cuenta.');
          participantIds.add(participant.thirdPartyId);
        });
        parts = participants.map((participant, index) => {
          if (index === 0) {
            return {
              description: `${description || 'Cuenta compartida'} · ${participant.name || 'Tú'}`,
              paymentPrincipalAmount: sharedShares[index],
              tagId: Number(sharedTagId),
              ownerThirdPartyId: null,
              destination: null,
            };
          }
          const destination = participant.destinationType === 'MULTI_DEBT'
            ? buildMultiDebtDestination({
                panelState: participant.multiDebt,
                availableAmount: sharedShares[index],
                sourceCurrency: selectedAccount.currency,
                openDebts: getEffectiveOpenDebts(participant.thirdPartyId),
                currencies,
              })
            : { type: 'CREATE_RECEIVABLE' };

          return {
            description: `${description || 'Cuenta compartida'} · ${participant.name || `Persona ${index + 1}`}`,
            paymentPrincipalAmount: sharedShares[index],
            tagId: null,
            ownerThirdPartyId: Number(participant.thirdPartyId),
            destination,
          };
        });
        Object.assign(groupInput, { tipAmount, parts });
      } else {
        if (!counterpartyId) throw new Error('Selecciona la persona a la que enviaste el dinero.');
        const destination = buildMultiDebtDestination({
          panelState: debtDistributionState,
          availableAmount: paymentAmount,
          sourceCurrency: selectedAccount.currency,
          openDebts: openCounterpartyDebts,
          currencies,
        });
        parts = [{
          description: description.trim() || 'Pago de deudas',
          paymentPrincipalAmount: paymentAmount,
          tagId: null,
          ownerThirdPartyId: Number(counterpartyId),
          destination,
        }];
        Object.assign(groupInput, { parts });
      }

      if (isEditing) {
        await updateTransactionGroup(db, editingReceiptId, groupInput);
      } else {
        await createTransactionGroup(db, groupInput);
      }
      navigate('/transactions', { replace: true });
    } catch (saveError) {
      setError(saveError.message || 'No se pudo registrar el movimiento.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="min-h-screen pb-28 pt-16" style={{ background: '#F5F2ED' }}>
      <div className="mx-auto w-full max-w-md px-6">
        <Header title={isEditing ? 'Editar movimiento' : 'Dividir movimiento'} showBack backRoute="/transactions" />
        {loadingEdit ? (
          <p className="py-8 font-mono text-[11px] uppercase text-noria-muted">Cargando movimiento…</p>
        ) : (
          <form onSubmit={handleSave} className="space-y-6 py-5">
            <SegmentedChoice
              value={mode}
              onChange={value => { if (!isEditing) { setMode(value); setError(''); } }}
              options={MODE_OPTIONS}
            />
            <p className="-mt-3 border-l-2 border-[#647C78] pl-3 text-[11px] leading-relaxed text-noria-muted">
              {MODE_DESCRIPTIONS[mode]}
            </p>

            <section className="space-y-4">
              <SectionTitle>Movimiento real</SectionTitle>
              {mode === TRANSACTION_GROUP_KINDS.RECEIPT && (
                <SegmentedChoice value={thirdPartyPaid ? 'THIRD_PARTY' : 'OWN'}
                  onChange={value => {
                    if (isEditing || thirdPartyPaid === (value === 'THIRD_PARTY')) return;
                    setThirdPartyOrigin(value === 'THIRD_PARTY');
                    const resetAssignment = part => ({ ...part, ownerMode: 'SELF', ownerThirdPartyId: '', ownerName: '', destinationType: 'NONE', targetId: '' });
                    setReceiptParts(parts => parts.map(resetAssignment));
                    setIncludesOtherItems(false);
                  }}
                  options={isEditing ? [{ value: thirdPartyPaid ? 'THIRD_PARTY' : 'OWN', label: thirdPartyPaid ? 'Pagado por un tercero' : 'Cuenta propia' }] : [
                    { value: 'OWN', label: 'Cuenta propia' }, { value: 'THIRD_PARTY', label: 'Pagado por un tercero' },
                  ]} />
              )}
              {thirdPartyPaid ? (
                <ThirdPartyPaymentFields id="receipt-third-party" value={payer} onChange={setPayer}
                  thirdParties={thirdParties} baseCurrency={baseCurrency} amount={paymentAmount} currencies={currencies}
                  needsEquivalent={Boolean(payer.currency && payer.currency !== baseCurrency && invoiceCurrency !== baseCurrency
                    && !getParityUnitsPerBase(payer.currency, currencies)
                    && receiptParts.some(part => part.ownerMode !== 'PAYER'))} />
              ) : <PaymentMethodSelector
                value={paymentMethod}
                onChange={event => {
                  const method = event.target.value;
                  const nextAccountId = getAccountIdFromMethod(method, instruments);
                  const nextCurrency = activeAccounts.find(account => account.id === nextAccountId)?.currency;
                  setFeeConfig(current => ({
                    ...current, automatic: true, manual: nextCurrency === paymentCurrency ? current.manual : '',
                  }));
                  setPaymentMethod(method);
                }}
                activeAccounts={activeAccounts}
                institutions={institutions}
                instruments={instruments}
                required
              />}
              <div className="grid grid-cols-2 gap-4">
                <FormField label="Fecha" htmlFor="group-date">
                  <DateInput id="group-date" value={date} onChange={event => setDate(event.target.value)} required />
                </FormField>
                <FormField
                  label={`${mode === TRANSACTION_GROUP_KINDS.SHARED_EXPENSE ? 'Subtotal' : 'Monto'} (${paymentCurrency || '—'})`}
                  htmlFor="group-payment"
                >
                  <NumberInput id="group-payment" value={amountInput} onChange={event => setAmountInput(event.target.value)} min="0" step={1 / 10 ** paymentDecimals} required />
                </FormField>
              </div>
              {mode === TRANSACTION_GROUP_KINDS.SHARED_EXPENSE && (
                <div className="grid grid-cols-2 gap-4">
                  <FormField label="Propina (%)" htmlFor="shared-tip">
                    <NumberInput id="shared-tip" value={tipPercentage} onChange={event => setTipPercentage(event.target.value)} min="0" step="0.01" />
                  </FormField>
                  <div className="border border-[#1A1A1A]/25 p-3 font-mono text-[10px]">
                    <p>Total con propina</p>
                    <CurrencyAmount amount={paymentAmount} currencyCode={paymentCurrency} />
                  </div>
                </div>
              )}
              {separateFee && (
                <OperationFeeFields id="receipt-fee" amount={paymentAmount} currency={selectedAccount?.currency}
                  currencies={currencies} tariff={feeTariff} value={operationFee} onChange={setFeeConfig} tags={tags} />
              )}
              {!separateFee && (feeAmount > 0 || mode === TRANSACTION_GROUP_KINDS.DEBT_DISTRIBUTION) && (
                <p className="border-l-2 border-[#647C78] pl-3 font-mono text-[10px] leading-relaxed text-noria-muted">
                  Comisión: <CurrencyAmount amount={feeAmount} currencyCode={paymentCurrency} /> · Débito total: <CurrencyAmount amount={paymentAmount + feeAmount} currencyCode={paymentCurrency} />
                  {' · La comisión bancaria no reduce las deudas.'}
                </p>
              )}
              <FormField label="Descripción" htmlFor="group-description">
                <TextInput id="group-description" value={description} onChange={event => setDescription(event.target.value)} required />
              </FormField>
              <ThirdPartyPicker
                id="group-counterparty"
                label="Contraparte"
                inputValue={counterpartyName}
                selectedId={counterpartyId}
                thirdParties={thirdParties}
                onChange={(name, id) => {
                  setCounterpartyName(name);
                  if (id !== counterpartyId) {
                    setCounterpartyId(id);
                    setDebtDistributionState(createEmptyMultiDebtState());
                  }
                }}
                required={mode === TRANSACTION_GROUP_KINDS.DEBT_DISTRIBUTION}
                allowCreate={mode !== TRANSACTION_GROUP_KINDS.DEBT_DISTRIBUTION}
                hint={mode === TRANSACTION_GROUP_KINDS.DEBT_DISTRIBUTION ? 'Selecciona una persona existente' : 'Opcional · comercio, persona o institución'}
              />
            </section>

            {mode === TRANSACTION_GROUP_KINDS.RECEIPT && (
              <ReceiptFields
                activeCurrencies={activeCurrencies}
                currencies={currencies}
                invoiceCurrency={invoiceCurrency}
                setInvoiceCurrency={setInvoiceCurrency}
                includeTax={includeTax}
                setIncludeTax={setIncludeTax}
                invoiceTotalInput={invoiceTotalInput}
                setInvoiceTotalInput={setInvoiceTotalInput}
                taxableBase={taxableBase}
                setTaxableBase={setTaxableBase}
                exemptBase={exemptBase}
                setExemptBase={setExemptBase}
                taxAmount={taxAmount}
                setTaxAmount={setTaxAmount}
                receiptParts={receiptParts}
                receiptBalance={receiptBalance}
                addReceiptLines={addReceiptLines}
                amountStep={String(1 / (10 ** invoiceDecimals))}
                setReceiptParts={setReceiptParts}
                updateReceiptPart={updateReceiptPart}
                includesOtherItems={includesOtherItems}
                setIncludesOtherItems={setIncludesOtherItems}
                receiptPreview={receiptPreview}
                thirdParties={thirdParties}
                getEffectiveOpenDebts={getEffectiveOpenDebts}
                goals={goals}
                tags={tags}
                paymentCurrency={paymentCurrency}
                thirdPartyPaid={thirdPartyPaid}
              />
            )}

            {mode === TRANSACTION_GROUP_KINDS.SHARED_EXPENSE && (
              <SharedExpenseFields
                splitMethod={splitMethod}
                setSplitMethod={setSplitMethod}
                numberPeople={numberPeople}
                setNumberPeople={setNumberPeople}
                participants={participants}
                updateParticipant={updateParticipant}
                sharedShares={sharedShares}
                sharedConsumptions={sharedConsumptions}
                sharedTipShares={sharedTipShares}
                sharedOverage={sharedOverage}
                tolerance={tolerance}
                thirdParties={thirdParties}
                getEffectiveOpenDebts={getEffectiveOpenDebts}
                currencies={currencies}
                sharedTagId={sharedTagId}
                setSharedTagId={setSharedTagId}
                tags={tags}
                currency={selectedAccount?.currency}
                feeAmount={feeAmount}
                paymentDecimals={paymentDecimals}
              />
            )}

            {mode === TRANSACTION_GROUP_KINDS.DEBT_DISTRIBUTION && (
              <section className="space-y-4">
                <SectionTitle>Distribución entre deudas (FIFO)</SectionTitle>
                {!counterpartyId ? (
                  <p className="text-[12px] text-noria-muted">Selecciona primero una contraparte.</p>
                ) : (
                  <MultiDebtAllocationPanel
                    idPrefix="dist"
                    availableAmount={paymentAmount}
                    sourceCurrency={selectedAccount?.currency || ''}
                    openDebts={openCounterpartyDebts}
                    value={debtDistributionState}
                    onChange={setDebtDistributionState}
                    tags={tags}
                    currencies={currencies}
                    onReduceAmount={allocated => {
                      if (allocated > 0) setAmountInput(String(allocated));
                    }}
                  />
                )}
              </section>
            )}

            {error && <p className="border-l-2 border-[#9F2F2D] pl-3 text-[12px] font-[500] text-[#9F2F2D]">{error}</p>}
            <FormActions
              primaryLabel={saving ? 'Guardando…' : (isEditing ? 'Guardar cambios' : 'Registrar movimiento')}
              primaryDisabled={saving}
              secondaryLabel="Cancelar"
              onSecondary={() => navigate(-1)}
              primaryColor="#647C78"
            />
          </form>
        )}
      </div>
      <BottomNav />
    </div>
  );
}

export function ReceiptFields({
  activeCurrencies,
  currencies,
  invoiceCurrency,
  setInvoiceCurrency,
  includeTax,
  setIncludeTax,
  invoiceTotalInput,
  setInvoiceTotalInput,
  taxableBase,
  setTaxableBase,
  exemptBase,
  setExemptBase,
  taxAmount,
  setTaxAmount,
  receiptParts,
  receiptBalance,
  addReceiptLines,
  amountStep = '0.01',
  setReceiptParts,
  updateReceiptPart,
  includesOtherItems,
  setIncludesOtherItems,
  receiptPreview,
  thirdParties,
  getEffectiveOpenDebts,
  goals,
  tags,
  paymentCurrency,
  thirdPartyPaid,
}) {
  const [expandedPartKeys, setExpandedPartKeys] = useState({});
  const hasOtherItems = receiptParts.some(part => part.ownerMode !== 'SELF');
  const ownerLabels = { SELF: 'Mi parte', PAYER: 'Parte de quien pagó', PERSON: 'Otra persona' };

  return (
    <>
      <section className="space-y-4">
        <SectionTitle>Documento</SectionTitle>
        <FormField label="Moneda del ticket" htmlFor="receipt-currency">
          <SelectInput id="receipt-currency" value={invoiceCurrency} onChange={event => setInvoiceCurrency(event.target.value)} required>
            <option value="" disabled>Selecciona…</option>
            {activeCurrencies.map(currency => <option key={currency.code} value={currency.code}>{currency.code}</option>)}
          </SelectInput>
        </FormField>
        <div className="flex items-center justify-between border-y border-[rgba(26,26,26,0.16)] py-2.5">
          <label htmlFor="receipt-include-tax" className="font-mono text-[10px] font-[700] uppercase tracking-[0.1em] text-noria-text">
            Incluir desglose de IVA
          </label>
          <NoriaSwitch id="receipt-include-tax" checked={includeTax} onChange={() => setIncludeTax(current => !current)} />
        </div>
        {includeTax ? (
          <div className="grid grid-cols-3 items-end gap-3">
            <FormField label="Gravado" htmlFor="receipt-taxable">
              <NumberInput id="receipt-taxable" value={taxableBase} onChange={event => setTaxableBase(event.target.value)} min="0" step={amountStep} />
            </FormField>
            <FormField label="Exento" htmlFor="receipt-exempt">
              <NumberInput id="receipt-exempt" value={exemptBase} onChange={event => setExemptBase(event.target.value)} min="0" step={amountStep} />
            </FormField>
            <FormField label="IVA" htmlFor="receipt-tax">
              <NumberInput id="receipt-tax" value={taxAmount} onChange={event => setTaxAmount(event.target.value)} min="0" step={amountStep} />
            </FormField>
          </div>
        ) : (
          <FormField label={`Total del ticket (${invoiceCurrency || '—'})`} htmlFor="receipt-total">
            <NumberInput id="receipt-total" value={invoiceTotalInput} onChange={event => setInvoiceTotalInput(event.target.value)} min="0" step={amountStep} required />
          </FormField>
        )}
      </section>

      <section className="space-y-4">
        <SectionTitle aside={(
          <button type="button" onClick={() => addReceiptLines()} className="flex items-center gap-1 font-mono text-[10px] uppercase text-[#647C78]">
            <Plus size={13} /> Agregar línea
          </button>
        )}>Líneas del ticket</SectionTitle>
        <AllocationBalance assigned={receiptBalance.assigned} total={receiptBalance.total}
          remaining={receiptBalance.remaining} overage={receiptBalance.overage} currency={invoiceCurrency} />
        {includeTax && (
          <div className="flex flex-wrap gap-x-3 gap-y-1 font-mono text-[10px] text-noria-muted">
            {receiptBalance.buckets.filter(bucket => bucket.remaining > 0 || bucket.overage > 0).map(bucket => (
              <span key={bucket.key}>
                {bucket.key === 'TAXABLE' ? 'Gravado' : 'Exento'} · {bucket.overage > 0 ? 'Sobra' : 'Falta'}{' '}
                <CurrencyAmount amount={bucket.overage || bucket.remaining} currencyCode={invoiceCurrency} />
              </span>
            ))}
          </div>
        )}
        <div className="flex items-center justify-between gap-3">
          <label htmlFor="receipt-other-items" className="font-mono text-[10px] font-bold uppercase">
            Incluye ítems de otra persona
          </label>
          <NoriaSwitch id="receipt-other-items" checked={includesOtherItems} disabled={hasOtherItems}
            onChange={() => setIncludesOtherItems(current => !current)} />
        </div>
        {hasOtherItems && (
          <p className="text-[11px] text-noria-muted">Para apagarlo, cambia las líneas ajenas a Mi parte.</p>
        )}
        {receiptParts.map((part, index) => {
          const updatePart = fields => updateReceiptPart(index, fields);
          const { owners, canAssignGoal } = getReceiptLineOptions({ thirdPartyPaid, includesOtherItems, ownerMode: part.ownerMode });
          const ownerId = Number(part.ownerThirdPartyId);
          const openDebts = ownerId ? getEffectiveOpenDebts(ownerId) : [];
          const selectedGoal = goals.find(goal => goal.id === Number(part.targetId));
          const partPrincipal = receiptPreview[index]?.principal || 0;

          const isExpanded = expandedPartKeys[part.key] ?? (part.destinationType === 'GOAL');

          return (
            <div key={part.key} className="space-y-3 border border-[#1A1A1A]/30 bg-transparent p-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[10px] font-bold uppercase">Línea {index + 1}</span>
                <button
                  type="button"
                  onClick={() => setReceiptParts(current => current.filter(item => item.key !== part.key))}
                  className="text-[#9F2F2D] hover:opacity-75 transition-opacity"
                  aria-label={'Eliminar línea ' + (index + 1)}
                >
                  <Trash2 size={13} />
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {includeTax ? (
                  <div className="grid grid-cols-2 items-end gap-2">
                    <FormField label="Base" htmlFor={`part-amount-${index}`}>
                      <NumberInput id={`part-amount-${index}`} value={part.amount} onChange={event => updatePart({ amount: event.target.value })} min={amountStep} step={amountStep} required />
                    </FormField>
                    <FormField label="Fiscal" htmlFor={`part-tax-${index}`}>
                      <SelectInput id={`part-tax-${index}`} value={part.taxTreatment} onChange={event => updatePart({ taxTreatment: event.target.value })}>
                        <option value="TAXABLE">Gravado</option>
                        <option value="EXEMPT">Exento</option>
                      </SelectInput>
                    </FormField>
                  </div>
                ) : (
                  <FormField label={`Importe (${invoiceCurrency})`} htmlFor={`part-amount-${index}`}>
                    <NumberInput id={`part-amount-${index}`} value={part.amount} onChange={event => updatePart({ amount: event.target.value })} min={amountStep} step={amountStep} required />
                  </FormField>
                )}

                {owners.length > 0 && (
                  <FormField label="A quién corresponde" htmlFor={`part-share-${index}`}>
                    <SelectInput id={`part-share-${index}`} value={part.ownerMode} onChange={event => {
                      const ownerMode = event.target.value;
                      updatePart({
                        ownerMode, ownerName: '', ownerThirdPartyId: '',
                        destinationType: ownerMode === 'PERSON' ? 'CREATE_RECEIVABLE' : 'NONE',
                        targetId: '', manualTargetAmount: '', multiDebt: createEmptyMultiDebtState(),
                        tagId: ownerMode === 'SELF' ? part.tagId : '',
                      });
                    }}>
                      {owners.map(owner => <option key={owner} value={owner}>{ownerLabels[owner]}</option>)}
                    </SelectInput>
                  </FormField>
                )}
                {part.ownerMode === 'PERSON' ? (
                  <ThirdPartyPicker
                    id={`part-owner-${index}`}
                    label="Persona"
                    inputValue={part.ownerName}
                    selectedId={part.ownerThirdPartyId}
                    thirdParties={thirdParties}
                    onChange={(name, id) => updatePart({
                      ownerName: name,
                      ownerThirdPartyId: id,
                      targetId: '',
                      multiDebt: createEmptyMultiDebtState(),
                    })}
                    required
                  />
                ) : part.ownerMode !== 'PAYER' && (
                  <CategorySelect id={`part-tag-${index}`} label="Categoría" value={part.tagId} onChange={value => updatePart({ tagId: value })} tags={tags} kind="EXPENSE" required />
                )}
              </div>

              <FormField label="Concepto" htmlFor={`part-description-${index}`} hint="Opcional">
                <TextInput id={`part-description-${index}`} value={part.description} onChange={event => updatePart({ description: event.target.value })} placeholder="Ej. Plomería, víveres..." />
              </FormField>

              {canAssignGoal && <div className="pt-0.5">
                <button
                  type="button"
                  onClick={() => setExpandedPartKeys(prev => ({ ...prev, [part.key]: !isExpanded }))}
                  className="flex items-center gap-1 font-mono text-[10px] uppercase text-[#647C78] hover:underline"
                >
                  {isExpanded ? <><ChevronUp size={12} /> Ocultar opciones de objetivo</> : <><ChevronDown size={12} /> Asignar a un objetivo</>}
                </button>
              </div>}

              {((canAssignGoal && isExpanded) || part.ownerMode === 'PERSON') && (
                <div className="space-y-3 border-t border-[#1A1A1A]/15 pt-3 animate-fade-in">
                  <FormField label="Destino" htmlFor={`part-destination-${index}`}>
                    <SelectInput
                      id={`part-destination-${index}`}
                      value={part.destinationType}
                      onChange={event => updatePart({
                        destinationType: event.target.value,
                        targetId: '',
                        multiDebt: createEmptyMultiDebtState(),
                      })}
                    >
                      {part.ownerMode === 'SELF' && <option value="NONE">Gasto personal</option>}
                      {canAssignGoal && <option value="GOAL">Objetivo de gasto</option>}
                      {part.ownerMode === 'PERSON' && <option value="CREATE_RECEIVABLE">Crear deuda por cobrar</option>}
                      {part.ownerMode === 'PERSON' && <option value="MULTI_DEBT">Aplicar a deudas abiertas (FIFO)</option>}
                    </SelectInput>
                  </FormField>

                  {part.destinationType === 'MULTI_DEBT' && (
                    ownerId ? (
                      <MultiDebtAllocationPanel
                        idPrefix={`part-multi-${index}`}
                        availableAmount={partPrincipal}
                        sourceCurrency={paymentCurrency || invoiceCurrency}
                        openDebts={openDebts}
                        value={part.multiDebt}
                        onChange={nextState => updatePart({ multiDebt: nextState })}
                        tags={tags}
                        currencies={currencies}
                      />
                    ) : (
                      <p className="text-[11px] text-noria-muted">Selecciona primero a la persona arriba para listar sus deudas.</p>
                    )
                  )}

                  {canAssignGoal && part.destinationType === 'GOAL' && (
                    <FormField label="Objetivo" htmlFor={`part-goal-${index}`}>
                      <SelectInput id={`part-goal-${index}`} value={part.targetId} onChange={event => {
                        const goal = goals.find(item => item.id === Number(event.target.value));
                        updatePart({ targetId: event.target.value, tagId: part.tagId || String(goal?.defaultTagId || '') });
                      }} required>
                        <option value="" disabled>Selecciona…</option>
                        {goals.filter(goal => goal.status !== 'ARCHIVED').map(goal => <option key={goal.id} value={goal.id}>{goal.name} · {goal.currency}</option>)}
                      </SelectInput>
                    </FormField>
                  )}

                  {canAssignGoal && part.destinationType === 'GOAL' && selectedGoal?.currency && selectedGoal.currency !== paymentCurrency && (
                    <FormField label={`Equivalente manual (${selectedGoal.currency})`} htmlFor={`part-equivalent-${index}`} hint="Opcional si FIFO o una paridad pueden resolverlo">
                      <NumberInput id={`part-equivalent-${index}`} value={part.manualTargetAmount} onChange={event => updatePart({ manualTargetAmount: event.target.value })} min="0" step="0.01" />
                    </FormField>
                  )}
                </div>
              )}

              {includeTax ? (
                <div className="grid grid-cols-3 gap-2 border-t border-[#1A1A1A]/20 pt-2 font-mono text-[9px]">
                  <span>IVA: <CurrencyAmount amount={receiptPreview[index]?.tax || 0} currencyCode={invoiceCurrency} /></span>
                  <span>Bruto: <CurrencyAmount amount={receiptPreview[index]?.gross || 0} currencyCode={invoiceCurrency} /></span>
                  {receiptBalance.balanced && <span>{thirdPartyPaid ? 'Pago:' : 'Débito:'} <CurrencyAmount amount={receiptPreview[index]?.debit || 0} currencyCode={paymentCurrency} /></span>}
                </div>
              ) : (receiptBalance.balanced && paymentCurrency && paymentCurrency !== invoiceCurrency ? (
                <div className="flex justify-end border-t border-[#1A1A1A]/15 pt-2 font-mono text-[9px] text-noria-muted">
                  <span>{thirdPartyPaid ? 'Pago:' : 'Débito en cuenta:'} <CurrencyAmount amount={receiptPreview[index]?.debit || 0} currencyCode={paymentCurrency} /></span>
                </div>
              ) : null)}
            </div>
          );
        })}
        <button type="button" disabled={receiptBalance.closingLines.length === 0}
          onClick={() => addReceiptLines(receiptBalance.closingLines)}
          className="flex items-center gap-1 border border-[#647C78] px-3 py-2 font-mono text-[10px] font-bold uppercase text-[#647C78] disabled:opacity-40">
          <Plus size={13} aria-hidden="true" /> Cerrar con el restante
        </button>
      </section>
    </>
  );
}

function SharedExpenseFields({
  splitMethod,
  setSplitMethod,
  numberPeople,
  setNumberPeople,
  participants,
  updateParticipant,
  sharedShares,
  sharedConsumptions,
  sharedTipShares,
  sharedOverage,
  tolerance,
  thirdParties,
  getEffectiveOpenDebts,
  currencies,
  sharedTagId,
  setSharedTagId,
  tags,
  currency,
  feeAmount,
  paymentDecimals,
}) {
  let feeShares = participants.map(() => 0);
  try {
    const isDebtPart = person => person.destinationType === 'MULTI_DEBT';
    const hasDebtPart = participants.slice(1).some(isDebtPart);
    const nonDebtIndexes = participants.map((person, idx) => (idx === 0 || !isDebtPart(person) ? idx : -1)).filter(idx => idx >= 0);
    if (feeAmount > 0 && hasDebtPart && nonDebtIndexes.length > 0) {
      const nonDebtFees = allocateAmount(feeAmount, nonDebtIndexes.map(idx => sharedShares[idx]), paymentDecimals);
      feeShares = participants.map(() => 0);
      nonDebtIndexes.forEach((partIdx, i) => { feeShares[partIdx] = nonDebtFees[i]; });
    } else {
      feeShares = allocateAmount(feeAmount, sharedShares, paymentDecimals);
    }
  } catch { /* preview stays at zero */ }
  const valid = sharedOverage <= tolerance;
  return (
    <section className="space-y-4">
      <SectionTitle>Reparto</SectionTitle>
      <SegmentedChoice value={splitMethod} onChange={setSplitMethod} options={[
        { value: 'EQUAL', label: 'Equitativo' },
        { value: 'MANUAL', label: 'Manual' },
      ]} />
      <FormField label="Número de personas" htmlFor="shared-people">
        <NumberInput id="shared-people" value={numberPeople} onChange={event => setNumberPeople(Math.min(20, Math.max(2, Number(event.target.value) || 2)))} min="2" max="20" step="1" required />
      </FormField>
      <CategorySelect id="shared-category" label="Categoría de mi parte" value={sharedTagId} onChange={setSharedTagId} tags={tags} kind="EXPENSE" required />

      <div className="space-y-3">
        {participants.map((participant, index) => (
          <div key={index} className="space-y-3 border border-[#1A1A1A]/35 p-3">
            <div className="flex items-center justify-between font-mono text-[10px] font-bold uppercase">
              <span>{index === 0 ? 'Mi parte' : `Persona ${index + 1}`}</span>
              <span><CurrencyAmount amount={sharedShares[index] + feeShares[index]} currencyCode={currency} /></span>
            </div>
            {index > 0 && (
              <ThirdPartyPicker
                id={`shared-person-${index}`}
                label="Participante"
                inputValue={participant.name}
                selectedId={participant.thirdPartyId}
                thirdParties={thirdParties}
                onChange={(name, id) => updateParticipant(index, {
                  name,
                  thirdPartyId: id,
                  multiDebt: createEmptyMultiDebtState(),
                })}
                required
              />
            )}
            {splitMethod === 'MANUAL' && index > 0 && (
              <FormField label={`Consumo sin propina (${currency || '—'})`} htmlFor={`shared-amount-${index}`} hint="Mi consumo se calcula con el subtotal restante">
                <NumberInput id={`shared-amount-${index}`} value={participant.amount} onChange={event => updateParticipant(index, { amount: event.target.value })} min="0" step="0.01" required />
              </FormField>
            )}
            <div className="grid grid-cols-2 gap-x-3 gap-y-2 border-t border-[#1A1A1A]/20 pt-3 font-mono text-[9px]">
              <span>Consumo: <CurrencyAmount amount={sharedConsumptions[index] || 0} currencyCode={currency} /></span>
              <span>Propina: <CurrencyAmount amount={sharedTipShares[index] || 0} currencyCode={currency} /></span>
              <span>Comisión: <CurrencyAmount amount={feeShares[index] || 0} currencyCode={currency} /></span>
              <span>Total: <CurrencyAmount amount={(sharedShares[index] || 0) + (feeShares[index] || 0)} currencyCode={currency} /></span>
            </div>
            {index > 0 && (
              <div className="space-y-3 border-t border-[#1A1A1A]/15 pt-2.5">
                <SegmentedChoice
                  label="Destino de esta parte"
                  value={participant.destinationType || 'CREATE_RECEIVABLE'}
                  onChange={nextType => updateParticipant(index, {
                    destinationType: nextType,
                    multiDebt: createEmptyMultiDebtState(),
                  })}
                  options={[
                    { value: 'CREATE_RECEIVABLE', label: 'Crear por cobrar' },
                    { value: 'MULTI_DEBT', label: 'Aplicar a deudas (FIFO)' },
                  ]}
                />
                {participant.destinationType === 'MULTI_DEBT' ? (
                  participant.thirdPartyId ? (
                    <MultiDebtAllocationPanel
                      idPrefix={`shared-multi-${index}`}
                      availableAmount={sharedShares[index] || 0}
                      sourceCurrency={currency || ''}
                      openDebts={getEffectiveOpenDebts(participant.thirdPartyId)}
                      value={participant.multiDebt}
                      onChange={nextState => updateParticipant(index, { multiDebt: nextState })}
                      tags={tags}
                      currencies={currencies}
                    />
                  ) : (
                    <p className="font-mono text-[9px] text-noria-muted">Selecciona o crea primero la persona para listar sus deudas.</p>
                  )
                ) : (
                  <p className="font-mono text-[9px] text-noria-muted">Se creará una deuda por cobrar por el total mostrado.</p>
                )}
              </div>
            )}
          </div>
        ))}
      </div>
      <div className={`border-l-2 pl-3 font-mono text-[10px] ${valid ? 'border-[#4F8F58] text-[#4F8F58]' : 'border-[#9F2F2D] text-[#9F2F2D]'}`}>
        {valid
          ? <>{splitMethod === 'MANUAL' ? 'Mi consumo calculado' : 'Subtotal distribuido'}: <CurrencyAmount amount={splitMethod === 'MANUAL' ? sharedConsumptions[0] : sharedConsumptions.reduce((sum, value) => sum + value, 0)} currencyCode={currency} /></>
          : <>Los consumos ajenos exceden el subtotal por <CurrencyAmount amount={sharedOverage} currencyCode={currency} /></>}
      </div>
    </section>
  );
}
