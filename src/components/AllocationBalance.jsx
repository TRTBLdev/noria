import React from 'react';
import CurrencyAmount from './CurrencyAmount.jsx';

export default function AllocationBalance({ assigned, total, remaining, overage, currency }) {
  const progress = total > 0 ? Math.min(100, assigned / total * 100) : 0;
  const color = overage > 0 ? 'bg-[#9F2F2D]' : 'bg-[#647C78]';

  return (
    <div className="space-y-2 border border-[#1A1A1A]/20 p-3 font-mono text-[10px]">
      <div aria-live="polite" className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <span>Asignado <CurrencyAmount amount={assigned} currencyCode={currency} /> / Total <CurrencyAmount amount={total} currencyCode={currency} /></span>
        <span>Falta <CurrencyAmount amount={remaining} currencyCode={currency} /></span>
        {overage > 0 && <span className="text-[#9F2F2D]">Sobra <CurrencyAmount amount={overage} currencyCode={currency} /></span>}
      </div>
      <div className="h-1 bg-[#1A1A1A]/10" aria-hidden="true">
        <div className={'h-full ' + color} style={{ width: progress + '%' }} />
      </div>
    </div>
  );
}
