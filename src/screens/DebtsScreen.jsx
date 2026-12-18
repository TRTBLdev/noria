import { unlinkDebtCompensation } from '../db/debtCompensation.js';
import React, { useState, useMemo, useEffect } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db/db.js';
import Header from '../components/Header.jsx';
import BottomNav from '../components/BottomNav.jsx';
import FAB from '../components/FAB.jsx';
import DebtFormSheet from '../components/DebtFormSheet.jsx';
import DebtPaymentSheet from '../components/DebtPaymentSheet.jsx';
import TransactionApplicationSheet from '../components/TransactionApplicationSheet.jsx';
import DebtCompensationSheet from '../components/DebtCompensationSheet.jsx';
import CompensationBreakdown from '../components/CompensationBreakdown.jsx';
import MonthFilterBar, { getYearMonthKey } from '../components/MonthFilterBar.jsx';
import { getImplicitRate, unlinkTransactionApplication } from '../db/transactionApplications.js';
import { buildConsolidatedPartyCards, buildTopicDebtGroups, debtName, isActiveDebt } from '../utils/debtGrouping.js';
import { getCurrencySymbol } from '../utils/format.js';
import {
  Plus, ChevronDown, ChevronUp,
  Pencil, Trash2, Check, Link2, Unlink, ArrowLeftRight,
  Ban, RotateCcw
} from 'lucide-react';
import { CurrencyAmount } from '../components/CurrencyAmount.jsx';
import { FormSheet } from '../components/FormSystem.jsx';



