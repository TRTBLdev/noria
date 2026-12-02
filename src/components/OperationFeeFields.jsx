import React, { useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { calculateOperationFee } from '../db/operationFees.js';
import { getCurrencyDecimals, roundMoney } from '../utils/moneyAllocation.js';
import CategorySelect from './CategorySelect.jsx';
import CurrencyAmount from './CurrencyAmount.jsx';
import { FormField, NumberInput } from './FormSystem.jsx';
import NoriaSwitch from './NoriaSwitch.jsx';

export const emptyFeeConfig = { automatic: true, manual: '', tagId: '' };

const hasExpenseTag = (tags, id) => tags.some(tag => tag.id === Number(id) && (tag.kind || 'EXPENSE') === 'EXPENSE');

export function selectedFeeConfig(value, rememberedTagId, tags) {
  if (hasExpenseTag(tags, value.tagId)) return value;
  return { ...value, tagId: hasExpenseTag(tags, rememberedTagId) ? Number(rememberedTagId) : '' };
}

export default function OperationFeeFields({ id, amount, currency, currencies, tariff, value, onChange, tags }) {
  const [expanded, setExpanded] = useState(false);
  if (!currency) return null;
  const decimals = getCurrencyDecimals(currency, currencies);
  const principal = roundMoney(Number(amount) || 0, decimals);
  const { automaticAmount, hasTariff, total } = calculateOperationFee(principal, tariff, value.automatic, value.manual, decimals);
  const needsCategory = total > 0 && !hasExpenseTag(tags, value.tagId);
  const open = expanded || needsCategory;
  const panelId = `${id}-details`;
  return (
    <section className="border-y border-[#1A1A1A]/15">
      <button type="button" aria-expanded={open} aria-controls={panelId} aria-disabled={needsCategory || undefined}
        onClick={() => { if (!needsCategory) setExpanded(!open); }}
        className="flex min-h-10 w-full items-center gap-2 py-2 text-left text-[11px] font-medium focus-visible:ring-2 focus-visible:ring-[#647C78]">
        <span className="min-w-0 flex-1 truncate">Comisión bancaria</span>
        <CurrencyAmount amount={total} currencyCode={currency} className="whitespace-nowrap font-mono tabular-nums" />
        {open ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
      </button>
      <div id={panelId} hidden={!open}>
        {open && <div className="space-y-3 pb-3">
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
              tags={tags} value={String(value.tagId || '')} onChange={tagId => {
                setExpanded(true);
                onChange({ ...value, tagId });
              }} />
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
        </div>}
      </div>
    </section>
  );
}
