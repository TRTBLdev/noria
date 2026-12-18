import React, { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db/db.js';
import {
  DateInput,
  FormActions,
  FormField,
  FormSheet,
  NumberInput,
  SelectInput,
  TextInput
} from './FormSystem.jsx';
import PaymentMethodSelector from './PaymentMethodSelector.jsx';
import CurrencyAmount from './CurrencyAmount.jsx';
import { getCurrencyDecimals } from '../utils/moneyAllocation.js';
import { convertAmountToBase } from '../utils/currency.js';
import { debtName } from '../utils/debtGrouping.js';
import { isOpenReceivable, registerDebtPayment } from '../db/transactionApplications.js';

// Resolve accountId from a "acc-N" or "inst-N" value
function getAccountIdFromMethod(val, instruments) {
  if (!val) return null;
  if (val.startsWith('inst-')) {
    const inst = instruments.find(i => i.id === parseInt(val.replace('inst-', ''), 10));
    return inst ? inst.accountId?.toString() : null;
  }
  return val.replace('acc-', '');
}

function getInstrumentIdFromMethod(val) {
  if (!val || !val.startsWith('inst-')) return null;
  return parseInt(val.replace('inst-', ''), 10);
}

export default function DebtPaymentSheet({
  isOpen,
  onClose,
  onSaved,
  debt: presetDebt,
  selectReceivable = false,
  incomeDraft = null,
  defaultSettle = false,
  activeAccounts = [],
  institutions = [],
  instruments = [],
  dbCurrencies = [],
}) {
  const baseCurrencyObj = useLiveQuery(() => db.app_config.get('baseCurrency'));
  const lotCurrencyObj = useLiveQuery(() => db.app_config.get('lotCurrency'));
  const baseCurrency = baseCurrencyObj?.value || '';
  const lotCurrency = lotCurrencyObj?.value || '';
  const [collectionPersonId, setCollectionPersonId] = useState('');
  const [collectionDebtId, setCollectionDebtId] = useState('');
  const collection = useLiveQuery(async () => {
    if (!isOpen || !selectReceivable) return null;
    const [receivables, people, anchors] = await Promise.all([
      db.debts.where('type').equals('COBRAR').filter(isOpenReceivable).toArray(),
      db.third_parties.toArray(),
      db.anchors.toArray(),
    ]);
    return { receivables, people, anchors };
  }, [isOpen, selectReceivable]);
  const receivables = collection?.receivables || [];
  const people = collection?.people || [];
  const debt = presetDebt || receivables.find(item => String(item.id) === collectionDebtId);
  const [amount, setAmount] = useState('');
  const [paymentMethod, setPaymentMethod] = useState(''); // "acc-N" or "inst-N"
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [note, setNote] = useState('');
  const [altCurrencyAmount, setAltCurrencyAmount] = useState('');
  const [lotExchangeRate, setLotExchangeRate] = useState('');
  const [settleDebt, setSettleDebt] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const isCobrar = debt?.type === 'COBRAR';

  // Detect pending anchor (first PENDING sorted by installmentNumber)
  const debtAnchors = presetDebt?.debtAnchors ?? collection?.anchors.filter(anchor => anchor.debtId === debt?.id) ?? [];
  const pendingAnchor = debt?.isRecurring
    ? [...debtAnchors]
        .filter(a => a.status === 'PENDING')
        .sort((a, b) => (a.installmentNumber ?? 0) - (b.installmentNumber ?? 0))[0] ?? null
    : null;

  const pendingAnchorLabel = pendingAnchor
    ? (pendingAnchor.installmentNumber === 0
        ? 'Inicial'
        : `Cuota ${pendingAnchor.installmentNumber}/${debt?.numberOfInstallments ?? '?'}`)
    : null;

  useEffect(() => {
    if (!isOpen) {
      setCollectionPersonId('');
      setCollectionDebtId('');
    }
  }, [isOpen]);

  // Reset on open
  useEffect(() => {
    if (!isOpen || !debt) return;
    const remaining = Math.max(0, (debt.totalAmount || debt.amount || 0) - (debt.paidAmount || 0));
    const prefilledAmount = pendingAnchor ? pendingAnchor.amount : (remaining > 0 ? remaining : 0);
    const draftAccount = activeAccounts.find(account => String(account.id) === incomeDraft?.accountId);
    const draftAmount = incomeDraft?.amount || '';
    const draftIsSameCurrency = draftAccount?.currency === debt.currency;
    setAmount(draftIsSameCurrency && draftAmount ? draftAmount : (prefilledAmount > 0 ? prefilledAmount.toFixed(getCurrencyDecimals(debt.currency, dbCurrencies)) : ''));
    setPaymentMethod(draftAccount ? 'acc-' + draftAccount.id : '');
    setDate(incomeDraft?.date || new Date().toISOString().slice(0, 10));
    setNote(incomeDraft?.description || '');
    setAltCurrencyAmount(draftAccount && !draftIsSameCurrency ? draftAmount : '');
    setLotExchangeRate(incomeDraft?.lotExchangeRate || '');
    setSettleDebt(defaultSettle);
    setError('');
    setSaving(false);
  }, [isOpen, debt?.id, defaultSettle]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!isOpen || (!debt && !selectReceivable)) return null;

  const borrowerKey = item => people.some(person => person.id === item.thirdPartyId)
    ? String(item.thirdPartyId) : 'UNASSIGNED';
  const collectionPicker = selectReceivable && (
    <>
      <FormField label="Persona" htmlFor="collection-person">
        <SelectInput id="collection-person" value={collectionPersonId} onChange={event => {
          setCollectionPersonId(event.target.value);
          setCollectionDebtId('');
        }} required>
          <option value="" disabled>Selecciona…</option>
          {people.filter(person => receivables.some(item => item.thirdPartyId === person.id))
            .map(person => <option key={person.id} value={person.id}>{person.name}</option>)}
          {receivables.some(item => borrowerKey(item) === 'UNASSIGNED') && <option value="UNASSIGNED">Sin tercero</option>}
        </SelectInput>
      </FormField>
      {collectionPersonId && (
        <FormField label="Deuda por cobrar" htmlFor="collection-debt">
          <SelectInput id="collection-debt" value={collectionDebtId} required onChange={event => setCollectionDebtId(event.target.value)}>
            <option value="" disabled>Selecciona…</option>
            {receivables.filter(item => borrowerKey(item) === collectionPersonId)
              .map(item => <option key={item.id} value={item.id}>{debtName(item)} · {item.currency}</option>)}
          </SelectInput>
        </FormField>
      )}
      {collection && receivables.length === 0 && <p className="text-[11px] text-noria-muted">No hay deudas abiertas por cobrar.</p>}
    </>
  );
  if (!debt) return <FormSheet title="Registrar cobro" onClose={onClose}><div className="space-y-4">{collectionPicker}</div></FormSheet>;

  const remaining = Math.max(0, (debt.totalAmount || debt.amount || 0) - (debt.paidAmount || 0));

  // Resolve selected account from paymentMethod
  const resolvedAccountId = getAccountIdFromMethod(paymentMethod, instruments);
  const selectedAccount = activeAccounts.find(a => a.id.toString() === resolvedAccountId);
  const isMultiCurrency = selectedAccount && selectedAccount.currency !== debt.currency;
  const debtHasBaseConversion = convertAmountToBase(1, debt.currency, baseCurrency, [], dbCurrencies) !== null;

  const getAccountLabel = (acc) => {
    const inst = institutions.find(i => i.id === acc.institutionId);
    const typeLabel = { CHECKING: 'Corriente', SAVINGS: 'Ahorro', CREDIT: 'Crédito', CASH: 'Efectivo' }[acc.type] || acc.type;
    const baseName = inst
      ? (inst.name.toLowerCase() === acc.name.toLowerCase() ? inst.name : `${inst.name} · ${acc.name}`)
      : acc.name;
    return acc.type !== 'CASH' ? `${baseName} (${typeLabel})` : baseName;
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');

    const parsedAmount = parseFloat(amount);
    if (isNaN(parsedAmount) || parsedAmount <= 0) { setError('El monto debe ser mayor a cero.'); return; }
    if (parsedAmount > remaining + 0.001) { setError(`El monto excede el saldo restante (${remaining.toFixed(2)} ${debt.currency}).`); return; }
    if (!selectedAccount) {
      setError(isCobrar ? 'Selecciona la cuenta de depósito.' : 'Selecciona el medio de pago.');
      return;
    }

    let actualAmount = parsedAmount;
    if (isMultiCurrency) {
      const parsedAlt = parseFloat(altCurrencyAmount);
      if (isNaN(parsedAlt) || parsedAlt <= 0) {
        setError(`Ingresa el monto en ${selectedAccount.currency}.`);
        return;
      }
      actualAmount = parsedAlt;
    }

    const needsLotRate = isCobrar && selectedAccount.currency === lotCurrency && !debtHasBaseConversion;
    if (needsLotRate) {
      const parsedRate = parseFloat(lotExchangeRate);
      if (!Number.isFinite(parsedRate) || parsedRate <= 0) {
        setError(`Ingresa la tasa ${lotCurrency}/${baseCurrency} vigente para este cobro.`);
        return;
      }
    }

    const instrumentId = getInstrumentIdFromMethod(paymentMethod);

    setSaving(true);
    try {
      const concept = (pendingAnchorLabel ? ' ' + pendingAnchorLabel : '') + ': ' + debtName(debt);
      await registerDebtPayment(db, {
        debtId: debt.id, groupTarget: debt.groupTarget, accountId: selectedAccount.id, instrumentId,
        debtAmount: parsedAmount, accountAmount: actualAmount, lotExchangeRate, date, note,
        anchorId: pendingAnchor?.id ?? null,
        description: (isCobrar ? 'Cobro' : 'Pago') + concept + (note.trim() ? ' — ' + note.trim() : ''),
      });

      onSaved?.();
      onClose();
    } catch (err) {
      console.error('Error registering payment:', err);
      setError(err.message || 'Error al registrar. Intenta de nuevo.');
    } finally {
      setSaving(false);
    }
  };

  const sheetTitle = isCobrar ? 'Registrar cobro' : 'Registrar pago';

  return (
    <FormSheet title={sheetTitle} onClose={onClose}>
      <form onSubmit={handleSubmit} className="space-y-4" id="debt-payment-form">
        {collectionPicker}

        {/* Debt summary */}
        <div className="border border-[rgba(26,26,26,0.16)] p-3 space-y-1">
          <p className="font-mono text-[9px] font-[700] uppercase tracking-[0.14em] text-noria-text/60">
            {isCobrar ? 'Deuda por cobrar' : 'Deuda por pagar'}
          </p>
          <p className="text-[14px] font-[600] text-noria-text">{debtName(debt)}</p>
          <div className="font-mono text-[11px] text-noria-muted flex gap-3">
            <span>Total: <CurrencyAmount amount={debt.totalAmount || debt.amount || 0} currencyCode={debt.currency} /></span>
            <span>Restante: <CurrencyAmount amount={remaining} currencyCode={debt.currency} /></span>
          </div>
        </div>

        {/* Pending anchor chip */}
        {pendingAnchor && (
          <div className="border border-[rgba(26,26,26,0.24)] bg-[rgba(26,26,26,0.04)] px-3 py-2 space-y-0.5">
            <p className="font-mono text-[9px] font-[700] uppercase tracking-[0.14em] text-noria-text/50">
              {isCobrar ? 'Cobro pendiente' : 'Cuota pendiente'}
            </p>
            <div className="flex items-baseline justify-between">
              <span className="font-mono text-[12px] font-[700] text-noria-text">{pendingAnchorLabel}</span>
              <CurrencyAmount 
                amount={pendingAnchor.amount} 
                currencyCode={debt.currency} 
                className="font-mono text-[12px] font-[600] text-noria-text" 
              />
            </div>
            {pendingAnchor.nextDueDate && (
              <p className="font-mono text-[10px] text-noria-muted">
                Vence: {new Date(pendingAnchor.nextDueDate).toLocaleDateString('es-VE', { day: '2-digit', month: 'short', year: 'numeric' })}
              </p>
            )}
          </div>
        )}

        <FormField label={`Monto (${debt.currency})`} htmlFor="payment-amount">
          <NumberInput
            id="payment-amount"
            step={1 / 10 ** getCurrencyDecimals(debt.currency, dbCurrencies)}
            inputMode="decimal"
            value={amount}
            onChange={e => setAmount(e.target.value)}
            placeholder="0.00"
            required
            autoFocus
          />
        </FormField>

        {/* Payment method / deposit account selector */}
        <PaymentMethodSelector
          value={paymentMethod}
          onChange={e => { setPaymentMethod(e.target.value); setAltCurrencyAmount(''); }}
          isCobrar={isCobrar}
          activeAccounts={activeAccounts}
          institutions={institutions}
          instruments={instruments}
          required={true}
        />

        {/* Multi-currency: implicit rate */}
        {isMultiCurrency && (
          <div className="space-y-2 animate-fade-in">
            <FormField label={`Monto en ${selectedAccount.currency}`} htmlFor="payment-alt-amount">
              <NumberInput
                id="payment-alt-amount"
                step={1 / 10 ** getCurrencyDecimals(selectedAccount.currency, dbCurrencies)}
                inputMode="decimal"
                value={altCurrencyAmount}
                onChange={e => setAltCurrencyAmount(e.target.value)}
                placeholder="0.00"
                required
              />
            </FormField>
            {altCurrencyAmount && amount && (
              <div className="font-mono text-[10px] text-noria-muted uppercase tracking-[0.08em] pl-1">
                Tasa efectiva: {(parseFloat(altCurrencyAmount) / parseFloat(amount)).toFixed(4)} {selectedAccount.currency}/{debt.currency}
              </div>
            )}
          </div>
        )}

        {isCobrar && selectedAccount?.currency === lotCurrency && !debtHasBaseConversion && (
          <FormField label={`Tasa ${lotCurrency}/${baseCurrency}`} htmlFor="payment-lot-rate" hint={`${lotCurrency} por cada ${baseCurrency} en la fecha del cobro`}>
            <NumberInput
              id="payment-lot-rate"
              step="any"
              inputMode="decimal"
              value={lotExchangeRate}
              onChange={e => setLotExchangeRate(e.target.value)}
              placeholder="0.00"
              required
            />
          </FormField>
        )}

        <FormField label="Fecha" htmlFor="payment-date">
          <DateInput id="payment-date" value={date} onChange={e => setDate(e.target.value)} required />
        </FormField>

        <FormField label="Nota" htmlFor="payment-note" hint="Opcional">
          <TextInput
            id="payment-note"
            value={note}
            onChange={e => setNote(e.target.value)}
            placeholder="Ej. Transferencia Zinli, pago parcial"
          />
        </FormField>

        {/* Settle switch */}
        {remaining > 0 && (
          <div className="flex items-center justify-between py-2 border-t border-b border-[rgba(26,26,26,0.16)]">
            <span className="font-mono text-[10px] font-[700] uppercase tracking-[0.1em] text-noria-text/60">
              Saldar deuda completamente
            </span>
            <button
              type="button"
              onClick={() => setSettleDebt(value => {
                const next = !value;
                if (next) setAmount(remaining.toFixed(getCurrencyDecimals(debt.currency, dbCurrencies)));
                return next;
              })}
              className="w-10 h-5 border border-[#1A1A1A] relative flex items-center focus:outline-none"
              style={{ background: 'transparent' }}
            >
              <span
                className="absolute w-2 h-full transition-all duration-150"
                style={{
                  left: settleDebt ? '60%' : '10%',
                  background: settleDebt ? '#647C78' : '#1A1A1A',
                }}
              />
            </button>
          </div>
        )}

        {error && <p className="text-[12px] font-[500] text-[#9F2F2D]">{error}</p>}

        <FormActions
          primaryLabel={saving ? 'Registrando...' : (isCobrar ? 'Registrar Cobro' : 'Registrar Pago')}
        />
      </form>
    </FormSheet>
  );
}
