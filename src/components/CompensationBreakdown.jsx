import React, { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { formatCurrency } from '../utils/format.js';

export default function CompensationBreakdown(props) {
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="mt-1">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded(open => !open)}
        className="flex items-center gap-1 py-1 text-[10px] text-noria-muted hover:text-noria-text"
      >
        <ChevronDown size={12} aria-hidden="true" className={expanded ? 'rotate-180' : ''} />
        {expanded ? 'Ocultar desglose del cruce' : 'Ver desglose del cruce'}
      </button>
      {expanded && <CompensationRows {...props} />}
    </div>
  );
}

export function CompensationRows({ groupId, currentDebtId, applications, debts, currencies }) {
  const byId = new Map(debts.map(debt => [debt.id, debt]));
  const rows = applications
    .filter(app => app.compensationGroupId === groupId)
    .map(app => {
      const debt = byId.get(app.targetId);
      return {
        id: app.id,
        debtId: app.targetId,
        description: debt?.description || 'Sin descripción',
        type: debt?.type,
        amount: Number(app.targetAmount),
        currency: app.targetCurrency || debt?.currency,
      };
    });
  const money = (amount, currency) => `${formatCurrency(amount, currency, currencies)} ${currency}`;

  return (
    <div className="my-2 space-y-3 border-l border-black/10 pl-2 text-[10px] text-noria-text">
      {['COBRAR', 'PAGAR', undefined].map(type => {
        const items = rows.filter(row => row.type === type);
        if (!items.length) return null;
        const totals = new Map();
        for (const { amount, currency } of items) {
          totals.set(currency, (totals.get(currency) || 0) + amount);
        }
        const title = type === 'COBRAR' ? 'Por cobrar' : type === 'PAGAR' ? 'Por pagar' : 'Deuda no disponible';
        return (
          <section key={title}>
            <h5 className="mb-1 font-semibold">{title} ({items.length})</h5>
            {items.map(row => (
              <div
                key={row.id}
                aria-current={row.debtId === currentDebtId || undefined}
                className="flex flex-wrap justify-between gap-x-2 px-1 py-0.5 aria-[current=true]:bg-black/5 aria-[current=true]:font-semibold"
              >
                <span className="min-w-0 flex-1 break-words">#{row.debtId} {row.description}</span>
                <span className="tabular-nums">{money(row.amount, row.currency)}</span>
              </div>
            ))}
            <div className="mt-1 border-t border-black/10 px-1 pt-1 font-semibold">
              {[...totals].map(([currency, amount]) => (
                <div key={currency} className="flex flex-wrap justify-between gap-x-2">
                  <span>Subtotal</span>
                  <span className="tabular-nums">{money(amount, currency)}</span>
                </div>
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}
