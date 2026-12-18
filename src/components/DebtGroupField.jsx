import React from 'react';
import CurrencyAmount from './CurrencyAmount.jsx';
import { getDebtRemainingAmount } from '../utils/debtAllocation.js';
import { FormField, NoriaCheckbox, SelectInput, TextInput } from './FormSystem.jsx';
import { buildTopicDebtGroups, isActiveDebt, debtName } from '../utils/debtGrouping.js';

export default function DebtGroupField({ debts, personId, excludeId, value, onChange }) {
  const active = debts.filter(d => personId && d.thirdPartyId === Number(personId) && isActiveDebt(d));
  const groups = buildTopicDebtGroups(active);
  const candidates = active.filter(d => d.id !== excludeId && !d.topic?.trim());
  const { topic = '', creating = false, memberIds = [] } = value;
  const selected = groups.find(g => g.label.toLowerCase() === topic.toLowerCase());
  return <>
    <FormField label="Grupo" htmlFor="debt-topic-select">
      <SelectInput id="debt-topic-select" value={creating ? 'new' : selected?.key || ''}
        onChange={e => onChange({ creating: e.target.value === 'new', topic: groups.find(g => g.key === e.target.value)?.label || '' })}>
        <option value="">Individual (sin grupo)</option>
        {groups.map(g => <option key={g.key} value={g.key}>{g.label}</option>)}
        <option value="new">+ Crear grupo nuevo…</option>
      </SelectInput>
    </FormField>
    {creating && <>
      <FormField label="Nombre del grupo" htmlFor="debt-topic">
        <TextInput id="debt-topic" required value={topic} placeholder="Ej. Salud Mami…"
          onChange={e => onChange({ ...value, topic: e.target.value })} />
      </FormField>
      {candidates.length > 0 && <fieldset className="divide-y divide-[#1A1A1A]/15">
        <legend className="text-xs font-semibold">Incorporar otras deudas (opcional)</legend>
        {candidates.map(d => <label key={d.id} className="flex cursor-pointer items-center gap-2 py-2 text-xs">
          <NoriaCheckbox checked={memberIds.includes(d.id)} onChange={e => onChange({
            ...value, memberIds: e.target.checked ? [...memberIds, d.id] : memberIds.filter(id => id !== d.id)
          })} />
          <span className="min-w-0 flex-1 break-words">{debtName(d)}</span>
          <span className="shrink-0 font-mono text-[11px]">{d.type === 'COBRAR' ? '↗' : '↙'} <CurrencyAmount amount={getDebtRemainingAmount(d)} currencyCode={d.currency} /></span>
        </label>)}
      </fieldset>}
    </>}
  </>;
}