export default function DebtsScreen() {
  // UI State
  const [viewMode, setViewMode] = useState('GROUPED'); // 'GROUPED' | 'TOPIC' | 'LIST'
  const [toggledCards, setToggledCards] = useState(() => new Set());
  const [selectedDebtId, setSelectedDebtId] = useState(null);
  const [showGroups, setShowGroups] = useState(true);
  const [showSettled, setShowSettled] = useState(false);
  const [showIndividuals, setShowIndividuals] = useState(true);
  const [showAddForm, setShowAddForm] = useState(false);
  const [editingDebt, setEditingDebt] = useState(null);
  const [payingDebt, setPayingDebt] = useState(null);
  const [linkingDebt, setLinkingDebt] = useState(null);
  const [compensatingData, setCompensatingData] = useState(null);
  const [selectedSettledMonth, setSelectedSettledMonth] = useState('');
  const [showAllSettledMonths, setShowAllSettledMonths] = useState(false);

  // Dexie Queries
  const debts = useLiveQuery(() => db.debts.toArray()) || [];
  const transactionApplications = useLiveQuery(() => db.transaction_applications.toArray()) || [];
  const thirdParties = useLiveQuery(() => db.third_parties.toArray()) || [];
  const accounts = useLiveQuery(() => db.accounts.toArray()) || [];
  const institutions = useLiveQuery(() => db.institutions.toArray()) || [];
  const tags = useLiveQuery(() => db.tags.toArray()) || [];
  const dbCurrencies = useLiveQuery(() => db.currencies.toArray()) || [];
  const baseCurrencyConfig = useLiveQuery(() => db.app_config.get('baseCurrency'));
  const lotCurrencyConfig = useLiveQuery(() => db.app_config.get('lotCurrency'));
  const anchors = useLiveQuery(() => db.anchors.toArray()) || [];
  const transactions = useLiveQuery(() => db.transactions.toArray()) || [];
  const instruments = useLiveQuery(() => db.instruments.toArray()) || [];

  const activeAccounts = accounts.filter(a => !a.isArchived);
  const baseCurrency = baseCurrencyConfig?.value || '';
  const lotCurrency = lotCurrencyConfig?.value || '';

  // Compute paidAmount for each debt from debt_payments
  const debtsWithPayments = useMemo(() => {
    return debts.map(debt => {
      const payments = transactionApplications
        .filter(application => application.targetType === 'DEBT' && application.targetId === debt.id && application.kind === 'DEBT_PAYMENT')
        .map(application => {
          const movement = application.transactionId != null
            ? transactions.find(transaction => transaction.id === application.transactionId)
            : null;
          return {
            id: application.id,
            transactionId: application.transactionId,
            date: movement?.date || application.createdAt,
            amountPaid: Number(application.targetAmount) || 0,
            currency: application.targetCurrency || debt.currency,
            paymentAmount: Number(application.sourceAmount) || null,
            paymentCurrency: application.sourceCurrency || null,
            implicitRate: getImplicitRate(application),
            rateSource: application.rateSource,
            note: application.note,
            transactionDescription: movement?.description || null,
            movement,
            isLegacy: application.isLegacy,
            compensationGroupId: application.compensationGroupId,
            incomeRemainderAction: application.incomeRemainderAction,
          };
        });
      const origins = transactionApplications
        .filter(application => application.targetType === 'DEBT' && application.targetId === debt.id && application.kind === 'DEBT_ORIGIN')
        .map(application => {
          const movement = application.transactionId != null
            ? transactions.find(transaction => transaction.id === application.transactionId)
            : null;
          return {
            id: application.id,
            transactionId: application.transactionId,
            date: movement?.date || application.createdAt,
            description: movement?.description || (debt.type === 'COBRAR' ? 'Gasto vinculado' : 'Ingreso vinculado'),
            targetAmount: Number(application.targetAmount) || 0,
            targetCurrency: application.targetCurrency || debt.currency,
            sourceAmount: Number(application.sourceAmount) || null,
            sourceCurrency: application.sourceCurrency || null,
            implicitRate: getImplicitRate(application),
            note: application.note,
            movement,
            isLegacy: application.isLegacy,
          };
        })
        .sort((a, b) => new Date(a.date) - new Date(b.date) || a.id - b.id);
      const paidAmount = payments.reduce((sum, payment) => sum + payment.amountPaid, 0);
      const totalAmount = debt.totalAmount || debt.amount || 0;
      const remaining = Math.max(0, totalAmount - paidAmount);
      const thirdParty = debt.thirdPartyId ? thirdParties.find(tp => tp.id === debt.thirdPartyId) : null;
      const debtAnchors = debt.isRecurring
        ? anchors.filter(a => a.debtId === debt.id).sort((a, b) => (a.installmentNumber || 0) - (b.installmentNumber || 0))
        : [];
      const initialMovement = transactions
        .filter(transaction => (
          transaction.debtId === debt.id
          && ['LOAN_PROCEEDS', 'LOAN_DISBURSEMENT'].includes(transaction.cashflowKind)
        ))
        .sort((a, b) => new Date(a.date) - new Date(b.date) || a.id - b.id)[0] || null;

      return {
        ...debt,
        description: debtName(debt),
        topic: debt.topic?.trim(),
        paidAmount,
        remaining,
        totalAmount,
        payments,
        origins,
        thirdParty,
        debtAnchors,
        initialMovement,
      };
    });
  }, [debts, transactionApplications, thirdParties, anchors, transactions]);

  const individuals = debtsWithPayments.filter(d => isActiveDebt(d) && !d.topic);
  const receipt = useLiveQuery(async () => {
    const debt = debts.find(d => d.id === selectedDebtId);
    return debt?.splitGroupId ? db.receipts.get(debt.receiptId || debt.splitGroupId) : null;
  }, [selectedDebtId, debts]);

  const partyCards = useMemo(
    () => buildConsolidatedPartyCards(debtsWithPayments),
    [debtsWithPayments]
  );

  const topicGroups = useMemo(
    () => buildTopicDebtGroups(debtsWithPayments),
    [debtsWithPayments]
  );

  // Split into sections
  const cobrar = useMemo(
    () => debtsWithPayments.filter(d => d.type === 'COBRAR' && !['SETTLED', 'WRITTEN_OFF'].includes(d.status)),
    [debtsWithPayments]
  );
  const pagar = useMemo(
    () => debtsWithPayments.filter(d => d.type === 'PAGAR' && !['SETTLED', 'WRITTEN_OFF'].includes(d.status)),
    [debtsWithPayments]
  );
  const unassignedActiveDebts = useMemo(
    () => [...cobrar, ...pagar].filter(d => d.thirdPartyId == null || d.thirdPartyId === ''),
    [cobrar, pagar]
  );

  const toggleCard = key => {
    setToggledCards(current => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const getEffectiveSettledDate = (d) => {
    if (d.writtenOffDate) return new Date(d.writtenOffDate);
    if (d.payments && d.payments.length > 0) {
      const maxPaymentTime = d.payments.reduce((max, p) => {
        const t = p.date ? new Date(p.date).getTime() : 0;
        return t > max ? t : max;
      }, 0);
      if (maxPaymentTime > 0) return new Date(maxPaymentTime);
    }
    if (d.settledDate) return new Date(d.settledDate);
    if (d.createdAt) return new Date(d.createdAt);
    return new Date();
  };

  const settled = useMemo(() => {
    return debtsWithPayments
      .filter(d => ['SETTLED', 'WRITTEN_OFF'].includes(d.status))
      .sort((a, b) => getEffectiveSettledDate(b).getTime() - getEffectiveSettledDate(a).getTime() || b.id - a.id);
  }, [debtsWithPayments]);

  const settledWithDates = useMemo(() => {
    return settled.map(debt => {
      const effectiveDate = getEffectiveSettledDate(debt);
      const monthKey = getYearMonthKey(effectiveDate);
      return { debt, effectiveDate, monthKey };
    });
  }, [settled]);

  const settledAvailableMonths = useMemo(() => {
    const monthsSet = new Set();
    settledWithDates.forEach(item => {
      if (item.monthKey) monthsSet.add(item.monthKey);
    });
    return Array.from(monthsSet).sort().reverse();
  }, [settledWithDates]);

  useEffect(() => {
    if (settledAvailableMonths.length > 0) {
      if (!selectedSettledMonth || !settledAvailableMonths.includes(selectedSettledMonth)) {
        setSelectedSettledMonth(settledAvailableMonths[0]);
      }
    } else {
      setSelectedSettledMonth('');
    }
  }, [settledAvailableMonths, selectedSettledMonth]);

  const displayedSettled = useMemo(() => {
    if (showAllSettledMonths) return settledWithDates.map(item => item.debt);
    if (!selectedSettledMonth) return [];
    return settledWithDates
      .filter(item => item.monthKey === selectedSettledMonth)
      .map(item => item.debt);
  }, [settledWithDates, selectedSettledMonth, showAllSettledMonths]);

  // Summary calculations
  const summary = useMemo(() => {
    const byCurrency = {};

    const addToCurrency = (currency, cobrarAmt, pagarAmt) => {
      if (!byCurrency[currency]) byCurrency[currency] = { cobrar: 0, pagar: 0 };
      byCurrency[currency].cobrar += cobrarAmt;
      byCurrency[currency].pagar += pagarAmt;
    };

    cobrar.forEach(d => addToCurrency(d.currency, d.remaining, 0));
    pagar.forEach(d => addToCurrency(d.currency, 0, d.remaining));

    // Find next due date across all active debts
    let nextDue = null;
    let nextDueDebt = null;
    [...cobrar, ...pagar].forEach(d => {
      // Check anchors for recurring debts
      if (d.isRecurring && d.debtAnchors.length > 0) {
        const pendingAnchors = d.debtAnchors.filter(a => a.status === 'PENDING');
        if (pendingAnchors.length > 0) {
          const anchorDate = new Date(pendingAnchors[0].nextDueDate);
          if (!nextDue || anchorDate < nextDue) {
            nextDue = anchorDate;
            nextDueDebt = d;
          }
        }
      } else if (d.dueDate) {
        const dueDate = new Date(d.dueDate);
        if (!nextDue || dueDate < nextDue) {
          nextDue = dueDate;
          nextDueDebt = d;
        }
      }
    });

    const totalActive = cobrar.length + pagar.length;

    return { byCurrency, nextDue, nextDueDebt, totalActive };
  }, [cobrar, pagar]);

  // Helpers
  const getDebtStatusBadge = (debt) => {
    if (debt.status === 'WRITTEN_OFF') {
      return debt.type === 'COBRAR'
        ? { label: 'INCOBRABLE', color: '#9F2F2D' }
        : { label: 'CONDONADA', color: '#647C78' };
    }
    if (debt.status === 'SETTLED') return { label: 'SALDADA', color: '#4F8F58' };
    if (debt.remaining <= 0) return { label: 'SALDADA', color: '#4F8F58' };

    if (debt.dueDate || (debt.isRecurring && debt.debtAnchors.length > 0)) {
      const now = new Date();
      let checkDate = debt.dueDate ? new Date(debt.dueDate) : null;

      if (debt.isRecurring && debt.debtAnchors.length > 0) {
        const pending = debt.debtAnchors.find(a => a.status === 'PENDING');
        if (pending) checkDate = new Date(pending.nextDueDate);
      }

      if (checkDate) {
        const diffDays = Math.floor((checkDate - now) / (1000 * 60 * 60 * 24));
        if (diffDays < 0) return { label: 'VENCIDA', color: '#9F2F2D' };
        if (diffDays <= 3) return { label: 'PRÓXIMA', color: '#C58A14' };
      }
    }

    if (debt.paidAmount > 0) return { label: 'PARCIAL', color: '#647C78' };
    return { label: 'ACTIVA', color: '#1A1A1A' };
  };

  const handleWriteOffDebt = async (debt) => {
    const isCobrar = debt.type === 'COBRAR';
    const confirmMsg = isCobrar
      ? `¿Dar por incobrable la deuda "${debt.description}"?\n\nSu saldo restante se considerará incobrable y se archivará en la sección de Saldadas.`
      : `¿Marcar como condonada la deuda "${debt.description}"?\n\nSu saldo restante se considerará perdonado/condonado y se archivará en la sección de Saldadas.`;
    if (!window.confirm(confirmMsg)) return;

    try {
      await db.transaction('rw', [db.debts, db.anchors], async () => {
        await db.debts.update(debt.id, {
          status: 'WRITTEN_OFF',
          writtenOffDate: new Date(),
          previousStatus: debt.status,
        });
        if (debt.isRecurring) {
          const pendingAnchors = await db.anchors.where('debtId').equals(debt.id).filter(a => a.status === 'PENDING').toArray();
          for (const anchor of pendingAnchors) {
            await db.anchors.update(anchor.id, { status: 'CANCELLED' });
          }
        }
      });
    } catch (err) {
      console.error('Error al dar de baja la deuda:', err);
      alert('Ocurrió un error al actualizar la deuda.');
    }
  };

  const handleReopenDebt = async (debt) => {
    if (!window.confirm(`¿Reabrir la deuda "${debt.description}"?\n\nVolverá a estar activa con su saldo restante.`)) return;

    try {
      await db.transaction('rw', [db.debts, db.anchors], async () => {
        const newStatus = debt.remaining <= 0.001 ? 'SETTLED' : 'ACTIVE';
        await db.debts.update(debt.id, {
          status: newStatus,
          writtenOffDate: null,
        });
        if (debt.isRecurring) {
          const cancelledAnchors = await db.anchors.where('debtId').equals(debt.id).filter(a => a.status === 'CANCELLED').toArray();
          for (const anchor of cancelledAnchors) {
            await db.anchors.update(anchor.id, { status: 'PENDING' });
          }
        }
      });
    } catch (err) {
      console.error('Error al reabrir la deuda:', err);
      alert('Ocurrió un error al reabrir la deuda.');
    }
  };

  const handleDeleteDebt = async (debtId, name) => {
    const linkedTransactions = await db.transactions.filter(t => t.debtId === debtId).count();
    const linkedPayments = await db.transaction_applications
      .where('[targetType+targetId]').equals(['DEBT', debtId]).count();
    if (linkedTransactions > 0 || linkedPayments > 0) {
      alert('Esta deuda tiene movimientos financieros. Para proteger saldos y lotes, no puede eliminarse directamente. Puedes marcarla como saldada o corregir sus pagos.');
      return;
    }
    const confirmed = window.confirm(
      `¿Eliminar la deuda "${name}" y sus cuotas pendientes?`
    );
    if (!confirmed) return;

    try {
      await db.transaction('rw', [db.debts, db.anchors], async () => {
        const current = await db.debts.get(debtId);
        if (current?.hasExpenseOrigins) throw new Error('Desvincula primero los gastos de esta deuda.');
        if (current?.generatedFromIncomeRemainder) throw new Error('Desvincula primero el ingreso que originó el saldo a favor.');
        if (current?.generatedFromThirdPartyExpense) throw new Error('Elimina la deuda desde su gasto o ticket.');
        await db.anchors.filter(a => a.debtId === debtId).delete();
        await db.debts.delete(debtId);
      });

      setSelectedDebtId(null);
    } catch (err) {
      console.error('Error deleting debt:', err);
    }
  };

  const formatDate = (dateVal) => {
    if (!dateVal) return '—';
    const d = new Date(dateVal);
    return d.toLocaleDateString('es-ES', { day: '2-digit', month: 'short', year: 'numeric' }).toUpperCase();
  };

  const formatRate = value => Number(value).toLocaleString('es-VE', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 6,
  });

  const getMovementAccountLabel = movement => {
    const account = accounts.find(item => item.id === movement?.accountId);
    if (!account) return 'Cuenta no disponible';

    const institution = institutions.find(item => item.id === account.institutionId);
    const accountLabel = institution && institution.name.toLowerCase() !== account.name.toLowerCase()
      ? `${institution.name} · ${account.name}`
      : account.name;
    const instrument = movement.instrumentId
      ? instruments.find(item => item.id === movement.instrumentId)
      : null;

    return instrument ? `${accountLabel} (${instrument.alias || instrument.type})` : accountLabel;
  };

  // ── Render: Debt Row (opens modal on click) ──
  const renderDebtRow = (debt, { nested = false, compact = false } = {}) => {
    const badge = getDebtStatusBadge(debt);
    const isSplit = !!debt.splitGroupId;
    const nextPendingAnchor = debt.isRecurring
      ? debt.debtAnchors.find(anchor => anchor.status === 'PENDING')
      : null;
    const latestPaymentDate = debt.payments.reduce((latest, payment) => (
      !latest || new Date(payment.date) > new Date(latest) ? payment.date : latest
    ), null);
    const deadline = debt.status === 'WRITTEN_OFF'
      ? { label: debt.type === 'COBRAR' ? 'Incobrable' : 'Condonada', date: debt.writtenOffDate }
      : debt.status === 'SETTLED'
        ? { label: 'Saldada', date: latestPaymentDate || debt.settledDate }
        : nextPendingAnchor
          ? { label: 'Próxima cuota', date: nextPendingAnchor.nextDueDate }
          : { label: 'Vence', date: debt.dueDate };

    return (
      <button
        key={debt.id}
        type="button"
        onClick={() => setSelectedDebtId(debt.id)}
        className={`w-full text-left transition-colors hover:bg-[#1A1A1A]/[0.03] focus-visible:outline ${
          nested ? 'bg-transparent' : 'border border-[#1A1A1A] bg-transparent'
        } ${compact ? 'px-4 py-2.5' : 'p-4'}`}
        id={`debt-${debt.id}`}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
              <p className={`${compact ? 'text-[13px]' : 'text-[14px]'} font-[600] text-noria-text truncate`}>
                {debt.description}
              </p>
              {debt.topic && viewMode !== 'TOPIC' && (
                <span className="border border-[#1A1A1A]/40 px-1.5 py-0.5 font-mono text-[8px] font-[700] uppercase tracking-[0.08em] text-noria-text/70 shrink-0">
                  {debt.topic}
                </span>
              )}
              {isSplit && (
                <span className="border border-[#1A1A1A] px-1.5 py-0.5 font-mono text-[8px] font-[700] uppercase tracking-[0.1em] text-noria-text">
                  SPLIT
                </span>
              )}
            </div>
            {!compact ? (
              <>
                <div className="mt-1 font-mono text-[10px] uppercase tracking-[0.1em] text-noria-muted flex flex-wrap gap-x-3 gap-y-0.5">
                  {debt.thirdParty && <span>{debt.thirdParty.name}</span>}
                  {debt.generatedFromThirdPartyExpense && <span>Generada por gasto</span>}
                  {debt.isRecurring && (
                    <span>
                      {debt.debtAnchors.filter(a => a.status === 'PAID').length}/{debt.numberOfInstallments || debt.debtAnchors.length} cuotas
                    </span>
                  )}
                </div>
                <div className="mt-1 font-mono text-[9px] uppercase tracking-[0.08em] text-noria-muted flex flex-wrap gap-x-3 gap-y-0.5">
                  <span>Creada: {formatDate(debt.createdAt)}</span>
                  <span>
                    {deadline.date
                      ? `${deadline.label}: ${formatDate(deadline.date)}`
                      : deadline.label === 'Saldada' ? 'Saldada' : 'Sin vencimiento'}
                  </span>
                </div>
              </>
            ) : (
              <div className="mt-0.5 font-mono text-[9px] uppercase tracking-[0.08em] text-noria-muted flex items-center gap-2">
                <span style={{ color: debt.type === 'COBRAR' ? '#4F8F58' : '#9F2F2D' }}>
                  {debt.type === 'COBRAR' ? '↗ Cobrar' : '↙ Pagar'}
                </span>
                <span>·</span>
                <span>{formatDate(debt.createdAt)}</span>
                {viewMode === 'TOPIC' && !debt.topic && <span>{debt.thirdParty?.name}</span>}
              </div>
            )}
          </div>

          <div className="flex flex-col items-end gap-1 shrink-0">
            <CurrencyAmount
              amount={debt.remaining}
              currencyCode={debt.currency}
              className={`${compact ? 'text-[13px]' : 'text-[15px]'} font-[700] text-noria-text tabular-nums`}
            />
            <span
              className="border px-1.5 py-0.5 font-mono text-[8px] font-[700] uppercase tracking-[0.1em]"
              style={{ borderColor: badge.color, color: badge.color }}
            >
              {badge.label}
            </span>
          </div>
        </div>
      </button>
    );
  };

  const selectedDebt = useMemo(
    () => debtsWithPayments.find(d => d.id === selectedDebtId) || null,
    [debtsWithPayments, selectedDebtId]
  );

  const renderDebtDetailModal = () => {
    if (!selectedDebt) return null;
    const debt = selectedDebt;
    const badge = getDebtStatusBadge(debt);
    const pct = debt.totalAmount > 0 ? Math.min(100, (debt.paidAmount / debt.totalAmount) * 100) : 0;
    const filledBlocks = Math.round(pct / 10);
    const partyCobrar = debt.thirdPartyId ? debtsWithPayments.filter(d => d.thirdPartyId === debt.thirdPartyId && d.type === 'COBRAR' && isActiveDebt(d)) : [];
    const partyPagar = debt.thirdPartyId ? debtsWithPayments.filter(d => d.thirdPartyId === debt.thirdPartyId && d.type === 'PAGAR' && isActiveDebt(d)) : [];
    const hasOpposing = debt.thirdPartyId && !['SETTLED', 'WRITTEN_OFF'].includes(debt.status) && (debt.type === 'COBRAR' ? partyPagar.length > 0 : partyCobrar.length > 0);
    const group = topicGroups.find(item => item.debts.includes(debt));
    const groupCross = group && groupCompensation(group, debt.currency);
    const initialMovement = debt.initialMovement;
    const movementBaseAmount = Number(initialMovement?.baseAmount);
    const hasBaseEquivalent = Number.isFinite(movementBaseAmount)
      && movementBaseAmount > 0
      && !!(initialMovement?.baseCurrency || baseCurrency);
    const initialLotRate = initialMovement?.currency === lotCurrency && hasBaseEquivalent
      ? Number(initialMovement.amount) / movementBaseAmount
      : null;

    return (
      <FormSheet
        title={debt.description}
        onClose={() => setSelectedDebtId(null)}
      >
        <div className="space-y-5">
          {/* Top utility bar: Volver + icon actions (Editar / Eliminar) */}
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-[rgba(26,26,26,0.16)]">
            <button
              type="button"
              onClick={() => setSelectedDebtId(null)}
              className="font-mono text-[10px] font-[700] uppercase tracking-[0.1em] text-noria-muted hover:text-noria-text focus:outline-none"
            >
              ← Volver
            </button>
            <div className="flex items-center gap-1">
              {!['SETTLED', 'WRITTEN_OFF'].includes(debt.status) && (
                <button
                  type="button"
                  onClick={() => setEditingDebt(debt)}
                  className="w-8 h-8 flex items-center justify-center text-noria-muted hover:text-noria-text focus:outline-none"
                  title="Editar deuda"
                  aria-label="Editar deuda"
                >
                  <Pencil size={15} strokeWidth={1.8} />
                </button>
              )}
              {!['SETTLED', 'WRITTEN_OFF'].includes(debt.status)
                && !debt.generatedFromThirdPartyExpense
                && !debt.generatedFromIncomeRemainder
                && !debt.hasExpenseOrigins && (
                <button
                  type="button"
                  onClick={() => handleDeleteDebt(debt.id, debt.description)}
                  className="w-8 h-8 flex items-center justify-center text-noria-muted hover:text-[#9F2F2D] focus:outline-none"
                  title="Eliminar deuda"
                  aria-label="Eliminar deuda"
                >
                  <Trash2 size={15} strokeWidth={1.8} />
                </button>
              )}
            </div>
          </div>

          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span
                className="border px-1.5 py-0.5 font-mono text-[8px] font-[700] uppercase tracking-[0.1em]"
                style={{ borderColor: badge.color, color: badge.color }}
              >
                {badge.label}
              </span>
              {debt.topic && (
                <span className="border border-[#1A1A1A]/35 px-1.5 py-0.5 font-mono text-[8px] font-[700] uppercase tracking-[0.08em] text-noria-text/70">
                  {debt.topic}
                </span>
              )}
            </div>
            <CurrencyAmount amount={debt.remaining} currencyCode={debt.currency} className="text-[18px] font-[700] text-noria-text tabular-nums" />
          </div>

          {/* Debt metadata (clean borderless grid) */}
          <div className="space-y-2">
            <p className="font-mono text-[10px] font-[700] text-noria-text/60 uppercase tracking-[0.14em]">Datos de la deuda</p>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-3 py-2 border-y border-[rgba(26,26,26,0.16)] font-mono text-[10px]">
              <div>
                <dt className="uppercase tracking-[0.08em] text-noria-muted">Tipo</dt>
                <dd className="mt-0.5 text-[11px] font-[600] text-noria-text">{debt.type === 'COBRAR' ? 'Por cobrar' : 'Por pagar'}</dd>
              </div>
              <div>
                <dt className="uppercase tracking-[0.08em] text-noria-muted">Moneda</dt>
                <dd className="mt-0.5 text-[11px] font-[600] text-noria-text">{debt.currency}</dd>
              </div>
              <div>
                <dt className="uppercase tracking-[0.08em] text-noria-muted">Monto original</dt>
                <dd className="mt-0.5 text-[11px] font-[600] text-noria-text"><CurrencyAmount amount={debt.totalAmount} currencyCode={debt.currency} /></dd>
              </div>
              <div>
                <dt className="uppercase tracking-[0.08em] text-noria-muted">{debt.type === 'COBRAR' ? 'Cobrado' : 'Pagado'}</dt>
                <dd className="mt-0.5 text-[11px] font-[600] text-noria-text"><CurrencyAmount amount={debt.paidAmount} currencyCode={debt.currency} /></dd>
              </div>
              <div>
                <dt className="uppercase tracking-[0.08em] text-noria-muted">Saldo restante</dt>
                <dd className="mt-0.5 text-[11px] font-[600] text-noria-text"><CurrencyAmount amount={debt.remaining} currencyCode={debt.currency} /></dd>
              </div>
              <div>
                <dt className="uppercase tracking-[0.08em] text-noria-muted">Tercero</dt>
                <dd className="mt-0.5 text-[11px] font-[600] text-noria-text">{debt.thirdParty?.name || 'Sin tercero'}</dd>
              </div>
              {debt.status === 'WRITTEN_OFF' && (
                <div className="col-span-2">
                  <dt className="uppercase tracking-[0.08em] text-noria-muted">
                    {debt.type === 'COBRAR' ? 'Fecha de incobrabilidad' : 'Fecha de condonación'}
                  </dt>
                  <dd className="mt-0.5 text-[11px] font-[600] text-noria-text">{formatDate(debt.writtenOffDate)}</dd>
                </div>
              )}
              <div className="col-span-2">
                <dt className="uppercase tracking-[0.08em] text-noria-muted">Modalidad</dt>
                <dd className="mt-0.5 text-[11px] font-[600] text-noria-text">
                  {debt.isRecurring
                    ? `${debt.numberOfInstallments || debt.debtAnchors.length} cuotas`
                    : 'Pago único'}
                </dd>
              </div>
              {debt.topic && (
                <div className="col-span-2">
                  <dt className="uppercase tracking-[0.08em] text-noria-muted">Grupo de deudas</dt>
                  <dd className="mt-0.5 text-[11px] font-[600] text-noria-text">{debt.topic}</dd>
                </div>
              )}
            </dl>
          </div>

          {debt.splitGroupId && <section className="space-y-1 text-xs">
            <h4 className="font-semibold">Recibo · {receipt?.description || debt.description}</h4>
            {receipt && <p>{formatDate(receipt.date)} · Total <CurrencyAmount amount={receipt.paymentTotal} currencyCode={receipt.paymentCurrency} /></p>}
            {transactions.filter(t => t.splitGroupId === debt.splitGroupId && t.type === 'OUT' && !t.isOperationFee)
              .map(t => <div key={t.id} className="flex justify-between gap-2">
                <span>{t.beneficiaryThirdPartyId ? thirdParties.find(p => p.id === t.beneficiaryThirdPartyId)?.name : 'Tu parte'} · {t.description}</span>
                <CurrencyAmount amount={t.amount} currencyCode={t.currency} />
              </div>)}
            {debtsWithPayments.filter(d => d.splitGroupId === debt.splitGroupId).map(d =>
              <p key={d.id}>{d.thirdParty?.name} · Pendiente <CurrencyAmount amount={d.remaining} currencyCode={d.currency} /></p>)}
          </section>}
          {/* Origin transactions / initial financial movement */}
          <div className="space-y-2">
            <p className="font-mono text-[10px] font-[700] text-noria-text/60 uppercase tracking-[0.14em]">
              {debt.origins?.length > 0 ? `Transacciones de origen (${debt.origins.length})` : 'Movimiento inicial'}
            </p>
            {debt.origins?.length > 0 ? (
              <div className="border border-[rgba(26,26,26,0.16)] divide-y divide-[rgba(26,26,26,0.12)]">
                {debt.origins.map(origin => {
                  const isCross = origin.sourceCurrency && origin.sourceCurrency !== origin.targetCurrency;
                  return (
                    <div key={origin.id} className="p-3 space-y-1 font-mono text-[10px]">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-[11px] font-[600] text-noria-text truncate">{origin.description}</p>
                          <p className="text-noria-muted truncate">
                            {formatDate(origin.date)}
                            {origin.movement ? ` · ${getMovementAccountLabel(origin.movement)}` : ''}
                          </p>
                        </div>
                        <CurrencyAmount
                          amount={origin.targetAmount}
                          currencyCode={origin.targetCurrency}
                          className="text-[11px] font-[700] text-noria-text tabular-nums shrink-0"
                        />
                      </div>
                      {isCross && origin.sourceAmount != null && (
                        <p className="text-[9px] text-noria-muted">
                          Movimiento: <CurrencyAmount amount={origin.sourceAmount} currencyCode={origin.sourceCurrency} />
                          {Number.isFinite(Number(origin.implicitRate)) && Number(origin.implicitRate) > 0
                            ? ` · Tasa: ${formatRate(origin.implicitRate)}`
                            : ''}
                        </p>
                      )}
                      {!origin.isLegacy && origin.transactionId != null && (
                        <button
                          type="button"
                          onClick={async () => {
                            if (!confirm('¿Desvincular esta transacción de origen de la deuda?')) return;
                            try {
                              await unlinkTransactionApplication(db, origin.transactionId, { applicationId: origin.id });
                            } catch (unlinkError) {
                              alert(unlinkError.message || 'No se pudo desvincular.');
                            }
                          }}
                          className="mt-1 flex items-center gap-1 font-mono text-[8px] uppercase text-[#9F2F2D]"
                        >
                          <Unlink size={10} /> Desvincular origen
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : initialMovement ? (
              <div className="border border-[rgba(26,26,26,0.16)] p-3 space-y-2">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-mono text-[10px] font-[700] uppercase tracking-[0.08em] text-noria-text">
                      {initialMovement.cashflowKind === 'LOAN_PROCEEDS' ? 'Dinero recibido' : 'Dinero entregado'}
                    </p>
                    <p className="mt-0.5 font-mono text-[10px] text-noria-muted truncate">
                      {getMovementAccountLabel(initialMovement)}
                    </p>
                  </div>
                  <CurrencyAmount
                    amount={initialMovement.amount}
                    currencyCode={initialMovement.currency}
                    className="font-mono text-[12px] font-[700] text-noria-text tabular-nums shrink-0"
                  />
                </div>
                <div className="font-mono text-[10px] text-noria-muted space-y-1">
                  <p>Fecha efectiva: <span className="text-noria-text">{formatDate(initialMovement.date)}</span></p>
                  {hasBaseEquivalent && (
                    <p>
                      Equivalente registrado: <CurrencyAmount amount={movementBaseAmount} currencyCode={initialMovement.baseCurrency || baseCurrency} />
                    </p>
                  )}
                  {Number.isFinite(initialLotRate) && initialLotRate > 0 && (
                    <p>
                      Tasa de valoración registrada: <span className="text-noria-text">{formatRate(initialLotRate)} {lotCurrency} por 1 {initialMovement.baseCurrency || baseCurrency}</span>
                    </p>
                  )}
                </div>
              </div>
            ) : (
              <p className="border border-[rgba(26,26,26,0.16)] p-3 text-[11px] text-noria-muted italic">
                Solo se registró el compromiso; no hay un movimiento inicial identificable.
              </p>
            )}
          </div>

          {/* Progress bar */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-3">
              <p className="font-mono text-[10px] font-[700] text-noria-text/60 uppercase tracking-[0.14em]">Progreso</p>
              <span className="font-mono text-[11px] font-[700] text-noria-text">{pct.toFixed(0)}%</span>
            </div>
            <div className="flex gap-1">
              {Array.from({ length: 10 }).map((_, idx) => (
                <span
                  key={idx}
                  className="h-4 flex-1 border border-[#1A1A1A]"
                  style={{ background: idx < filledBlocks ? '#1A1A1A' : 'transparent' }}
                />
              ))}
            </div>
            <div className="font-mono text-[11px] text-noria-muted flex items-center justify-between gap-2">
              <span>Pagado: <CurrencyAmount amount={debt.paidAmount} currencyCode={debt.currency} /></span>
              <span>Total: <CurrencyAmount amount={debt.totalAmount} currencyCode={debt.currency} /></span>
            </div>
          </div>

          {/* Installment timeline */}
          {debt.isRecurring && debt.debtAnchors.length > 0 && (
            <div className="space-y-1.5">
              <p className="font-mono text-[10px] font-[700] text-noria-text/60 uppercase tracking-[0.14em]">Cuotas programadas</p>
              <div className="space-y-0">
                {debt.debtAnchors.map((anchor, idx) => {
                  const isPaid = anchor.status === 'PAID';
                  const isPending = anchor.status === 'PENDING';
                  const anchorDate = new Date(anchor.nextDueDate);
                  const isOverdue = isPending && anchorDate < new Date();
                  const prefix = idx === debt.debtAnchors.length - 1 ? 'L─ ' : '├─ ';
                  const cuotaName = anchor.installmentNumber === 0 ? 'Inicial' : `Cuota ${anchor.installmentNumber || idx + 1}`;

                  return (
                    <div key={anchor.id} className="flex items-center justify-between gap-2 py-1 font-mono text-[11px]">
                      <span className="text-noria-muted">{prefix}</span>
                      <span className={`flex-1 min-w-0 truncate ${isPaid ? 'line-through text-noria-muted' : 'text-noria-text'}`}>
                        {cuotaName}
                      </span>
                      <span className="text-noria-muted text-[10px]">
                        {formatDate(anchor.nextDueDate)}
                      </span>
                      <CurrencyAmount amount={anchor.amount} currencyCode={debt.currency} className="text-noria-text font-[600] tabular-nums" />
                      <span
                        className="border px-1 py-0 text-[7px] font-[700] uppercase tracking-[0.08em]"
                        style={{
                          borderColor: isPaid ? '#4F8F58' : isOverdue ? '#9F2F2D' : '#C58A14',
                          color: isPaid ? '#4F8F58' : isOverdue ? '#9F2F2D' : '#C58A14',
                        }}
                      >
                        {isPaid ? 'OK' : isOverdue ? 'VENCIDA' : 'PENDIENTE'}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Payment history */}
          <div className="space-y-1.5">
            <p className="font-mono text-[10px] font-[700] text-noria-text/60 uppercase tracking-[0.14em]">
              Historial de pagos ({debt.payments.length})
            </p>
            {debt.payments.length === 0 ? (
              <p className="text-[11px] text-noria-muted italic pl-3">Sin pagos registrados</p>
            ) : (
              <div className="space-y-0">
                {[...debt.payments]
                  .sort((a, b) => new Date(b.date) - new Date(a.date))
                  .map((payment, idx) => {
                    const prefix = idx === debt.payments.length - 1 ? 'L─ ' : '├─ ';
                    const debtCurrency = payment.currency || debt.currency;
                    const isMultiCurrencyPayment = payment.paymentCurrency
                      && payment.paymentCurrency !== debtCurrency;
                    const hasPaymentRate = Number.isFinite(Number(payment.implicitRate))
                      && Number(payment.implicitRate) > 0;
                    return (
                      <div key={payment.id} className="flex items-start gap-2 py-2 font-mono text-[11px]">
                        <span className="text-noria-muted">{prefix}</span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <p className="text-noria-muted text-[10px]">
                                {formatDate(payment.date)}
                                {payment.movement ? ` · ${getMovementAccountLabel(payment.movement)}` : ''}
                              </p>
                              <p className="truncate text-noria-text">
                                {payment.transactionDescription || payment.note || (debt.type === 'COBRAR' ? 'Cobro' : 'Pago')}
                              </p>
                              {payment.transactionDescription && payment.note && payment.note !== payment.transactionDescription && (
                                <p className="truncate text-[9px] text-noria-muted">{payment.note}</p>
                              )}
                            </div>
                            <span className="text-noria-text font-[600] tabular-nums shrink-0">
                              <CurrencyAmount amount={payment.amountPaid} currencyCode={debtCurrency} />
                            </span>
                          </div>
                          <div className="mt-1 text-[9px] leading-relaxed text-noria-muted">
                            {isMultiCurrencyPayment ? (
                              <>
                                <p>
                                  Movimiento: <CurrencyAmount amount={payment.paymentAmount} currencyCode={payment.paymentCurrency} />
                                </p>
                                {hasPaymentRate ? (
                                  <p>
                                    Tasa registrada: <span className="text-noria-text">{formatRate(payment.implicitRate)} {payment.paymentCurrency} por 1 {debtCurrency}</span>
                                  </p>
                                ) : (
                                  <p>Tasa registrada no disponible</p>
                                )}
                              </>
                            ) : hasPaymentRate && !payment.paymentCurrency ? (
                              <p>Conversión registrada · dirección no disponible</p>
                            ) : (
                              <p>Sin conversión · pago en {debtCurrency}</p>
                            )}
                          </div>
                          {payment.compensationGroupId && (
                            <CompensationBreakdown
                              groupId={payment.compensationGroupId}
                              currentDebtId={debt.id}
                              applications={transactionApplications}
                              debts={debts}
                              currencies={dbCurrencies}
                            />
                          )}
                          {(payment.compensationGroupId || payment.transactionId != null) && !payment.isLegacy && (
                            <button
                              type="button"
                              onClick={async () => {
                                const message = payment.compensationGroupId
                                  ? '¿Revertir el cruce en ambas deudas?'
                                  : (payment.incomeRemainderAction ? '¿Desvincular el cobro y revertir el destino del excedente?' : '¿Desvincular este pago de la deuda?');
                                if (!confirm(message)) return;
                                try {
                                  if (payment.compensationGroupId) await unlinkDebtCompensation(db, payment.compensationGroupId);
                                  else await unlinkTransactionApplication(db, payment.transactionId, { applicationId: payment.id });
                                }
                                catch (unlinkError) { alert(unlinkError.message || 'No se pudo desvincular.'); }
                              }}
                              className="mt-1 flex items-center gap-1 font-mono text-[8px] uppercase text-[#9F2F2D]"
                            >
                              <Unlink size={10} /> {payment.compensationGroupId ? 'Revertir cruce' : 'Desvincular'}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
              </div>
            )}
          </div>

          {/* Actions (1 primary CTA + clean icon actions, no grid borders) */}
          {!['SETTLED', 'WRITTEN_OFF'].includes(debt.status) && (
            <div className="space-y-3 pt-3 border-t border-[rgba(26,26,26,0.16)]">
              <button
                type="button"
                onClick={() => setPayingDebt({ debt, defaultSettle: false })}
                className="w-full py-2.5 px-3 font-mono text-[10px] font-[700] uppercase tracking-[0.1em] bg-[#1A1A1A] text-[#F5F2ED] hover:bg-[#333333] transition-colors focus:outline-none text-center"
              >
                + {debt.type === 'COBRAR' ? 'Registrar Cobro' : 'Registrar Pago'}
              </button>

              {groupCross && <button type="button" className={outline}
                onClick={() => setCompensatingData(groupCross)}>⇄ Cruzar grupo</button>}
              <div className="flex flex-wrap items-center justify-around gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setPayingDebt({ debt, defaultSettle: true })}
                  className="flex flex-col items-center gap-1 py-1 px-2 font-mono text-[9px] font-[600] uppercase tracking-[0.08em] text-noria-text hover:opacity-70 focus:outline-none"
                  title="Saldar deuda"
                >
                  <Check size={15} strokeWidth={1.8} />
                  <span>Saldar</span>
                </button>
                <button
                  type="button"
                  onClick={() => setLinkingDebt(debt)}
                  className="flex flex-col items-center gap-1 py-1 px-2 font-mono text-[9px] font-[600] uppercase tracking-[0.08em] text-noria-text hover:opacity-70 focus:outline-none"
                  title={debt.type === 'COBRAR' && !debt.isRecurring && debt.debtAnchors.length === 0 ? 'Vincular transacción' : (debt.type === 'COBRAR' ? 'Vincular ingreso' : 'Vincular gasto')}
                >
                  <Link2 size={15} strokeWidth={1.8} />
                  <span>{debt.type === 'COBRAR' ? 'Vincular' : 'Vincular gasto'}</span>
                </button>
                {hasOpposing && (
                  <button
                    type="button"
                    onClick={() => {
                      setCompensatingData({
                        thirdParty: debt.thirdParty,
                        receivableDebts: partyCobrar,
                        payableDebts: partyPagar,
                        initialReceivableId: debt.type === 'COBRAR' ? debt.id : partyCobrar[0]?.id,
                        initialPayableId: debt.type === 'PAGAR' ? debt.id : partyPagar[0]?.id,
                      });
                    }}
                    className="flex flex-col items-center gap-1 py-1 px-2 font-mono text-[9px] font-[600] uppercase tracking-[0.08em] text-noria-text hover:opacity-70 focus:outline-none"
                    title={`Cruzar con deuda de ${debt.thirdParty?.name || 'tercero'}`}
                  >
                    <ArrowLeftRight size={15} strokeWidth={1.8} />
                    <span>Cruzar</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => handleWriteOffDebt(debt)}
                  className="flex flex-col items-center gap-1 py-1 px-2 font-mono text-[9px] font-[600] uppercase tracking-[0.08em] text-[#9F2F2D] hover:opacity-70 focus:outline-none"
                  title={debt.type === 'COBRAR' ? 'Dar por incobrable' : 'Marcar condonada'}
                >
                  <Ban size={15} strokeWidth={1.8} />
                  <span>{debt.type === 'COBRAR' ? 'Incobrable' : 'Condonar'}</span>
                </button>
              </div>
            </div>
          )}
          {debt.status === 'WRITTEN_OFF' && (
            <div className="flex space-x-3 pt-2 border-t border-[rgba(26,26,26,0.16)]">
              <button
                type="button"
                onClick={() => handleReopenDebt(debt)}
                className="flex-1 py-2 text-[10px] font-[700] uppercase tracking-[0.1em] border border-[#1A1A1A] hover:bg-noria-text/5 transition-colors focus:outline-none text-noria-text flex items-center justify-center gap-1.5"
              >
                <RotateCcw size={12} strokeWidth={1.5} />
                <span>Reabrir Deuda</span>
              </button>
            </div>
          )}
        </div>
      </FormSheet>
    );
  };

  const outline = 'inline-flex items-center gap-1 px-2 py-1.5 text-[10px] font-mono font-bold uppercase border border-[#1A1A1A] bg-transparent text-[#1A1A1A] hover:bg-[#1A1A1A]/5';
  const compactRow = d => renderDebtRow(d, { nested: true, compact: true });

  const renderPartyConsolidatedCard = (card) => {
    const isExpanded = toggledCards.has(card.key);

    return (
      <div key={card.key} className="border border-[#1A1A1A] bg-transparent" id={`party-balance-${card.key}`}>
        <div className="p-4 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => toggleCard(card.key)}
              className="flex-1 min-w-0 flex items-center gap-2 text-left focus:outline-none flex-wrap"
            >
              <p className="text-[14px] font-[600] text-noria-text truncate">{card.thirdPartyName}</p>
              <span className="font-mono text-[9px] uppercase tracking-[0.08em] text-noria-muted">
                {card.totalCount} deuda{card.totalCount !== 1 ? 's' : ''}
              </span>
            </button>
            <div className="flex items-center gap-1.5 shrink-0">
              {card.canCompensate && (
                <button
                  type="button"
                  onClick={() => {
                    setCompensatingData({
                      thirdParty: card.thirdParty,
                      receivableDebts: card.allCobrarDebts,
                      payableDebts: card.allPagarDebts,
                      initialCurrency: card.compensatableCurrencies[0],
                    });
                  }}
                  className={outline}
                >
                  <ArrowLeftRight size={11} strokeWidth={2} />
                  <span>Cruzar saldos</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => toggleCard(card.key)}
                className="w-7 h-7 flex items-center justify-center text-noria-muted hover:text-noria-text focus:outline-none"
                aria-label={isExpanded ? `Colapsar deudas de ${card.thirdPartyName}` : `Expandir deudas de ${card.thirdPartyName}`}
                aria-expanded={isExpanded}
              >
                {isExpanded ? <ChevronUp size={14} strokeWidth={1.8} /> : <ChevronDown size={14} strokeWidth={1.8} />}
              </button>
            </div>
          </div>

          <button
            type="button"
            onClick={() => toggleCard(card.key)}
            className="w-full text-left flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[12px] font-[700] focus:outline-none"
          >
            {card.currencies.map((entry, idx) => {
              const netColor = entry.net > 0 ? '#4F8F58' : entry.net < 0 ? '#9F2F2D' : '#647C78';
              const arrow = entry.net > 0 ? '↗ ' : entry.net < 0 ? '↙ ' : '';
              return (
                <React.Fragment key={entry.currency}>
                  {idx > 0 && <span className="text-noria-muted">·</span>}
                  <span style={{ color: netColor }}>
                    {arrow}
                    <CurrencyAmount amount={Math.abs(entry.net)} currencyCode={entry.currency} />
                  </span>
                </React.Fragment>
              );
            })}
          </button>
        </div>

        {isExpanded && (
          <div className="border-t border-[rgba(26,26,26,0.16)] divide-y divide-[rgba(26,26,26,0.16)]">
            {[card.allCobrarDebts, card.allPagarDebts].map(rows => {
              if (!rows.length) return null;
              const incoming = rows[0].type === 'COBRAR';
              return <div key={rows[0].type} className="py-3">
                <div className={incoming ? 'border-l-2 border-[#4F8F58]' : 'border-l-2 border-[#9F2F2D]'}>
                  <h5 className="px-4 font-semibold text-xs">{incoming ? '↗ Por cobrar' : '↙ Por pagar'}</h5>
                  <div className="divide-y divide-[#1A1A1A]/10">{rows.map(compactRow)}</div>
                </div>
              </div>;
            })}
          </div>
        )}
      </div>
    );
  };

  const groupCompensation = (group, preferredCurrency) => {
    const { thirdPartyId } = group.debts[0];
    const party = partyCards.find(card => card.thirdPartyId === thirdPartyId);
    const currencies = group.currencies.map(c => c.currency).filter(code => party?.compensatableCurrencies.includes(code));
    if (!currencies.length) return null;
    const eligible = d => currencies.includes(d.currency) &&
      (group.debts.includes(d) || group.debts.some(member => member.currency === d.currency && member.type !== d.type));
    return {
      thirdParty: party.thirdParty, groupIds: group.debts.map(d => d.id),
      initialCurrency: currencies.includes(preferredCurrency) ? preferredCurrency : currencies[0],
      receivableDebts: party.allCobrarDebts.filter(eligible),
      payableDebts: party.allPagarDebts.filter(eligible),
    };
  };

  const renderTopicGroupCard = group => {
    const { thirdPartyId, thirdParty } = group.debts[0];
    const compensation = groupCompensation(group);
    const isExpanded = !toggledCards.has(group.key);
    const Chevron = isExpanded ? ChevronUp : ChevronDown;
    return <article key={group.key} className="border border-[#1A1A1A]">
      <div className="p-4 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h5 className="min-w-0 flex-1">
            <button type="button" aria-expanded={isExpanded} onClick={() => toggleCard(group.key)}
              className="flex w-full items-center gap-2 py-1 text-left text-sm font-semibold hover:text-[#647C78] focus-visible:outline">
              <Chevron size={14} strokeWidth={2} aria-hidden="true" className="shrink-0" />
              <span className="min-w-0 break-words">
                {group.label} ({group.count})
                {thirdParty && !group.label.toLowerCase().includes(thirdParty.name.toLowerCase()) &&
                  <span className="block text-xs text-noria-muted">{thirdParty.name}</span>}
              </span>
            </button>
          </h5>
          {compensation && <button type="button" className={outline} onClick={() => setCompensatingData(compensation)}>⇄ Cruzar grupo</button>}
        </div>
        <div className="flex flex-wrap gap-2 text-xs font-mono font-bold">
          {group.currencies.map(({ currency, cobrar, pagar, net }, i) =>
            <span key={currency}>
              {i > 0 && ' · '}
              {cobrar > 0 && <span className="text-[#4F8F58]">↗ <CurrencyAmount amount={cobrar} currencyCode={currency} /></span>}
              {pagar > 0 && <span className="text-[#9F2F2D]"> ↙ <CurrencyAmount amount={pagar} currencyCode={currency} /></span>}
              {cobrar > 0 && pagar > 0 && <> · Neto <CurrencyAmount amount={net} currencyCode={currency} /></>}
            </span>)}
        </div>
        {isExpanded && group.currencies.flatMap(c => ['COBRAR', 'PAGAR'].map(type => {
          const ids = group.debts.filter(d => d.currency === c.currency && d.type === type).map(d => d.id);
          if (!ids.length || !thirdPartyId) return null;
          const target = { key: group.key, id: ids[0], ids, thirdPartyId, type, currency: c.currency,
            totalAmount: type === 'COBRAR' ? c.cobrar : c.pagar, description: group.label };
          const label = type === 'COBRAR' ? 'Cobrar' : 'Pagar';
          return <div key={type + c.currency} className="flex flex-wrap items-center gap-2">
            <button type="button" className={outline} onClick={() => setPayingDebt({ debt: { ...target, groupTarget: target } })}>
              {label} {c.currency}
            </button>
            <button type="button" className={outline} onClick={() => setLinkingDebt({ id: target.id, groupTarget: target })}>
              <Link2 size={12} /> Vincular {type === 'COBRAR' ? 'ingreso' : 'gasto'} {c.currency}
            </button>
          </div>;
        }))}
      </div>
      {isExpanded && <div className="border-t border-[#1A1A1A]/15 divide-y divide-[#1A1A1A]/15">{group.debts.map(compactRow)}</div>}
    </article>;
  };

  // ── Render: Section Header ──
  const renderSectionHeader = (title, count, isOpen, onToggle, actionButton = null) => (
    <div className="flex items-center justify-between py-3.5 border-b border-[#1A1A1A]">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={onToggle ? isOpen : undefined}
        className="flex items-center space-x-2 text-left"
      >
        {onToggle && (
          isOpen ? <ChevronUp size={14} strokeWidth={2} /> : <ChevronDown size={14} strokeWidth={2} />
        )}
        <h4 className="text-[17px] font-[600] text-noria-text leading-tight">{title}</h4>
        {(count > 0 || title === 'Individuales' || title === 'Deudas por Grupo') && (
          <span className="font-mono text-[10px] font-[700] text-noria-muted uppercase tracking-[0.1em]">
            ({count})
          </span>
        )}
      </button>
      {actionButton}
    </div>
  );

  // ── Main Render ──
  return (
    <div className="min-h-screen pb-24 pt-16 bg-[#F5F2ED]">
      <Header title="Deudas & Splits" />

      <main className="max-w-md mx-auto px-5 pt-4 space-y-6">
        {/* ── Technical Summary ── */}
        <section className="border border-[#1A1A1A] p-4 space-y-3" id="debts-summary">
          <div className="flex items-center justify-between gap-2">
            <p className="font-mono text-[9px] font-[700] uppercase tracking-[0.14em] text-noria-text/60">
              Resumen de Deudas
            </p>
            <div className="flex items-center gap-3">
              <div className="inline-flex items-center font-mono text-[9px] uppercase tracking-[0.12em] text-noria-muted">
                <button
                  type="button"
                  onClick={() => setViewMode('GROUPED')}
                  className={`transition-colors focus:outline-none ${viewMode === 'GROUPED' ? 'text-noria-text font-[700] border-b border-[#1A1A1A] pb-0.5' : 'hover:text-noria-text pb-0.5'}`}
                >
                  Por persona
                </button>
                <span className="mx-1.5 opacity-30">|</span>
                <button
                  type="button"
                  onClick={() => setViewMode('TOPIC')}
                  className={`transition-colors focus:outline-none ${viewMode === 'TOPIC' ? 'text-noria-text font-[700] border-b border-[#1A1A1A] pb-0.5' : 'hover:text-noria-text pb-0.5'}`}
                >
                  Por grupo
                </button>
                <span className="mx-1.5 opacity-30">|</span>
                <button
                  type="button"
                  onClick={() => setViewMode('LIST')}
                  className={`transition-colors focus:outline-none ${viewMode === 'LIST' ? 'text-noria-text font-[700] border-b border-[#1A1A1A] pb-0.5' : 'hover:text-noria-text pb-0.5'}`}
                >
                  Lista
                </button>
              </div>
              <span className="font-mono text-[9px] font-[700] uppercase tracking-[0.14em] text-noria-muted">
                {summary.totalActive} activa{summary.totalActive !== 1 ? 's' : ''}
              </span>
            </div>
          </div>

          {/* Totals by currency */}
          {Object.entries(summary.byCurrency).length === 0 ? (
            <p className="text-[13px] text-noria-muted text-center py-2">Sin deudas activas</p>
          ) : (
            <>
              {Object.entries(summary.byCurrency).map(([currency, totals]) => {
                const net = totals.cobrar - totals.pagar;
                const netColor = net > 0 ? '#4F8F58' : net < 0 ? '#9F2F2D' : '#647C78';
                return (
                  <div key={currency} className="border-t border-[rgba(26,26,26,0.14)] pt-2.5 space-y-1.5 font-mono">
                    <p className="text-[9px] font-[700] uppercase tracking-[0.12em] text-noria-text">{currency}</p>
                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[9px] uppercase tracking-[0.08em] text-noria-muted">Por cobrar</span>
                        <CurrencyAmount amount={totals.cobrar} currencyCode={currency} className="text-[14px] font-[700] tabular-nums shrink-0" style={{ color: '#4F8F58' }} />
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[9px] uppercase tracking-[0.08em] text-noria-muted">Por pagar</span>
                        <CurrencyAmount amount={totals.pagar} currencyCode={currency} className="text-[14px] font-[700] tabular-nums shrink-0" style={{ color: '#9F2F2D' }} />
                      </div>
                      <div className="flex items-center justify-between gap-2 pt-1 border-t border-[rgba(26,26,26,0.12)]">
                        <span className="text-[9px] font-[700] uppercase tracking-[0.08em] text-noria-text">Neto</span>
                        <CurrencyAmount amount={Math.abs(net)} currencyCode={currency} className="text-[15px] font-[700] tabular-nums shrink-0" style={{ color: netColor }} />
                      </div>
                    </div>
                    <p className="text-[9px] font-[600] uppercase tracking-[0.08em]" style={{ color: netColor }}>
                      {net > 0 ? 'A tu favor (Por cobrar)' : net < 0 ? 'Por pagar' : 'Equilibrado'}
                    </p>
                  </div>
                );
              })}

              {/* Next due date */}
              {summary.nextDue && summary.nextDueDebt && (
                <div className="border-t border-[rgba(26,26,26,0.16)] pt-2 flex items-center justify-between">
                  <span className="font-mono text-[9px] uppercase tracking-[0.08em] text-noria-muted">Próximo vencimiento</span>
                  <span className="font-mono text-[10px] font-[600] text-noria-text">
                    {formatDate(summary.nextDue)} — {summary.nextDueDebt.description}
                  </span>
                </div>
              )}
            </>
          )}
        </section>

        {viewMode === 'GROUPED' ? (
          <section id="debts-by-person">
            {renderSectionHeader(
              'Deudas por Persona',
              partyCards.length,
              true,
              null,
              <button
                type="button"
                onClick={() => setShowAddForm(true)}
                className="font-mono text-[10px] font-[700] uppercase tracking-[0.1em] flex items-center gap-1 focus:outline-none hover:text-noria-text"
                style={{ color: '#647C78' }}
              >
                <Plus size={12} strokeWidth={2} />
                Nueva Deuda
              </button>
            )}
            <div className="pt-4 space-y-3">
              {partyCards.length === 0 && unassignedActiveDebts.length === 0 ? (
                <p className="text-[12px] text-noria-muted text-center py-4 border border-[rgba(26,26,26,0.12)]">
                  Sin deudas activas
                </p>
              ) : (
                <>
                  {partyCards.map(card => renderPartyConsolidatedCard(card))}
                  {unassignedActiveDebts.length > 0 && (
                    <div className="space-y-2 pt-2">
                      <p className="font-mono text-[9px] font-[700] uppercase tracking-[0.12em] text-noria-muted">
                        Sin tercero ({unassignedActiveDebts.length})
                      </p>
                      {unassignedActiveDebts.map(debt => renderDebtRow(debt))}
                    </div>
                  )}
                </>
              )}
            </div>
          </section>
        ) : viewMode === 'TOPIC' ? (
          <section id="debts-by-topic">
            {renderSectionHeader(
              'Deudas por Grupo',
              topicGroups.length,
              showGroups,
              () => setShowGroups(v => !v),
              <button
                type="button"
                onClick={() => setShowAddForm(true)}
                className="font-mono text-[10px] font-[700] uppercase tracking-[0.1em] flex items-center gap-1 focus:outline-none hover:text-noria-text"
                style={{ color: '#647C78' }}
              >
                <Plus size={12} strokeWidth={2} />
                Nueva Deuda
              </button>
            )}
            {showGroups && <div className="py-4 space-y-3">
              {topicGroups.length ? topicGroups.map(renderTopicGroupCard) : <p className="text-xs text-noria-muted">Aún no hay grupos activos</p>}
            </div>}
            {renderSectionHeader('Individuales', individuals.length, showIndividuals, () => setShowIndividuals(v => !v))}
            {showIndividuals && <div className="divide-y divide-[#1A1A1A]/15">{individuals.map(compactRow)}</div>}
          </section>
        ) : (
          <>
            {/* ── Por Cobrar ── */}
            <section id="debts-cobrar">
              {renderSectionHeader(
                'Por Cobrar',
                cobrar.length,
                true,
                null,
                <button
                  type="button"
                  onClick={() => setShowAddForm(true)}
                  className="font-mono text-[10px] font-[700] uppercase tracking-[0.1em] flex items-center gap-1 focus:outline-none hover:text-noria-text"
                  style={{ color: '#647C78' }}
                >
                  <Plus size={12} strokeWidth={2} />
                  Nueva Deuda
                </button>
              )}
              <div className="pt-4 space-y-3">
                {cobrar.length === 0 ? (
                  <p className="text-[12px] text-noria-muted text-center py-4 border border-[rgba(26,26,26,0.12)]">
                    Sin deudas por cobrar
                  </p>
                ) : (
                  cobrar.map(debt => renderDebtRow(debt))
                )}
              </div>
            </section>

            {/* ── Por Pagar ── */}
            <section id="debts-pagar">
              {renderSectionHeader('Por Pagar', pagar.length, true, null)}
              <div className="pt-4 space-y-3">
                {pagar.length === 0 ? (
                  <p className="text-[12px] text-noria-muted text-center py-4 border border-[rgba(26,26,26,0.12)]">
                    Sin deudas por pagar
                  </p>
                ) : (
                  pagar.map(debt => renderDebtRow(debt))
                )}
              </div>
            </section>
          </>
        )}

        {/* ── Saldadas (Collapsed Accordion) ── */}
        <section id="debts-settled">
          {renderSectionHeader(
            'Saldadas',
            settled.length,
            showSettled,
            () => setShowSettled(prev => !prev),
            showSettled && settled.length > 0 ? (
              <MonthFilterBar
                availableMonths={settledAvailableMonths}
                selectedMonth={selectedSettledMonth}
                onSelectMonth={setSelectedSettledMonth}
                showAll={showAllSettledMonths}
                onToggleShowAll={() => setShowAllSettledMonths(prev => !prev)}
                countForMonth={month => settledWithDates.filter(i => i.monthKey === month).length}
                totalCount={settled.length}
              />
            ) : null
          )}
          {showSettled && (
            <div className="pt-4 space-y-3 animate-fade-in">
              {settled.length === 0 ? (
                <p className="text-[12px] text-noria-muted text-center py-4 border border-[rgba(26,26,26,0.12)]">
                  Sin deudas saldadas
                </p>
              ) : displayedSettled.length === 0 ? (
                <p className="text-[12px] text-noria-muted text-center py-4 border border-[rgba(26,26,26,0.12)]">
                  Sin deudas saldadas en este mes
                </p>
              ) : (
                displayedSettled.map(debt => renderDebtRow(debt))
              )}
            </div>
          )}
        </section>
      </main>

      {/* ── Forms & Detail Modal ── */}
      {renderDebtDetailModal()}

      <DebtFormSheet
        isOpen={showAddForm || !!editingDebt}
        onClose={() => { setShowAddForm(false); setEditingDebt(null); }}
        onSaved={() => { setShowAddForm(false); setEditingDebt(null); }}
        debt={editingDebt}
        activeAccounts={activeAccounts}
        institutions={institutions}
        tags={tags}
        dbCurrencies={dbCurrencies}
      />

      <DebtPaymentSheet
        isOpen={!!payingDebt}
        onClose={() => setPayingDebt(null)}
        onSaved={() => setPayingDebt(null)}
        debt={payingDebt?.debt}
        defaultSettle={payingDebt?.defaultSettle}
        activeAccounts={activeAccounts}
        institutions={institutions}
        instruments={instruments}
        dbCurrencies={dbCurrencies}
      />

      <TransactionApplicationSheet
        isOpen={!!linkingDebt}
        onClose={() => setLinkingDebt(null)}
        presetTargetType="DEBT"
        presetTargetId={linkingDebt?.id}
        groupTarget={linkingDebt?.groupTarget}
      />

      <DebtCompensationSheet
        isOpen={!!compensatingData}
        onClose={() => setCompensatingData(null)}
        onSaved={() => setCompensatingData(null)}
        thirdParty={compensatingData?.thirdParty}
        receivableDebts={compensatingData?.receivableDebts}
        payableDebts={compensatingData?.payableDebts}
        initialReceivableId={compensatingData?.initialReceivableId}
        initialPayableId={compensatingData?.initialPayableId}
        groupIds={compensatingData?.groupIds}
        initialCurrency={compensatingData?.initialCurrency}
        dbCurrencies={dbCurrencies}
        baseCurrency={baseCurrency}
      />

      <FAB />
      <BottomNav />
    </div>
  );
}
