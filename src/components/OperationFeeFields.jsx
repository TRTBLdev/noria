import React from 'react';
import { calculateOperationFee } from '../db/operationFees.js';
import { getCurrencyDecimals, roundMoney } from '../utils/moneyAllocation.js';
import CategorySelect from './CategorySelect.jsx';
import CurrencyAmount from './CurrencyAmount.jsx';
import { FormField, NumberInput } from './FormSystem.jsx';
import NoriaSwitch from './NoriaSwitch.jsx';

export const emptyFeeConfig = { automatic: true, manual: '', tagId: '' };

export function selectedFeeConfig(value, rememberedTagId, tags) {
  if (value.tagId) return value;
  const remembered = tags.find(tag => tag.id === Number(rememberedTagId) && (tag.kind || 'EXPENSE') === 'EXPENSE');
  return { ...value, tagId: remembered?.id ?? '' };
}

export default function OperationFeeFields({ id, amount, currency, currencies, tariff, value, onChange, tags }) {
  if (!currency) return null;
  const decimals = getCurrencyDecimals(currency, currencies);
  const principal = roundMoney(Number(amount) || 0, decimals);
  const { automaticAmount, hasTariff, total } = calculateOperationFee(principal, tariff, value.automatic, value.manual, decimals);
  return (
    <section className="space-y-3 border-y border-[#1A1A1A]/15 py-3">
      {hasTariff && (
        <div className="flex items-center justify-between gap-3">
          <label htmlFor={id + '-automatic'} className="text-[11px] font-medium">
            Comisión automática · <CurrencyAmount amount={automaticAmount} currencyCode={currency} />
          </label>
          <NoriaSwitch id={id + '-automatic'} checked={value.automatic !== false}
            onChange={() => onChange({ ...value, automatic: value.automatic === false })} />
        </div>
      )}
      <FormField label={'Comisión adicional / manual (' + currency + ')'} htmlFor={id + '-manual'}>
        <NumberInput id={id + '-manual'} min="0" step={1 / 10 ** decimals} inputMode="decimal" value={value.manual ?? ''}
          onChange={event => onChange({ ...value, manual: event.target.value })} />
      </FormField>
      {total > 0 && (
        <CategorySelect id={id + '-category'} label="Categoría de la comisión" kind="EXPENSE" required
          tags={tags} value={String(value.tagId || '')} onChange={tagId => onChange({ ...value, tagId })} />
      )}
      <div aria-live="polite" className="space-y-1 font-mono text-[11px]">
        <div className="flex justify-between gap-2">
          <span>Total comisión</span><CurrencyAmount amount={total} currencyCode={currency} />
        </div>
        <div className="flex justify-between gap-2 font-semibold">
          <span>Débito total en cuenta origen</span>
          <CurrencyAmount amount={roundMoney(principal + total, decimals)} currencyCode={currency} />
        </div>
      </div>
    </section>
  );
}
