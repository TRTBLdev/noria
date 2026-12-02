import React, { useState } from 'react';
import { db } from '../db/db.js';
import { THIRD_PARTY_CURRENCIES } from '../db/thirdPartyExpenses.js';
import { getManualBaseAmount, getManualExchangeRate, getManualRateQuote } from '../utils/currency.js';
import { getCurrencyDecimals } from '../utils/moneyAllocation.js';
import { FormField, NumberInput, SegmentedChoice, SelectInput, TextInput } from './FormSystem.jsx';

export function ThirdPartyPicker({
  id,
  label,
  inputValue,
  selectedId,
  thirdParties,
  onChange,
  required = false,
  hint,
  allowCreate = true,
}) {
  const [creating, setCreating] = useState(false);
  const normalized = inputValue.trim().toLocaleLowerCase('es');
  const exactMatch = thirdParties.find(item => item.name.trim().toLocaleLowerCase('es') === normalized);
  const canCreate = allowCreate && normalized && !exactMatch && !selectedId;

  const handleCreate = async () => {
    if (!canCreate || creating) return;
    setCreating(true);
    try {
      const duplicate = await db.third_parties.filter(item => (
        item.name.trim().toLocaleLowerCase('es') === normalized
      )).first();
      const personId = duplicate?.id || await db.third_parties.add({ name: inputValue.trim() });
      onChange(inputValue.trim(), String(personId));
    } finally {
      setCreating(false);
    }
  };

  return (
    <FormField label={label} htmlFor={id} hint={hint}>
      <TextInput
        id={id}
        list={`${id}-catalog`}
        value={inputValue}
        onChange={event => {
          const value = event.target.value;
          const match = thirdParties.find(item => item.name.trim().toLocaleLowerCase('es') === value.trim().toLocaleLowerCase('es'));
          onChange(value, match ? String(match.id) : '');
        }}
        required={required}
        autoComplete="off"
      />
      <datalist id={`${id}-catalog`}>
        {thirdParties.map(person => <option key={person.id} value={person.name} />)}
      </datalist>
      {canCreate && (
        <button
          type="button"
          onClick={handleCreate}
          disabled={creating}
          className="mt-2 border border-[#647C78] px-2 py-1.5 font-mono text-[9px] font-bold uppercase tracking-[0.08em] text-[#647C78] disabled:opacity-40"
        >
          {creating ? 'Creando…' : `Crear tercero “${inputValue.trim()}”`}
        </button>
      )}
    </FormField>
  );
}


export function PaymentOriginChoice({ value, onChange }) {
  return (
    <SegmentedChoice label="Origen del pago" value={value} onChange={onChange} options={[
      { value: 'OWN', label: 'Cuenta propia' },
      { value: 'THIRD_PARTY', label: 'Pagado por un tercero' },
    ]} />
  );
}

export default function ThirdPartyPaymentFields({ id, value, onChange, thirdParties, baseCurrency, needsEquivalent, amount, currencies = [], children }) {
  const byRate = value.conversionMode === 'RATE';
  const { units, per } = getManualRateQuote(value.currency, baseCurrency);
  const conversion = { amount, payment: value, baseCurrency, currencies };
  const equivalent = byRate ? getManualBaseAmount(conversion) : value.equivalent;
  const derivedRate = !byRate && needsEquivalent ? getManualExchangeRate(conversion) : null;
  const rate = byRate ? value.rate : derivedRate === null ? '' : Number(derivedRate.toPrecision(10));
  const equivalentStep = String(1 / (10 ** getCurrencyDecimals(baseCurrency, currencies)));
  return (
    <div className="space-y-3">
      <ThirdPartyPicker id={id + '-payer'} label="Quién pagó" required thirdParties={thirdParties}
        inputValue={value.name} selectedId={value.id}
        onChange={(name, payerId) => onChange({ ...value, name, id: payerId })} />
      <FormField label="Moneda del pago" htmlFor={id + '-currency'}>
        <SelectInput id={id + '-currency'} value={value.currency} required
          onChange={event => onChange({ ...value, currency: event.target.value, equivalent: '', rate: '' })}>
          <option value="" disabled>Selecciona…</option>
          {THIRD_PARTY_CURRENCIES.map(code => <option key={code} value={code}>{code}</option>)}
        </SelectInput>
      </FormField>
      {children}
      {needsEquivalent && (
        <div className="grid grid-cols-2 items-end gap-3">
          <FormField label={`Equivalente en ${baseCurrency}`} htmlFor={id + '-equivalent'} className="min-w-0">
            <NumberInput id={id + '-equivalent'} min={equivalentStep} step={equivalentStep} inputMode="decimal"
              required={!byRate} value={equivalent ?? ''}
              onChange={event => onChange({ ...value, conversionMode: 'AMOUNT', equivalent: event.target.value, rate: '' })} />
          </FormField>
          <FormField label={`${units} por 1 ${per}`} htmlFor={id + '-rate'} className="min-w-0">
            <NumberInput id={id + '-rate'} min="0" step="any" inputMode="decimal"
              required={byRate} value={rate ?? ''}
              onChange={event => onChange({ ...value, conversionMode: 'RATE', rate: event.target.value, equivalent: '' })} />
          </FormField>
        </div>
      )}
    </div>
  );
}

export const emptyThirdPartyPayment = { name: '', id: '', currency: '', equivalent: '', conversionMode: 'AMOUNT', rate: '' };
