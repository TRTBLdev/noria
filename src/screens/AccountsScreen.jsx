import React, { useState, useEffect } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db/db.js';
import Header from '../components/Header.jsx';
import BottomNav from '../components/BottomNav.jsx';
import FAB from '../components/FAB.jsx';
import CategorySelect from '../components/CategorySelect.jsx';
import IncomeTypeSelect from '../components/IncomeTypeSelect.jsx';
import { useLocation } from 'react-router-dom';
import { Plus, Landmark, CreditCard, Target, Trash2, Pencil, Wallet, TrendingUp, X, Check, Archive, ArrowUpRight, ArrowDownLeft, Eye, ArchiveRestore, ChevronDown, ChevronUp } from 'lucide-react';

import CuentasFuentesTab from '../components/CuentasFuentesTab.jsx';
import MetasTab from '../components/MetasTab.jsx';
import FuentesIngresoSection from '../components/FuentesIngresoSection.jsx';
import { createCurrencyLot } from '../db/currencyLots.js';
import { reconcileAccountBalance } from '../db/accountReconciliation.js';
import { addAnchorTemplateWithCurrentInstances, syncAnchorTemplateCurrentInstances } from '../db/anchorRecurrence.js';
import { deleteTransactionSafely, updateTransactionSafely } from '../db/transactionSafety.js';
import { convertAmountToBase } from '../utils/currency.js';
import { formatAmountWithSymbol, getCurrencySymbol } from '../utils/format.js';

// Map parameters for readable instrument types
const INSTRUMENT_TYPES = [
  { value: 'DEBIT_CARD', label: 'Tarjeta de Débito' },
  { value: 'MOBILE_PAYMENT', label: 'Pago Móvil' },
  { value: 'CREDIT_CARD', label: 'Tarjeta de Crédito' },
  { value: 'WIRE_TRANSFER', label: 'Transferencia Bancaria' },
  { value: 'CASH', label: 'Efectivo / Físico' }
];

const fmt = (n, d = 2) => n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });

const getTodayInputValue = () => {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};

/* ── SUB-COMPONENTE: Listado / Editor de Instrumentos (Reutilizable) ── */
function InstrumentListEditor({ instrumentsList, setInstrumentsList }) {
  const addInstrument = () => {
    setInstrumentsList(prev => [...prev, { id: Date.now(), type: 'DEBIT_CARD', alias: '', feePercentage: 0, feeFixed: 0 }]);
  };

  const removeInstrument = (id) => {
    setInstrumentsList(prev => prev.filter(item => item.id !== id));
  };

  const updateInstrument = (id, field, value) => {
    setInstrumentsList(prev => prev.map(item => item.id === id ? { ...item, [field]: value } : item));
  };

  return (
    <div className="space-y-3 pt-2">
      <div className="flex justify-between items-center">
        <label className="muji-header">Instrumentos de Pago</label>
        <button
          type="button"
          onClick={addInstrument}
          className="text-[10px] font-[500] uppercase tracking-wider text-[#5C7A52] focus:outline-none flex items-center space-x-1"
        >
          <Plus size={10} />
          <span>Añadir</span>
        </button>
      </div>

      {instrumentsList.length === 0 ? (
        <p className="text-[11px] text-noria-muted italic">Sin instrumentos asociados (ej. tarjetas, pago móvil).</p>
      ) : (
        <div className="space-y-2 max-h-40 overflow-y-auto pr-1">
          {instrumentsList.map(inst => (
            <div key={inst.id} className="flex items-center space-x-2 border border-[rgba(0,0,0,0.06)] p-2 rounded bg-transparent">
              <select
                value={inst.type}
                onChange={e => updateInstrument(inst.id, 'type', e.target.value)}
                className="bg-transparent text-[12px] text-noria-text outline-none flex-1 max-w-[120px]"
              >
                {INSTRUMENT_TYPES.map(t => (
                  <option key={t.value} value={t.value}>{t.label}</option>
                ))}
              </select>

              <input
                type="text"
                value={inst.alias}
                onChange={e => updateInstrument(inst.id, 'alias', e.target.value)}
                placeholder="Alias"
                className="bg-transparent text-[12px] text-noria-text outline-none flex-1 min-w-[50px] border-b border-transparent focus:border-[#5C7A52] px-1"
              />

              <div className="flex items-center space-x-0.5 shrink-0">
                <input
                  type="number"
                  step="0.01"
                  value={inst.feePercentage ?? ''}
                  onChange={e => updateInstrument(inst.id, 'feePercentage', parseFloat(e.target.value) || 0)}
                  placeholder="0.00"
                  className="bg-transparent text-[11px] text-noria-text outline-none w-10 border-b border-transparent focus:border-[#5C7A52] text-right font-mono"
                  title="Porcentaje de comisión"
                />
                <span className="text-[9px] text-noria-muted">%</span>
              </div>

              <div className="flex items-center space-x-0.5 shrink-0">
                <span className="text-[9px] text-noria-muted">+</span>
                <input
                  type="number"
                  step="0.01"
                  value={inst.feeFixed ?? ''}
                  onChange={e => updateInstrument(inst.id, 'feeFixed', parseFloat(e.target.value) || 0)}
                  placeholder="0.00"
                  className="bg-transparent text-[11px] text-noria-text outline-none w-10 border-b border-transparent focus:border-[#5C7A52] text-right font-mono"
                  title="Comisión fija"
                />
              </div>

              <button
                type="button"
                onClick={() => removeInstrument(inst.id)}
                className="text-[#9F2F2D] p-1 focus:outline-none flex-shrink-0"
              >
                <X size={12} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/* ── SUB-COMPONENTE: Formulario Modal para CREAR Cuenta ── */
function AddAccountModal({ onClose, institutions, onCreated }) {
  const [accName, setAccName] = useState('');
  const [accBalance, setAccBalance] = useState('');
  const [accCurrency, setAccCurrency] = useState('');
  const [accType, setAccType] = useState('CHECKING');
  const [lotRate, setLotRate] = useState('');

  const dbCurrencies = useLiveQuery(() => db.currencies.toArray()) || [];
  const baseCurrencyObj = useLiveQuery(() => db.app_config.get('baseCurrency'));
  const lotCurrencyObj = useLiveQuery(() => db.app_config.get('lotCurrency'));
  const baseCurrency = baseCurrencyObj?.value || '';
  const lotCurrency = lotCurrencyObj?.value || '';
  const activeCurrencies = dbCurrencies.filter(c => c.isActive);

  useEffect(() => {
    if (activeCurrencies.length > 0 && !activeCurrencies.some(c => c.code === accCurrency)) {
      setAccCurrency(activeCurrencies[0].code);
    }
  }, [activeCurrencies, accCurrency]);

  // Select de institución: puede ser ID de una existente o "new"
  const [selectedInstOption, setSelectedInstOption] = useState('');
  const [newInstName, setNewInstName] = useState('');
  const [instType, setInstType] = useState('BANK'); // Tipo de la institución

  // Listado de instrumentos locales
  const [instrumentsList, setInstrumentsList] = useState([]);
  const [error, setError] = useState('');

  // Sync default institution option
  useEffect(() => {
    if (institutions.length > 0 && !selectedInstOption) {
      setSelectedInstOption(institutions[0].id.toString());
    } else if (institutions.length === 0) {
      setSelectedInstOption('new');
    }
  }, [institutions]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    if (!accName.trim()) { setError('Escribe un nombre o alias para la cuenta'); return; }
    const bal = parseFloat(accBalance);
    if (isNaN(bal)) { setError('Balance inicial inválido'); return; }
    if (accCurrency === lotCurrency && bal > 0) {
      const rate = parseFloat(lotRate);
      if (!Number.isFinite(rate) || rate <= 0) {
        setError(`Ingresa la tasa ${lotCurrency}/${baseCurrency} del saldo inicial.`);
        return;
      }
    }
    if (accCurrency === lotCurrency && bal < 0) {
      setError(`Una cuenta nueva en ${lotCurrency} no puede comenzar con saldo negativo.`);
      return;
    }

    try {
      await db.transaction('rw', [db.institutions, db.accounts, db.instruments, db.transactions, db.lots], async () => {
        let finalInstId;
        if (selectedInstOption === 'new') {
          if (!newInstName.trim()) throw new Error('Escribe el nombre de la nueva institución');
          finalInstId = await db.institutions.add({ name: newInstName.trim(), type: instType, country: 'VE' });
        } else {
          if (!selectedInstOption) throw new Error('Selecciona una institución');
          finalInstId = parseInt(selectedInstOption);
        }

        const accountId = await db.accounts.add({
          institutionId: finalInstId,
          name: accName.trim(),
          type: accType,
          currency: accCurrency,
          balance: bal,
          isArchived: false
        });

        if (Math.abs(bal) > 0.005) {
          const costAmount = accCurrency === lotCurrency
            ? bal / parseFloat(lotRate)
            : convertAmountToBase(bal, accCurrency, baseCurrency, [], dbCurrencies);
          const txId = await db.transactions.add({
            date: new Date(),
            type: 'OPENING_BALANCE',
            amount: bal,
            currency: accCurrency,
            baseAmount: costAmount,
            baseCurrency: costAmount === null ? null : baseCurrency,
            accountId,
            description: 'Saldo inicial',
            cashflowKind: 'OPENING_BALANCE',
          });
          if (accCurrency === lotCurrency) {
            await createCurrencyLot(db, {
              transactionId: txId,
              accountId,
              currency: accCurrency,
              amount: bal,
              costCurrency: baseCurrency,
              costAmount,
              date: new Date(),
              sourceType: 'OPENING_BALANCE',
            });
          }
        }

        for (const inst of instrumentsList) {
          await db.instruments.add({
            accountId,
            type: inst.type,
            alias: inst.alias.trim(),
            feePercentage: inst.feePercentage || 0,
            feeFixed: inst.feeFixed || 0,
            status: 'ACTIVE'
          });
        }
      });

      onCreated();
    } catch (err) {
      setError(err.message || 'Error al crear la cuenta');
    }
  };

  return (
    <>
      <div className="fixed inset-0 bg-[rgba(26,26,26,0.12)] z-45 animate-fade-in" onClick={onClose} />
      <div className="fixed bottom-0 left-0 right-0 z-50 max-w-md mx-auto animate-slide-up overflow-y-auto"
        style={{ background: '#F5F2ED', borderRadius: '20px 20px 0 0', boxShadow: '0 -8px 40px rgba(0,0,0,0.08)', maxHeight: '92vh' }}>
        <form onSubmit={handleSubmit} className="px-6 pt-4 pb-10 space-y-4" id="add-account-form">
          <div className="flex justify-center mb-2">
            <div className="w-8 h-[3px] rounded-full bg-[rgba(26,26,26,0.12)]" />
          </div>
          <div className="flex justify-between items-center">
            <h4 className="text-[16px] font-[400] text-noria-text">Nueva Cuenta</h4>
            <button type="button" onClick={onClose}
              className="focus:outline-none p-1 text-noria-muted hover:text-noria-text">✕</button>
          </div>


          {/* Selector de Institución Integrado */}
          <div>
            <label className="muji-header block mb-1">Institución</label>
            <select
              value={selectedInstOption}
              onChange={e => setSelectedInstOption(e.target.value)}
              className="muji-input"
              required
            >
              {institutions.map(i => (
                <option key={i.id} value={i.id.toString()}>{i.name}</option>
              ))}
              <option value="new">+ Crear nueva institución...</option>
            </select>
          </div>

          {selectedInstOption === 'new' && (
            <div className="space-y-3 p-3 bg-[rgba(26,26,26,0.02)] border border-[rgba(0,0,0,0.05)] rounded animate-fade-in">
              <div>
                <label className="muji-header block mb-1">Nombre de la Institución</label>
                <input
                  type="text"
                  value={newInstName}
                  onChange={e => setNewInstName(e.target.value)}
                  placeholder="Ej. Banesco, Zinli"
                  className="muji-input bg-transparent"
                  required
                />
              </div>
              <div>
                <label className="muji-header block mb-1">Tipo de Institución</label>
                <select value={instType} onChange={e => setInstType(e.target.value)} className="muji-input bg-transparent">
                  <option value="BANK">Banco</option>
                  <option value="NEOBANK">Banco Digital</option>
                  <option value="EXCHANGE">Exchange</option>
                  <option value="HOT_WALLET">Hot Wallet</option>
                  <option value="COLD_WALLET">Cold Wallet</option>
                  <option value="CASH">Efectivo</option>
                </select>
              </div>
            </div>
          )}

          <div>
            <label className="muji-header block mb-1">Nombre de cuenta / Alias</label>
            <input
              type="text"
              value={accName}
              onChange={e => setAccName(e.target.value)}
              placeholder="Ej. Principal, Trading"
              className="muji-input"
              required
            />
          </div>

          <div>
            <label className="muji-header block mb-1">Tipo de Cuenta</label>
            <select value={accType} onChange={e => setAccType(e.target.value)} className="muji-input">
              <option value="CHECKING">Corriente</option>
              <option value="SAVINGS">Ahorro</option>
              <option value="WALLET">Wallet Digital</option>
              <option value="CRYPTO_SPOT">Spot / Exchange</option>
              <option value="CRYPTO_FUND">Funding / Exchange</option>
              <option value="CASH">Efectivo</option>
            </select>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="col-span-1">
              <label className="muji-header block mb-1">Divisa</label>
              <select value={accCurrency} onChange={e => setAccCurrency(e.target.value)} className="muji-input">
                {activeCurrencies.map(c => (
                  <option key={c.code} value={c.code}>{c.code}</option>
                ))}
              </select>
            </div>

            <div className="col-span-1">
              <label className="muji-header block mb-1">Saldo Inicial</label>
              <input type="number" step="0.01" inputMode="decimal"
                value={accBalance} onChange={e => setAccBalance(e.target.value)}
                placeholder="0.00" className="muji-input" required />
            </div>
          </div>

          {accCurrency === lotCurrency && parseFloat(accBalance) > 0 && (
            <div>
              <label className="muji-header block mb-1">Tasa {lotCurrency}/{baseCurrency} del saldo inicial</label>
              <input type="number" step="any" inputMode="decimal"
                value={lotRate} onChange={e => setLotRate(e.target.value)}
                placeholder="0.00" className="muji-input" required />
            </div>
          )}

          {/* Instrumentos Asociados */}
          <InstrumentListEditor
            instrumentsList={instrumentsList}
            setInstrumentsList={setInstrumentsList}
          />

          {error && <p className="text-[12px] font-[500]" style={{ color: '#B8860B' }}>{error}</p>}

          <button type="submit"
            className="w-full py-3.5 text-[13px] font-[500] uppercase tracking-wider border mt-2 transition-colors"
            style={{ background: 'transparent', color: '#1A1A1A', borderColor: '#1A1A1A' }}>
            Crear Cuenta
          </button>
        </form>
      </div>
    </>
  );
}

/* ── SUB-COMPONENTE: Formulario para EDITAR Cuenta ── */
function EditAccountForm({ account, institutions, onUpdated, onCancel }) {
  const [accName, setAccName] = useState(account.name || '');
  const [accBalance] = useState(account.balance.toString());
  const [accCurrency, setAccCurrency] = useState(account.currency);
  const [accType, setAccType] = useState(account.type);

  const dbCurrencies = useLiveQuery(() => db.currencies.toArray()) || [];
  const baseCurrencyObj = useLiveQuery(() => db.app_config.get('baseCurrency'));
  const lotCurrencyObj = useLiveQuery(() => db.app_config.get('lotCurrency'));
  const baseCurrency = baseCurrencyObj?.value || '';
  const lotCurrency = lotCurrencyObj?.value || '';
  const activeCurrencies = dbCurrencies.filter(c => c.isActive || c.code === account.currency);

  const [selectedInstOption, setSelectedInstOption] = useState(account.institutionId.toString());
  const [newInstName, setNewInstName] = useState('');
  const [instType, setInstType] = useState('BANK');
  const [instrumentsList, setInstrumentsList] = useState([]);
  const [error, setError] = useState('');
  const [showReconciliation, setShowReconciliation] = useState(false);
  const [actualBalance, setActualBalance] = useState('');
  const [reconciliationDate, setReconciliationDate] = useState(getTodayInputValue);
  const [reconciliationDescription, setReconciliationDescription] = useState('');
  const [positiveLotCost, setPositiveLotCost] = useState('');
  const [reconciliationError, setReconciliationError] = useState('');

  const parsedActualBalance = parseFloat(actualBalance);
  const reconciliationDifference = Number.isFinite(parsedActualBalance) ? parsedActualBalance - account.balance : null;

  // Fetch associated instruments on load
  useEffect(() => {
    const fetchInstruments = async () => {
      const data = await db.instruments.where('accountId').equals(account.id).toArray();
      setInstrumentsList(data.map(i => ({
        id: i.id,
        type: i.type,
        alias: i.alias,
        feePercentage: i.feePercentage || 0,
        feeFixed: i.feeFixed || 0
      })));
    };
    fetchInstruments();

    const fetchInstDetails = async () => {
      const inst = await db.institutions.get(account.institutionId);
      if (inst) setInstType(inst.type);
    };
    fetchInstDetails();
  }, [account]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    if (!accName.trim()) { setError('Escribe un nombre o alias para la cuenta'); return; }
    const bal = parseFloat(accBalance);
    if (isNaN(bal)) { setError('Balance inválido'); return; }

    try {
      let finalInstId;
      if (selectedInstOption === 'new') {
        if (!newInstName.trim()) { setError('Escribe el nombre de la nueva institución'); return; }
        finalInstId = await db.institutions.add({
          name: newInstName.trim(),
          type: instType,
          country: 'VE'
        });
      } else {
        finalInstId = parseInt(selectedInstOption);
      }

      await db.accounts.update(account.id, {
        institutionId: finalInstId,
        name: accName.trim(),
        type: accType
      });

      // Actualizar instrumentos (borrado e inserción limpia)
      await db.instruments.where('accountId').equals(account.id).delete();
      for (const inst of instrumentsList) {
        await db.instruments.add({
          accountId: account.id,
          type: inst.type,
          alias: inst.alias.trim(),
          feePercentage: inst.feePercentage || 0,
          feeFixed: inst.feeFixed || 0,
          status: 'ACTIVE'
        });
      }

      onUpdated();
    } catch {
      setError('Error al actualizar la cuenta');
    }
  };

  const handleReconcile = async () => {
    setReconciliationError('');
    if (!Number.isFinite(parsedActualBalance)) {
      setReconciliationError('Ingresa el saldo real observado.');
      return;
    }
    if (!reconciliationDate) {
      setReconciliationError('Selecciona la fecha de conciliación.');
      return;
    }

    try {
      await reconcileAccountBalance(db, {
        accountId: account.id,
        actualBalance: parsedActualBalance,
        date: new Date(`${reconciliationDate}T12:00:00`),
        description: reconciliationDescription,
        positiveLotCostAmount: positiveLotCost ? parseFloat(positiveLotCost) : null,
      });
      setShowReconciliation(false);
      onUpdated();
    } catch (err) {
      setReconciliationError(err.message || 'No se pudo conciliar la cuenta.');
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4 animate-fade-in" id="edit-account-form">


      <div>
        <label className="muji-header block mb-1">Institución</label>
        <select
          value={selectedInstOption}
          onChange={e => setSelectedInstOption(e.target.value)}
          className="muji-input"
          required
        >
          {institutions.map(i => (
            <option key={i.id} value={i.id.toString()}>{i.name}</option>
          ))}
          <option value="new">+ Crear nueva institución...</option>
        </select>
      </div>

      {selectedInstOption === 'new' && (
        <div className="space-y-3 p-3 bg-[rgba(26,26,26,0.02)] border border-[rgba(0,0,0,0.05)] rounded animate-fade-in">
          <div>
            <label className="muji-header block mb-1">Nombre de la Institución</label>
            <input
              type="text"
              value={newInstName}
              onChange={e => setNewInstName(e.target.value)}
              placeholder="Ej. Banesco, Zinli"
              className="muji-input bg-transparent"
              required
            />
          </div>
          <div>
            <label className="muji-header block mb-1">Tipo de Institución</label>
            <select value={instType} onChange={e => setInstType(e.target.value)} className="muji-input bg-transparent">
              <option value="BANK">Banco</option>
              <option value="NEOBANK">Banco Digital</option>
              <option value="EXCHANGE">Exchange</option>
              <option value="HOT_WALLET">Hot Wallet</option>
              <option value="COLD_WALLET">Cold Wallet</option>
              <option value="CASH">Efectivo</option>
            </select>
          </div>
        </div>
      )}

      <div>
        <label className="muji-header block mb-1">Nombre de cuenta / Alias</label>
        <input
          type="text"
          value={accName}
          onChange={e => setAccName(e.target.value)}
          placeholder="Ej. Principal, Trading"
          className="muji-input"
          required
        />
      </div>

      <div>
        <label className="muji-header block mb-1">Tipo Cuenta</label>
        <select value={accType} onChange={e => setAccType(e.target.value)} className="muji-input">
          <option value="CHECKING">Corriente</option>
          <option value="SAVINGS">Ahorro</option>
          <option value="WALLET">Wallet Digital</option>
          <option value="CRYPTO_SPOT">Spot / Exchange</option>
          <option value="CRYPTO_FUND">Funding / Exchange</option>
          <option value="CASH">Efectivo</option>
        </select>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div>
          <label className="muji-header block mb-1">Divisa</label>
          <select value={accCurrency} disabled className="muji-input opacity-60">
            {activeCurrencies.map(c => (
              <option key={c.code} value={c.code}>{c.code}</option>
            ))}
          </select>
        </div>

        <div>
          <label className="muji-header block mb-1">Saldo</label>
          <input type="number" step="0.01" inputMode="decimal"
            value={accBalance} disabled
            className="muji-input opacity-60" required />
          <p className="mt-1 text-[9px] text-noria-muted">El saldo se modifica mediante movimientos, no desde la cuenta.</p>
        </div>
      </div>

      <button
        type="button"
        onClick={() => {
          setShowReconciliation(prev => !prev);
          setActualBalance('');
          setPositiveLotCost('');
          setReconciliationError('');
        }}
        className="w-full border border-[#647C78] px-3 py-2.5 font-mono text-[10px] font-[700] uppercase tracking-[0.12em] text-[#647C78]"
      >
        {showReconciliation ? 'Cancelar conciliación' : 'Conciliar saldo'}
      </button>

      {showReconciliation && (
        <div className="space-y-3 border border-[#647C78] p-3">
          <p className="text-[11px] text-noria-muted">
            Registra el saldo real. La diferencia quedará como un movimiento neutral y reversible.
          </p>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="muji-header block mb-1">Saldo real ({account.currency})</label>
              <input type="number" step="0.01" inputMode="decimal" value={actualBalance} onChange={e => setActualBalance(e.target.value)} className="muji-input" />
            </div>
            <div>
              <label className="muji-header block mb-1">Fecha</label>
              <input type="date" value={reconciliationDate} onChange={e => setReconciliationDate(e.target.value)} className="muji-input" />
            </div>
          </div>
          {reconciliationDifference !== null && Math.abs(reconciliationDifference) > 0.005 && (
            <div className="flex justify-between border-y border-[#1A1A1A]/15 py-2 font-mono text-[11px]">
              <span>Diferencia</span>
              <span style={{ color: reconciliationDifference > 0 ? '#4F8F58' : '#9F2F2D' }}>
                {reconciliationDifference > 0 ? '+' : ''}{formatAmountWithSymbol(reconciliationDifference, account.currency, dbCurrencies)}
              </span>
            </div>
          )}
          {account.currency === lotCurrency && reconciliationDifference > 0 && (
            <div>
              <label className="muji-header block mb-1">Costo total de la diferencia ({baseCurrency})</label>
              <input type="number" min="0" step="0.01" inputMode="decimal" value={positiveLotCost} onChange={e => setPositiveLotCost(e.target.value)} className="muji-input" />
            </div>
          )}
          <div>
            <label className="muji-header block mb-1">Descripción</label>
            <input type="text" value={reconciliationDescription} onChange={e => setReconciliationDescription(e.target.value)} placeholder="Ej. Corrección de saldo inicial estimado" className="muji-input" />
          </div>
          {reconciliationError && <p className="text-[11px] text-[#9F2F2D]">{reconciliationError}</p>}
          <button type="button" onClick={handleReconcile} className="w-full border border-[#1A1A1A] py-2.5 font-mono text-[10px] font-[700] uppercase tracking-[0.12em]">
            Confirmar conciliación
          </button>
        </div>
      )}

      {/* Instrumentos Asociados */}
      <InstrumentListEditor
        instrumentsList={instrumentsList}
        setInstrumentsList={setInstrumentsList}
      />

      {error && <p className="text-[12px] font-[500]" style={{ color: '#B8860B' }}>{error}</p>}

      <div className="flex space-x-2 pt-4">
        <button type="button" onClick={onCancel}
          className="flex-1 py-2 text-[12px] font-[500] uppercase tracking-wider border border-[rgba(26,26,26,0.15)] rounded-[6px]">
          Atrás
        </button>
        <button type="submit"
          className="flex-1 py-2 text-[12px] font-[500] uppercase tracking-wider border transition-colors"
          style={{ background: 'transparent', color: '#1A1A1A', borderColor: '#1A1A1A' }}>
          Guardar
        </button>
      </div>
    </form>
  );
}



/* ── Pantalla Principal ── */
function AccordionSection({ id, title, open, onToggle, action, children }) {
  return (
    <section id={id}>
      <div className="flex items-center justify-between py-3.5 border-b border-[#1A1A1A]">
        <button
          type="button"
          onClick={onToggle}
          className="flex items-center space-x-2 text-left focus:outline-none"
        >
          {open ? <ChevronUp size={14} strokeWidth={2} /> : <ChevronDown size={14} strokeWidth={2} />}
          <h2 className="text-[17px] font-[600] text-noria-text leading-tight">{title}</h2>
        </button>
        {action}
      </div>
      {open && <div className="pt-5 pb-7 animate-fade-in">{children}</div>}
    </section>
  );
}

function PatrimonioSummary({ summary, baseCurrency, currencies }) {
  const pct = (value) => summary.netWorth > 0 ? Math.round((value / summary.netWorth) * 100) : 0;
  const rows = [
    ['Efectivo', summary.cash],
    ['Bancos', summary.banks],
    ['Wallets', summary.wallets],
    ['Metas', summary.goals],
  ];

  return (
    <div className="border-2 border-[#1A1A1A] p-5 font-mono text-noria-text bg-transparent">
      <div className="flex items-start justify-between gap-3 mb-6">
        <p className="text-[10px] font-[700] tracking-[0.16em] uppercase opacity-55">RESUMEN GLOBAL</p>
        <span className="border border-[#1A1A1A] px-2 py-1 text-[9px] font-[700] tracking-[0.12em] uppercase leading-none">{baseCurrency} BASE</span>
      </div>
      <p className="text-[11px] font-[700] uppercase tracking-[0.12em] opacity-70">Patrimonio Neto</p>
      <p className="font-sans text-[38px] font-[600] tracking-normal leading-none mt-1 mb-6">{formatAmountWithSymbol(summary.netWorth, baseCurrency, currencies)}</p>
      <div className="border-t border-[#1A1A1A] pt-4">
      <p className="text-[10px] font-[700] uppercase tracking-[0.12em] opacity-60 mb-2">Distribucion</p>
      <div className="space-y-1.5 text-[12px]">
        {rows.map(([label, value]) => (
          <div key={label} className="flex justify-between gap-3">
            <span>{label}:</span>
            <span>{formatAmountWithSymbol(value, baseCurrency, currencies)} ({pct(value)}%)</span>
          </div>
        ))}
      </div>
      </div>
    </div>
  );
}

export default function AccountsScreen() {
  const location = useLocation();
  const [showAddAccModal, setShowAddAccModal] = useState(false);
  const [showAddMacetaModal, setShowAddMacetaModal] = useState(false);
  const [showAddSourceModal, setShowAddSourceModal] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [openSections, setOpenSections] = useState({
    summary: true,
    accounts: true,
    goals: true,
    sources: true,
  });

  // ID de la cuenta abierta en el Panel de detalle
  const [selectedAccountId, setSelectedAccountId] = useState(null);
  const [isEditingAccount, setIsEditingAccount] = useState(false);

  // Modal para distribuir saldo
  const [distributingMaceta, setDistributingMaceta] = useState(null);

  // Form Maceta states
  const [macetaName, setMacetaName] = useState('');
  const [macetaTarget, setMacetaTarget] = useState('');
  const [macetaTargetDate, setMacetaTargetDate] = useState('');
  const [macetaError, setMacetaError] = useState('');

  // Estados para Edición de Metas
  const [editingMaceta, setEditingMaceta] = useState(null);
  const [editMacetaName, setEditMacetaName] = useState('');
  const [editMacetaTarget, setEditMacetaTarget] = useState('');
  const [editMacetaTargetDate, setEditMacetaTargetDate] = useState('');
  const [showEditMacetaModal, setShowEditMacetaModal] = useState(false);

  // Form Source states
  const [sourceName, setSourceName] = useState('');
  const [sourceIncomeTypeId, setSourceIncomeTypeId] = useState('');

  // Estados para Edición de Fuentes de Ingreso
  const [editingSource, setEditingSource] = useState(null);
  const [editSourceName, setEditSourceName] = useState('');
  const [editSourceIncomeTypeId, setEditSourceIncomeTypeId] = useState('');
  const [showEditSourceModal, setShowEditSourceModal] = useState(false);

  // Form Anchor states (Edición en Presupuesto)
  const [editingAnchor, setEditingAnchor] = useState(null);
  const [editAnchorName, setEditAnchorName] = useState('');
  const [editAnchorAmount, setEditAnchorAmount] = useState('');
  const [editAnchorDueDate, setEditAnchorDueDate] = useState('');
  const [editAnchorAccountId, setEditAnchorAccountId] = useState('');
  const [editAnchorTagId, setEditAnchorTagId] = useState('');
  const [showEditAnchorModal, setShowEditAnchorModal] = useState(false);

  // Form para crear nueva plantilla de gasto fijo (desde pestaña Presupuesto)
  const [showAddAnchorMasterModal, setShowAddAnchorMasterModal] = useState(false);
  const [anchorName, setAnchorName] = useState('');
  const [anchorAmount, setAnchorAmount] = useState('');
  const [anchorAccountId, setAnchorAccountId] = useState('');
  const [anchorDueDate, setAnchorDueDate] = useState('');
  const [anchorTagId, setAnchorTagId] = useState('');

  // Dexie Queries
  const institutions = useLiveQuery(() => db.institutions.toArray()) || [];
  const accounts = useLiveQuery(() => db.accounts.toArray()) || [];
  const instruments = useLiveQuery(() => db.instruments.toArray()) || [];
  const macetas = useLiveQuery(() => db.macetas.toArray()) || [];
  const macetaAllocations = useLiveQuery(() => db.maceta_allocations.toArray()) || [];
  const incomeSources = useLiveQuery(() => db.income_sources.toArray()) || [];
  const incomeTypes = useLiveQuery(() => db.income_types.orderBy('name').toArray()) || [];
  const anchors = useLiveQuery(() => db.anchors.toArray()) || [];
  const transactions = useLiveQuery(() => db.transactions.toArray()) || [];
  const tags = useLiveQuery(() => db.tags.orderBy('name').toArray()) || [];
  const lots = useLiveQuery(() => db.lots.toArray()) || [];
  const dbCurrencies = useLiveQuery(() => db.currencies.toArray()) || [];
  const baseCurrencyObj = useLiveQuery(() => db.app_config.get('baseCurrency'));
  const baseCurrency = baseCurrencyObj?.value || '';

  const activeAccounts = accounts.filter(a => !a.isArchived);
  const archivedAccounts = accounts.filter(a => a.isArchived);
  const excludedCurrencies = [...new Set(activeAccounts
    .filter(account => Math.abs(account.balance) > 0.005 && convertAmountToBase(account.balance, account.currency, baseCurrency, lots, dbCurrencies) === null)
    .map(account => account.currency))];

  const getAccountBalanceInBase = (acc) => convertAmountToBase(acc.balance, acc.currency, baseCurrency, lots, dbCurrencies) ?? 0;
  const toggleSection = (key) => setOpenSections(prev => ({ ...prev, [key]: !prev[key] }));
  const defaultIncomeType = incomeTypes.find(type => type.legacyKey === 'OTHER') || incomeTypes[0] || null;
  const resolveIncomeTypeId = (source) => {
    if (source?.incomeTypeId) return source.incomeTypeId.toString();
    const fromLegacy = incomeTypes.find(type => type.legacyKey === source?.type);
    return (fromLegacy || defaultIncomeType)?.id?.toString() || '';
  };
  const legacyTypeFromIncomeTypeId = (id) => incomeTypes.find(type => type.id.toString() === id)?.legacyKey || 'OTHER';

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    if (params.get('section') !== 'goals') return;

    setOpenSections(prev => ({ ...prev, goals: true }));
    window.requestAnimationFrame(() => {
      document.getElementById('patrimonio-goals-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }, [location.search]);

  useEffect(() => {
    if (!defaultIncomeType) return;
    if (!sourceIncomeTypeId) setSourceIncomeTypeId(defaultIncomeType.id.toString());
  }, [defaultIncomeType, sourceIncomeTypeId]);

  const allocationsByAccount = macetaAllocations.reduce((map, allocation) => {
    map[allocation.accountId] = (map[allocation.accountId] || 0) + allocation.amount;
    return map;
  }, {});
  const goalsDistribution = macetaAllocations.reduce((sum, allocation) => sum + allocation.amount, 0);
  const accountCategory = (account) => {
    const institution = institutions.find(i => i.id === account.institutionId);
    const instType = institution?.type;
    if (instType === 'CASH' || account.type === 'CASH') return 'cash';
    if (['EXCHANGE', 'HOT_WALLET', 'COLD_WALLET'].includes(instType) || ['WALLET', 'CRYPTO_SPOT', 'CRYPTO_FUND'].includes(account.type)) return 'wallets';
    return 'banks';
  };
  const patrimonioSummary = activeAccounts.reduce((summary, account) => {
    const category = accountCategory(account);
    const allocated = allocationsByAccount[account.id] || 0;
    const availableBalance = Math.max(0, account.balance - allocated);
    const availableBalanceBase = getAccountBalanceInBase({ ...account, balance: availableBalance });
    const balanceBase = getAccountBalanceInBase(account);
    summary.netWorth += balanceBase;
    summary[category] += availableBalanceBase;
    return summary;
  }, { netWorth: 0, cash: 0, banks: 0, wallets: 0, goals: goalsDistribution });

  // Active / Selected Account properties
  const selectedAccount = useLiveQuery(async () => {
    if (!selectedAccountId) return null;
    return await db.accounts.get(selectedAccountId);
  }, [selectedAccountId]);

  // Selected Account Institution
  const selectedAccountInstitution = useLiveQuery(async () => {
    if (!selectedAccount) return null;
    return await db.institutions.get(selectedAccount.institutionId);
  }, [selectedAccount]);

  // Selected Account Instruments
  const selectedAccountInstruments = useLiveQuery(async () => {
    if (!selectedAccountId) return [];
    return await db.instruments.where('accountId').equals(selectedAccountId).toArray();
  }, [selectedAccountId]) || [];

  // Selected Account Transactions (Recent 10)
  const recentTransactions = useLiveQuery(async () => {
    if (!selectedAccountId) return [];
    return await db.transactions
      .where('accountId').equals(selectedAccountId)
      .reverse()
      .limit(10)
      .toArray();
  }, [selectedAccountId]) || [];

  // ── Computed: maceta preview ──
  const macetaTargetAmt = parseFloat(macetaTarget) || 0;
  const macetaCurrentAmt = 0;
  const macetaRemaining = macetaTargetAmt;
  const macetaMonthlyContrib = (() => {
    if (!macetaTargetDate) return null;
    const now = new Date();
    const target = new Date(macetaTargetDate + '-15');
    const months = Math.max(1, (target.getFullYear() - now.getFullYear()) * 12 + (target.getMonth() - now.getMonth()));
    return macetaTargetAmt > 0 ? macetaTargetAmt / months : 0;
  })();

  const handleToggleArchiveAccount = async (accId, currentStatus) => {
    const updatedStatus = !currentStatus;
    await db.accounts.update(accId, { isArchived: updatedStatus });
    setSelectedAccountId(null);
  };

  const handleDeleteAccountSafe = async (accId, name) => {
    try {
      const count = await db.transactions.where('accountId').equals(accId).count();
      if (count > 0) {
        alert(`No se puede eliminar la cuenta "${name}" porque contiene transacciones históricas asociadas (${count} registradas). Para no perder tu historial financiero e homeostasis, por favor utiliza la opción 'Archivar Cuenta'.`);
        return;
      }

      if (confirm(`¿Estás seguro de eliminar físicamente la cuenta "${name}"? Esta acción no se puede deshacer.`)) {
        await db.accounts.delete(accId);
        setSelectedAccountId(null);
      }
    } catch {
      alert('Error al verificar transacciones de la cuenta');
    }
  };

  const handleCreateMaceta = async (e) => {
    e.preventDefault(); setMacetaError('');
    const target = parseFloat(macetaTarget);
    if (isNaN(target) || target <= 0) { setMacetaError('Monto objetivo inválido'); return; }
    try {
      await db.macetas.add({
        name: macetaName.trim(),
        targetAmount: target,
        currentAmount: 0,
        currency: baseCurrency,
        targetDate: macetaTargetDate || null,
        monthlyContribution: 0,
        priority: 1,
        status: 'ACTIVE',
      });
      setShowAddMacetaModal(false);
      setMacetaName(''); setMacetaTarget(''); setMacetaTargetDate('');
    } catch { setMacetaError('Error al crear la meta'); }
  };

  const handleCreateSource = async (e) => {
    e.preventDefault();
    if (!sourceName.trim()) return;
    const exists = incomeSources.find(s => s.name.toLowerCase() === sourceName.trim().toLowerCase());
    const selectedIncomeTypeId = sourceIncomeTypeId || defaultIncomeType?.id?.toString() || '';
    if (!exists) {
      await db.income_sources.add({
        name: sourceName.trim(),
        type: legacyTypeFromIncomeTypeId(selectedIncomeTypeId),
        incomeTypeId: selectedIncomeTypeId ? parseInt(selectedIncomeTypeId, 10) : null,
        tagId: null,
        isActive: true
      });
    }
    setSourceName('');
    setSourceIncomeTypeId('');
    setShowAddSourceModal(false);
  };

  const handleDeleteMaceta = async (id, name) => {
    const msg = `¿Eliminar permanentemente la meta "${name}"?
Esta acción eliminará todas las aportaciones mensuales programadas (ahorros) vinculadas a ella y liberará los saldos retenidos.`;
    if (!confirm(msg)) return;

    try {
      await db.transaction('rw', [db.maceta_allocations, db.macetas, db.anchors], async () => {
        // 1. Borrar asignaciones (macetaId está indexado)
        await db.maceta_allocations.where('macetaId').equals(id).delete();

        // 2. Borrar anclas asociadas en memoria (ya que macetaId no está indexado en la tabla anchors)
        const allAnchors = await db.anchors.toArray();
        const anchorsToRemove = allAnchors.filter(a => a.macetaId === id);
        for (const a of anchorsToRemove) {
          await db.anchors.delete(a.id);
        }

        // 3. Borrar la meta
        await db.macetas.delete(id);
      });
    } catch (err) {
      console.error(err);
      alert('Error al eliminar la meta y sus aportaciones asociadas');
    }
  };

  const handleEditMacetaClick = (maceta) => {
    setEditingMaceta(maceta);
    setEditMacetaName(maceta.name);
    setEditMacetaTarget(maceta.targetAmount.toString());
    setEditMacetaTargetDate(maceta.targetDate || '');
    setShowEditMacetaModal(true);
  };

  const handleUpdateMaceta = async (e) => {
    e.preventDefault();
    if (!editingMaceta) return;
    const targetVal = parseFloat(editMacetaTarget);
    if (isNaN(targetVal) || targetVal <= 0) { alert('Monto objetivo inválido'); return; }

    try {
      await db.macetas.update(editingMaceta.id, {
        name: editMacetaName.trim(),
        targetAmount: targetVal,
        targetDate: editMacetaTargetDate || null
      });
      setShowEditMacetaModal(false);
      setEditingMaceta(null);
    } catch (err) {
      alert('Error al actualizar la meta');
    }
  };

  const handleProgramSavings = async (maceta, suggestedAmount) => {
    try {
      const amt = parseFloat(suggestedAmount);
      if (isNaN(amt) || amt <= 0) return;

      const anchorName = `Ahorro: ${maceta.name}`;
      
      const exists = await db.anchors.where('name').equals(anchorName).first();
      if (exists) {
        alert(`Ya tienes un ahorro mensual programado para esta meta como "${anchorName}" ($${fmt(exists.amount)}/mes).`);
        return;
      }

      await addAnchorTemplateWithCurrentInstances(db, {
        name: anchorName,
        type: 'SAVE',
        amount: amt,
        currency: maceta.currency,
        accountId: null,
        macetaId: maceta.id,
        nextDueDate: new Date().toISOString().slice(0, 7) + '-01',
        status: 'PENDING',
        pillar: 'SAVE',
        frequencyInterval: 1,
        frequencyUnit: 'MONTHS'
      });

      alert(`Gasto fijo de ahorro "${anchorName}" programado correctamente con un aporte mensual de $${fmt(amt)}.`);
    } catch (err) {
      alert('Error al programar el gasto fijo de ahorro');
    }
  };

  const handleEditSourceClick = (src) => {
    setEditingSource(src);
    setEditSourceName(src.name);
    setEditSourceIncomeTypeId(resolveIncomeTypeId(src));
    setShowEditSourceModal(true);
  };

  const handleUpdateSource = async (e) => {
    e.preventDefault();
    if (!editingSource) return;
    if (!editSourceName.trim()) return;

    try {
      const selectedIncomeTypeId = editSourceIncomeTypeId || defaultIncomeType?.id?.toString() || '';
      await db.transaction('rw', [db.income_sources, db.transactions], async () => {
        await db.income_sources.update(editingSource.id, {
          name: editSourceName.trim(),
          type: legacyTypeFromIncomeTypeId(selectedIncomeTypeId),
          incomeTypeId: selectedIncomeTypeId ? parseInt(selectedIncomeTypeId, 10) : null,
          tagId: null
        });

        const relatedTransactions = await db.transactions.where('incomeSourceId').equals(editingSource.id).toArray();
        for (const tx of relatedTransactions) {
          if (tx.type === 'IN') await db.transactions.update(tx.id, { tagId: null });
        }
      });
      setShowEditSourceModal(false);
      setEditingSource(null);
    } catch (err) {
      alert('Error al actualizar la fuente de ingreso');
    }
  };

  const handleDeleteSource = async (id, name) => {
    if (!confirm(`¿Eliminar la fuente "${name}"?`)) return;
    await db.income_sources.delete(id);
  };

  const handleEditAnchorClick = (anchor) => {
    setEditingAnchor(anchor);
    setEditAnchorName(anchor.name);
    setEditAnchorAmount(anchor.amount.toString());
    let formattedDate = '';
    if (anchor.nextDueDate) {
      const d = anchor.nextDueDate instanceof Date ? anchor.nextDueDate : new Date(anchor.nextDueDate);
      formattedDate = d.toISOString().slice(0, 10);
    }
    setEditAnchorDueDate(formattedDate);
    setEditAnchorAccountId(anchor.accountId ? anchor.accountId.toString() : '');
    setEditAnchorTagId(anchor.tagId ? anchor.tagId.toString() : '');
    setShowEditAnchorModal(true);
  };

  const handleUpdateAnchor = async (e) => {
    e.preventDefault();
    if (!editingAnchor) return;
    const amt = parseFloat(editAnchorAmount);
    if (isNaN(amt) || amt <= 0) { alert('Monto inválido'); return; }

    try {
      const parsedAccountId = editAnchorAccountId ? parseInt(editAnchorAccountId) : null;
      const parsedDueDate = editAnchorDueDate ? new Date(editAnchorDueDate + 'T12:00:00') : null;
      const isSavingsAnchor = editingAnchor.pillar === 'SAVE';
      const selectedTag = tags.find(tag => tag.id === parseInt(editAnchorTagId));
      if (!isSavingsAnchor && !selectedTag?.pillar) { alert('Selecciona una categoría con pilar'); return; }
      const resolvedPillar = isSavingsAnchor ? 'SAVE' : selectedTag.pillar;
      const normalizedTagId = isSavingsAnchor ? null : selectedTag.id;

      // 1. Actualizar la plantilla
      await db.anchors.update(editingAnchor.id, {
        name: editAnchorName.trim(),
        amount: amt,
        pillar: resolvedPillar,
        accountId: parsedAccountId,
        tagId: normalizedTagId,
        nextDueDate: parsedDueDate
      });

      // 2. Propagar a las instancias activas de este mes
      const now = new Date();
      const startOfCurrentMonth = new Date(now.getFullYear(), now.getMonth(), 1);
      const endOfCurrentMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);

      const activeInstances = anchors.filter(a => 
        a.isTemplate === false && 
        a.parentAnchorId === editingAnchor.id && 
        a.status === 'PENDING'
      );
      const childInstances = anchors.filter(a =>
        a.isTemplate === false &&
        a.parentAnchorId === editingAnchor.id
      );

      for (const inst of activeInstances) {
        const instDate = inst.nextDueDate instanceof Date ? inst.nextDueDate : new Date(inst.nextDueDate);
        if (instDate >= startOfCurrentMonth && instDate <= endOfCurrentMonth) {
          await db.anchors.update(inst.id, {
            name: editAnchorName.trim(),
            amount: amt,
            pillar: resolvedPillar,
            accountId: parsedAccountId,
            tagId: normalizedTagId
          });
        }
      }

      for (const inst of childInstances) {
        await db.anchors.update(inst.id, { tagId: normalizedTagId });
      }

      const relatedAnchorIds = [editingAnchor.id, ...childInstances.map(inst => inst.id)];
      const relatedTransactions = await db.transactions.where('anchorId').anyOf(relatedAnchorIds).toArray();
      for (const tx of relatedTransactions) {
        if (tx.type === 'OUT') await db.transactions.update(tx.id, { tagId: normalizedTagId, pillar: resolvedPillar });
      }
      await syncAnchorTemplateCurrentInstances(db, editingAnchor.id);

      setShowEditAnchorModal(false);
      setEditingAnchor(null);
    } catch {
      alert('Error al actualizar el gasto programado');
    }
  };

  const handleToggleArchiveAnchor = async (anchor) => {
    try {
      const newArchivedState = !anchor.isArchived;
      await db.anchors.update(anchor.id, { isArchived: newArchivedState });
      
      if (newArchivedState) {
        const now = new Date();
        const startOfCurrentMonth = new Date(now.getFullYear(), now.getMonth(), 1);
        const endOfCurrentMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);

        const pendingInstancesThisMonth = anchors.filter(a => 
          a.isTemplate === false && 
          a.parentAnchorId === anchor.id && 
          a.status === 'PENDING'
        );

        for (const inst of pendingInstancesThisMonth) {
          const instDate = inst.nextDueDate instanceof Date ? inst.nextDueDate : new Date(inst.nextDueDate);
          if (instDate >= startOfCurrentMonth && instDate <= endOfCurrentMonth) {
            await db.anchors.delete(inst.id);
          }
        }
      }
    } catch {
      alert('Error al cambiar el estado del gasto programado');
    }
  };

  const handleDeleteAnchorMaster = async (anchor) => {
    const confirmMsg = anchor.pillar === 'SAVE' 
      ? `¿Eliminar permanentemente la meta y plantilla de ahorro "${anchor.name}"?`
      : `¿Eliminar permanentemente la plantilla de gasto fijo "${anchor.name}"?`;
    if (!confirm(confirmMsg)) return;

    try {
      await db.anchors.delete(anchor.id);
      const pendingInstances = anchors.filter(a => 
        a.isTemplate === false && 
        a.parentAnchorId === anchor.id && 
        a.status === 'PENDING'
      );
      for (const inst of pendingInstances) {
        await db.anchors.delete(inst.id);
      }
    } catch {
      alert('Error al eliminar el gasto programado');
    }
  };

  const handleCreateAnchorMaster = async (e) => {
    e.preventDefault();
    const amt = parseFloat(anchorAmount);
    if (isNaN(amt) || amt <= 0) { alert('Monto inválido'); return; }
    if (!anchorAccountId) { alert('Selecciona una cuenta'); return; }
    const selectedTag = tags.find(tag => tag.id === parseInt(anchorTagId));
    if (!selectedTag?.pillar) { alert('Selecciona una categoría con pilar'); return; }
    const selectedAcc = accounts.find(a => a.id.toString() === anchorAccountId);
    
    try {
      await addAnchorTemplateWithCurrentInstances(db, {
        name: anchorName.trim(),
        type: 'FIXED',
        amount: amt,
        currency: selectedAcc.currency,
        accountId: parseInt(anchorAccountId),
        tagId: selectedTag.id,
        nextDueDate: anchorDueDate ? new Date(anchorDueDate + 'T12:00:00') : new Date(),
        status: 'PENDING',
        pillar: selectedTag.pillar
      });
      setShowAddAnchorMasterModal(false);
      setAnchorName(''); setAnchorAmount(''); setAnchorDueDate(''); setAnchorAccountId(''); setAnchorTagId('');
    } catch {
      alert('Error al crear plantilla de gasto fijo');
    }
  };

  const handleDeleteTransaction = async (tx) => {
    if (!confirm('¿Seguro que deseas eliminar esta transacción permanentemente? Se revertirá su impacto en los balances.')) return;
    try {
      await deleteTransactionSafely(db, tx);
    } catch (err) {
      alert(err.message || 'Error al revertir la transacción');
    }
  };

  const handleUpdateTransaction = async (txId, updatedFields) => {
    try {
      await updateTransactionSafely(db, txId, updatedFields);
    } catch (err) {
      alert(err.message || 'Error al actualizar la transacción');
      return false;
    }
  };

  return (
    <div className="min-h-screen pb-32 pt-16 flex flex-col md:flex-row md:max-w-6xl md:mx-auto" style={{ background: '#F5F2ED' }}>

      {/* ── Main content (left side on PC) ── */}
      <div className="flex-1 w-full max-w-md mx-auto px-6">
        <Header title="Patrimonio" />

        <div className="mt-4">

          {excludedCurrencies.length > 0 && (
            <p className="mb-4 border border-[#B8860B] p-3 text-[10px] leading-relaxed text-[#8A6508]">
              No incluidos en el patrimonio consolidado de {baseCurrency}: {excludedCurrencies.join(', ')}.
            </p>
          )}

          <AccordionSection
            id="patrimonio-summary-section"
            title="Resumen"
            open={openSections.summary}
            onToggle={() => toggleSection('summary')}
          >
            <PatrimonioSummary summary={patrimonioSummary} baseCurrency={baseCurrency} currencies={dbCurrencies} />
          </AccordionSection>

          <AccordionSection
            id="patrimonio-accounts-section"
            title="Cuentas"
            open={openSections.accounts}
            onToggle={() => toggleSection('accounts')}
            action={(
              <button
                id="add-btn-accounts"
                onClick={() => {
                  setIsEditingAccount(false);
                  setShowAddAccModal(true);
                }}
                className="flex items-center space-x-1 focus:outline-none"
                style={{ color: '#647C78', fontSize: '11px', fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', fontFamily: 'Space Mono, monospace' }}
              >
                <Plus size={12} strokeWidth={2} />
                <span>Añadir</span>
              </button>
            )}
          >
          <CuentasFuentesTab
            institutions={institutions}
            accounts={activeAccounts}
            instruments={instruments}
            onSelectAccount={(id) => {
              setSelectedAccountId(id);
              setIsEditingAccount(false);
            }}
            onAddAccount={() => {
              setIsEditingAccount(false);
              setShowAddAccModal(true);
            }}
            showArchived={showArchived}
            setShowArchived={setShowArchived}
            archivedAccounts={archivedAccounts}
            incomeSources={incomeSources}
            onAddSource={() => setShowAddSourceModal(true)}
            onEditSource={handleEditSourceClick}
            onDeleteSource={handleDeleteSource}
            showSources={false}
            selectedAccountId={selectedAccountId}
          />
          </AccordionSection>

          <AccordionSection
            id="patrimonio-goals-section"
            title="Metas de ahorro"
            open={openSections.goals}
            onToggle={() => toggleSection('goals')}
            action={(
              <button
                id="add-btn-goals"
                onClick={() => { setMacetaError(''); setShowAddMacetaModal(true); }}
                className="flex items-center space-x-1 focus:outline-none"
                style={{ color: '#647C78', fontSize: '11px', fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', fontFamily: 'Space Mono, monospace' }}
              >
                <Plus size={12} strokeWidth={2} />
                <span>Nueva meta</span>
              </button>
            )}
          >
          <MetasTab
            macetas={macetas}
            accounts={activeAccounts}
            macetaAllocations={macetaAllocations}
            anchors={anchors}
            onAddMaceta={() => { setMacetaError(''); setShowAddMacetaModal(true); }}
            onEditMaceta={handleEditMacetaClick}
            onDeleteMaceta={handleDeleteMaceta}
            onDistribute={setDistributingMaceta}
            onProgramSavings={handleProgramSavings}
          />
          </AccordionSection>

          <AccordionSection
            id="patrimonio-sources-section"
            title="Fuentes de ingreso"
            open={openSections.sources}
            onToggle={() => toggleSection('sources')}
            action={(
              <button
                id="add-btn-sources"
                onClick={() => setShowAddSourceModal(true)}
                className="flex items-center space-x-1 focus:outline-none"
                style={{ color: '#647C78', fontSize: '11px', fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', fontFamily: 'Space Mono, monospace' }}
              >
                <Plus size={12} strokeWidth={2} />
                <span>Añadir</span>
              </button>
            )}
          >
          <FuentesIngresoSection
            incomeSources={incomeSources}
            incomeTypes={incomeTypes}
            onAddSource={() => setShowAddSourceModal(true)}
            onEditSource={handleEditSourceClick}
            onDeleteSource={handleDeleteSource}
          />
          </AccordionSection>
        </div>
      </div>

      {/* ── PC lateral Drawer Panel / Mobile Bottom Sheet (Unified UI) ── */}
      {selectedAccountId && selectedAccount && (
        <>
          {/* Overlay on mobile, pointer-events-none on desktop */}
          <div
            className="fixed inset-0 bg-[rgba(26,26,26,0.12)] z-40 md:hidden"
            onClick={() => setSelectedAccountId(null)}
          />

          {/* Panel Container (Slides up on mobile, slides from right or remains fixed on PC) */}
          <div
            id="account-drawer-panel"
            className="fixed bottom-0 left-0 right-0 z-50 bg-[#F5F2ED] border-t border-[rgba(0,0,0,0.07)] md:relative md:bottom-auto md:left-auto md:right-auto md:z-0 md:border-t-0 md:border-l md:w-96 md:min-h-[80vh] md:flex md:flex-col flex flex-col rounded-t-[20px] md:rounded-none max-h-[85vh] md:max-h-none overflow-y-auto animate-slide-up"
            style={{ boxShadow: window.innerWidth < 768 ? '0 -8px 40px rgba(0,0,0,0.08)' : 'none' }}
          >
            {/* Mobile handle drag indicator */}
            <div className="flex justify-center pt-3 pb-2 md:hidden">
              <div className="w-8 h-[3px] rounded-full bg-[rgba(26,26,26,0.12)]" />
            </div>

            {/* Header */}
            <div className="px-6 pt-4 pb-3 flex justify-between items-center border-b border-[rgba(0,0,0,0.05)]">
              <h4 className="text-[15px] font-[500] uppercase tracking-wider text-noria-muted">
                {isEditingAccount ? 'Editar Cuenta' : 'Detalle de Cuenta'}
              </h4>
              <button
                onClick={() => setSelectedAccountId(null)}
                className="text-noria-muted hover:text-noria-text p-1 focus:outline-none"
              >
                <X size={18} strokeWidth={1.5} />
              </button>
            </div>

            <div className="p-6 flex-1 space-y-6">
              {isEditingAccount ? (
                /* EDIT FORM COMPONENT */
                <EditAccountForm
                  account={selectedAccount}
                  institutions={institutions}
                  onUpdated={() => setIsEditingAccount(false)}
                  onCancel={() => setIsEditingAccount(false)}
                />
              ) : (
                /* VISOR / DETAILS */
                <div className="space-y-6 animate-fade-in" id="account-detail-visor">
                  {/* Account overview card */}
                  <div className="p-4 rounded-[8px] border border-[rgba(0,0,0,0.07)]" style={{ background: 'rgba(26,26,26,0.02)' }}>
                    <p className="label-section mb-1">{selectedAccountInstitution?.name || 'Institución'}</p>
                    <h3 className="text-title text-noria-text font-[400] leading-tight">{selectedAccount.name}</h3>
                    <p className="text-[28px] font-[300] text-noria-text mt-3">
                      {formatAmountWithSymbol(selectedAccount.balance, selectedAccount.currency, dbCurrencies)}
                    </p>
                    {(() => {
                      const committedInMacetas = macetaAllocations
                        .filter(a => a.accountId === selectedAccountId)
                        .reduce((sum, a) => sum + a.amount, 0);
                      const availableBalance = Math.max(0, selectedAccount.balance - committedInMacetas);

                      if (committedInMacetas === 0) return null;
                      return (
                        <div className="mt-2 pt-2 border-t border-[rgba(0,0,0,0.05)] text-[12px] space-y-0.5 text-noria-text/60">
                          <div className="flex justify-between font-mono">
                            <span>Comprometido:</span>
                             <span className="text-noria-amber font-[500]">{formatAmountWithSymbol(committedInMacetas, selectedAccount.currency, dbCurrencies)}</span>
                          </div>
                          <div className="flex justify-between font-mono">
                            <span>Disponible real:</span>
                             <span className="text-[#5C7A52] font-[500]">{formatAmountWithSymbol(availableBalance, selectedAccount.currency, dbCurrencies)}</span>
                          </div>
                        </div>
                      );
                    })()}
                    <div className="mt-4 flex space-x-2">
                      <span className="noria-pill" style={{ background: 'rgba(26,26,26,0.05)', color: 'rgba(26,26,26,0.6)' }}>
                        {selectedAccount.type}
                      </span>
                      <span className="noria-pill" style={{ background: 'rgba(26,26,26,0.05)', color: 'rgba(26,26,26,0.6)' }}>
                        {selectedAccount.currency}
                      </span>
                      {selectedAccount.isArchived && (
                        <span className="noria-pill bg-noria-amber/10 text-noria-amber">
                          Archivada
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Associated Instruments List in Details view */}
                  {selectedAccountInstruments.length > 0 && (
                    <div>
                      <h5 className="label-section mb-2">Instrumentos Vinculados</h5>
                      <div className="flex flex-wrap gap-2">
                        {selectedAccountInstruments.map(inst => (
                          <span
                            key={inst.id}
                            className="noria-pill"
                            style={{ background: 'rgba(26,26,26,0.04)', color: 'rgba(26,26,26,0.6)', textTransform: 'none' }}
                          >
                            {INSTRUMENT_TYPES.find(t => t.value === inst.type)?.label || inst.type}
                            {inst.alias && ` (${inst.alias})`}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Actions buttons */}
                  <div className="grid grid-cols-3 gap-2">
                    <button
                      onClick={() => setIsEditingAccount(true)}
                      className="flex flex-col items-center justify-center py-2.5 rounded border border-[rgba(26,26,26,0.10)] hover:bg-noria-text/2 transition-colors focus:outline-none"
                    >
                      <Pencil size={15} strokeWidth={1.5} style={{ color: 'rgba(26,26,26,0.6)' }} />
                      <span className="text-[9px] font-[500] uppercase tracking-wider mt-1.5" style={{ color: 'rgba(26,26,26,0.6)' }}>Editar</span>
                    </button>

                    <button
                      onClick={() => handleToggleArchiveAccount(selectedAccountId, selectedAccount.isArchived)}
                      className="flex flex-col items-center justify-center py-2.5 rounded border border-[rgba(26,26,26,0.10)] hover:bg-noria-text/2 transition-colors focus:outline-none"
                    >
                      {selectedAccount.isArchived ? (
                        <>
                          <ArchiveRestore size={15} strokeWidth={1.5} style={{ color: '#5C7A52' }} />
                          <span className="text-[9px] font-[500] uppercase tracking-wider mt-1.5" style={{ color: '#5C7A52' }}>Restaurar</span>
                        </>
                      ) : (
                        <>
                          <Archive size={15} strokeWidth={1.5} style={{ color: '#B8860B' }} />
                          <span className="text-[9px] font-[500] uppercase tracking-wider mt-1.5" style={{ color: '#B8860B' }}>Archivar</span>
                        </>
                      )}
                    </button>

                    <button
                      onClick={() => handleDeleteAccountSafe(selectedAccountId, selectedAccount.name)}
                      className="flex flex-col items-center justify-center py-2.5 rounded border border-[rgba(159,47,45,0.15)] hover:bg-noria-amber/5 transition-colors focus:outline-none"
                    >
                      <Trash2 size={15} strokeWidth={1.5} style={{ color: '#9F2F2D' }} />
                      <span className="text-[9px] font-[500] uppercase tracking-wider mt-1.5" style={{ color: '#9F2F2D' }}>Eliminar</span>
                    </button>
                  </div>

                  {/* Recent transactions section */}
                  <div>
                    <h5 className="label-section mb-3">Últimas Transacciones</h5>
                    {recentTransactions.length === 0 ? (
                      <p className="text-[12px] text-noria-muted py-4 text-center">Sin transacciones registradas</p>
                    ) : (
                      <div className="divide-y divide-noria-text/5">
                        {recentTransactions.map(t => (
                          <div key={t.id} className="py-2.5 flex justify-between items-center text-sm">
                            <div>
                              <p className="font-[400] text-noria-text text-[13px]">
                                {t.description || (
                                  t.type === 'IN' ? 'Ingreso' :
                                  t.type === 'TRANSFER_IN' ? 'Transferencia (Entrada)' :
                                  t.type === 'TRANSFER_OUT' ? 'Transferencia (Salida)' :
                                  t.type === 'BALANCE_ADJUSTMENT' ? 'Conciliación de saldo' : 'Gasto'
                                )}
                              </p>
                              <p className="text-[9px] text-noria-muted uppercase tracking-wider mt-0.5">
                                {new Date(t.date).toLocaleDateString('es-ES', { day: '2-digit', month: 'short' })}
                                {t.pillar && <span className="ml-1.5 font-[500]" style={{ color: t.pillar === 'NEED' ? '#5C7A52' : t.pillar === 'WANT' ? '#4A6475' : '#B8860B' }}>{t.pillar}</span>}
                              </p>
                            </div>
                            {(() => {
                              const isAdjustment = t.type === 'BALANCE_ADJUSTMENT';
                              const isIncome = t.type === 'IN' || t.type === 'TRANSFER_IN' || (isAdjustment && t.adjustmentAmount > 0);
                              return (
                                <span
                                  className="font-[500] text-[13px] flex items-center space-x-1"
                                  style={{ color: isAdjustment ? '#647C78' : isIncome ? '#5C7A52' : '#1A1A1A' }}
                                >
                                  {isIncome ? '+' : '-'}${fmt(t.amount)}
                                </span>
                              );
                            })()}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </>
      )}

      {/* ── MODALS (AccountsScreen local overlays) ── */}

      {/* Add Account Modal (Fully Encapsulated Component) */}
      {showAddAccModal && (
        <AddAccountModal
          onClose={() => setShowAddAccModal(false)}
          institutions={institutions}
          onCreated={() => setShowAddAccModal(false)}
        />
      )}

      {/* Add Maceta */}
      {showAddMacetaModal && (
        <>
          <div className="fixed inset-0 bg-[rgba(26,26,26,0.12)] z-40" onClick={() => setShowAddMacetaModal(false)} />
          <div className="fixed bottom-0 left-0 right-0 z-50 max-w-md mx-auto animate-slide-up overflow-y-auto"
            style={{ background: '#F5F2ED', borderRadius: '20px 20px 0 0', boxShadow: '0 -8px 40px rgba(0,0,0,0.08)', maxHeight: '90vh' }}>
            <form onSubmit={handleCreateMaceta} className="px-6 pt-4 pb-10 space-y-4" id="add-maceta-form">
              <div className="flex justify-center mb-2">
                <div className="w-8 h-[3px] rounded-full" style={{ background: 'rgba(26,26,26,0.12)' }} />
              </div>
              <div className="flex justify-between items-center">
                <h4 className="text-[16px] font-[400] text-noria-text">Nueva Meta de Ahorro</h4>
                <button type="button" id="close-add-maceta-modal" onClick={() => setShowAddMacetaModal(false)}
                  className="focus:outline-none p-1" style={{ color: 'rgba(26,26,26,0.4)' }}>✕</button>
              </div>

              <div>
                <label className="muji-header block mb-1">Nombre de la Meta</label>
                <input id="maceta-name" type="text" value={macetaName} onChange={e => setMacetaName(e.target.value)}
                  placeholder="Ej. Fondo de Emergencia" className="muji-input" required />
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="muji-header block mb-1">Objetivo ({baseCurrency})</label>
                  <input id="maceta-target" type="number" step="1" value={macetaTarget}
                    onChange={e => setMacetaTarget(e.target.value)} placeholder="1000" className="muji-input" required />
                </div>
                <div>
                  <label className="muji-header block mb-1">Fecha objetivo</label>
                  <input
                    id="maceta-target-date"
                    type="date"
                    value={macetaTargetDate}
                    onChange={e => setMacetaTargetDate(e.target.value)}
                    className="muji-input"
                    required
                  />
                </div>
              </div>

              {/* ── Preview card ── */}
              {macetaTargetAmt > 0 && (
                <div className="border border-[rgba(0,0,0,0.07)] rounded-[8px] p-4 space-y-3" style={{ background: 'rgba(92,122,82,0.05)' }} id="maceta-preview">
                  <p className="label-section" style={{ color: '#5C7A52' }}>Vista previa</p>
                  <div className="flex items-center justify-between">
                    <p className="text-[15px] font-[400] text-noria-text">{macetaName || 'Nueva Meta'}</p>
                    <Target size={14} strokeWidth={1.5} style={{ color: '#5C7A52' }} />
                  </div>
                  <div className="progress-track">
                    <div className="progress-fill" style={{ width: `0%`, background: '#5C7A52' }} />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <p className="label-section mb-0.5">Objetivo</p>
                      <p className="text-[14px] font-[400] text-noria-text">${fmt(macetaTargetAmt, 0)}</p>
                    </div>
                    {(() => {
                      if (!macetaTargetDate) return null;
                      const now = new Date();
                      const target = new Date(macetaTargetDate);
                      const months = Math.max(1, (target.getFullYear() - now.getFullYear()) * 12 + (target.getMonth() - now.getMonth()));
                      const contrib = macetaTargetAmt / months;
                      return (
                        <div>
                          <p className="label-section mb-0.5">Aporte mensual sugerido</p>
                          <p className="text-[14px] font-[400] style={{ color: '#5C7A52' }}">${fmt(contrib)}/mes</p>
                        </div>
                      );
                    })()}
                  </div>
                </div>
              )}


              {macetaError && <p className="text-[12px] font-[500]" style={{ color: '#B8860B' }} id="add-maceta-error">{macetaError}</p>}

              <button id="submit-new-maceta-btn" type="submit"
                className="w-full py-3.5 text-[13px] font-[500] uppercase tracking-wider border mt-2 transition-colors"
                style={{ background: 'transparent', color: '#1A1A1A', borderColor: '#1A1A1A' }}>
                Crear Meta
              </button>
            </form>
          </div>
        </>
      )}

      {/* Edit Maceta */}
      {showEditMacetaModal && editingMaceta && (
        <>
          <div className="fixed inset-0 bg-[rgba(26,26,26,0.12)] z-40" onClick={() => { setShowEditMacetaModal(false); setEditingMaceta(null); }} />
          <div className="fixed bottom-0 left-0 right-0 z-50 max-w-md mx-auto animate-slide-up overflow-y-auto"
            style={{ background: '#F5F2ED', borderRadius: '20px 20px 0 0', boxShadow: '0 -8px 40px rgba(0,0,0,0.08)', maxHeight: '90vh' }}>
            <form onSubmit={handleUpdateMaceta} className="px-6 pt-4 pb-10 space-y-4" id="edit-maceta-form">
              <div className="flex justify-center mb-2">
                <div className="w-8 h-[3px] rounded-full" style={{ background: 'rgba(26,26,26,0.12)' }} />
              </div>
              <div className="flex justify-between items-center">
                <h4 className="text-[16px] font-[400] text-noria-text">Editar Meta de Ahorro</h4>
                <button type="button" onClick={() => { setShowEditMacetaModal(false); setEditingMaceta(null); }}
                  className="focus:outline-none p-1" style={{ color: 'rgba(26,26,26,0.4)' }}>✕</button>
              </div>

              <div>
                <label className="muji-header block mb-1">Nombre de la Meta</label>
                <input type="text" value={editMacetaName} onChange={e => setEditMacetaName(e.target.value)}
                  className="muji-input" required />
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="muji-header block mb-1">Objetivo ({baseCurrency})</label>
                  <input type="number" step="1" value={editMacetaTarget}
                    onChange={e => setEditMacetaTarget(e.target.value)} className="muji-input" required />
                </div>
                <div>
                  <label className="muji-header block mb-1">Fecha objetivo</label>
                  <input
                    type="date"
                    value={editMacetaTargetDate}
                    onChange={e => setEditMacetaTargetDate(e.target.value)}
                    className="muji-input"
                    required
                  />
                </div>
              </div>

              {/* Vista previa de aporte sugerido */}
              {(() => {
                const targetAmt = parseFloat(editMacetaTarget) || 0;
                if (!editMacetaTargetDate || targetAmt <= 0) return null;
                const now = new Date();
                const target = new Date(editMacetaTargetDate + '-15');
                const months = Math.max(1, (target.getFullYear() - now.getFullYear()) * 12 + (target.getMonth() - now.getMonth()));
                const contrib = targetAmt / months;
                return (
                  <div className="border border-[rgba(0,0,0,0.07)] rounded-[8px] p-4 space-y-2 bg-[rgba(92,122,82,0.02)]">
                    <p className="label-section mb-0.5">Nuevo aporte sugerido recalculado</p>
                    <p className="text-[14px] font-[500] text-[#5C7A52] font-mono">${fmt(contrib)}/mes</p>
                  </div>
                );
              })()}

              <button type="submit"
                className="w-full py-3.5 text-[13px] font-[500] uppercase tracking-wider border mt-2 transition-colors"
                style={{ background: 'transparent', color: '#1A1A1A', borderColor: '#1A1A1A' }}>
                Guardar Cambios
              </button>
            </form>
          </div>
        </>
      )}

      {/* Add Income Source */}
      {showAddSourceModal && (
        <>
          <div className="fixed inset-0 bg-[rgba(26,26,26,0.12)] z-40" onClick={() => setShowAddSourceModal(false)} />
          <div className="fixed bottom-0 left-0 right-0 z-50 max-h-[88vh] max-w-md mx-auto animate-slide-up overflow-y-auto border-t-2 border-l-2 border-r-2 border-[#1A1A1A]"
            style={{ background: '#F5F2ED' }}>
            <form onSubmit={handleCreateSource} className="px-6 pt-4 pb-10 space-y-4" id="add-source-form">
              <div className="flex justify-center mb-2">
                <div className="w-8 h-[3px] rounded-full" style={{ background: 'rgba(26,26,26,0.12)' }} />
              </div>
              <div className="flex justify-between items-center">
                <h4 className="text-[16px] font-[400] text-noria-text">Nueva Fuente de Ingreso</h4>
                <button type="button" id="close-add-source-modal" onClick={() => setShowAddSourceModal(false)}
                  className="focus:outline-none p-1" style={{ color: 'rgba(26,26,26,0.4)' }}>✕</button>
              </div>
              <div>
                <label className="muji-header block mb-1">Nombre de la fuente</label>
                <input id="source-name" type="text" value={sourceName} onChange={e => setSourceName(e.target.value)}
                  placeholder="Ej. Estudio CKM Visualización" className="muji-input" autoFocus required />
              </div>
              <IncomeTypeSelect
                id="source-income-type"
                value={sourceIncomeTypeId || defaultIncomeType?.id?.toString() || ''}
                onChange={setSourceIncomeTypeId}
                incomeTypes={incomeTypes}
              />
              <button id="submit-new-source-btn" type="submit"
                className="w-full py-3.5 text-[13px] font-[500] uppercase tracking-wider border mt-2 transition-colors"
                style={{ background: 'transparent', color: '#1A1A1A', borderColor: '#1A1A1A' }}>
                Crear Fuente
              </button>
            </form>
          </div>
        </>
      )}

      {/* Edit Income Source */}
      {showEditSourceModal && editingSource && (
        <>
          <div className="fixed inset-0 bg-[rgba(26,26,26,0.12)] z-45" onClick={() => { setShowEditSourceModal(false); setEditingSource(null); }} />
          <div className="fixed bottom-0 left-0 right-0 z-50 max-w-md mx-auto animate-slide-up"
            style={{ background: '#F5F2ED', borderRadius: '20px 20px 0 0', boxShadow: '0 -8px 40px rgba(0,0,0,0.08)' }}>
            <form onSubmit={handleUpdateSource} className="px-6 pt-4 pb-10 space-y-4" id="edit-source-form">
              <div className="flex justify-center mb-2">
                <div className="w-8 h-[3px] rounded-full" style={{ background: 'rgba(26,26,26,0.12)' }} />
              </div>
              <div className="flex justify-between items-center">
                <h4 className="text-[16px] font-[400] text-noria-text">Editar Fuente de Ingreso</h4>
                <button type="button" onClick={() => { setShowEditSourceModal(false); setEditingSource(null); }}
                  className="focus:outline-none p-1" style={{ color: 'rgba(26,26,26,0.4)' }}>✕</button>
              </div>
              <div>
                <label className="muji-header block mb-1">Nombre de la fuente</label>
                <input type="text" value={editSourceName} onChange={e => setEditSourceName(e.target.value)}
                  className="muji-input" autoFocus required />
              </div>
              <IncomeTypeSelect
                id="edit-source-income-type"
                value={editSourceIncomeTypeId || defaultIncomeType?.id?.toString() || ''}
                onChange={setEditSourceIncomeTypeId}
                incomeTypes={incomeTypes}
              />
              <button type="submit"
                className="w-full py-3.5 text-[13px] font-[500] uppercase tracking-wider border mt-2 transition-colors"
                style={{ background: 'transparent', color: '#1A1A1A', borderColor: '#1A1A1A' }}>
                Guardar Cambios
              </button>
            </form>
          </div>
        </>
      )}
      {showAddAnchorMasterModal && (
        <>
          <div className="fixed inset-0 bg-[rgba(26,26,26,0.12)] z-40" onClick={() => setShowAddAnchorMasterModal(false)} />
          <div className="fixed bottom-0 left-0 right-0 z-50 max-w-md mx-auto animate-slide-up"
            style={{ background: '#F5F2ED', borderRadius: '20px 20px 0 0', boxShadow: '0 -8px 40px rgba(0,0,0,0.08)' }}>
            <form onSubmit={handleCreateAnchorMaster} className="px-6 pt-4 pb-10 space-y-4" id="add-anchor-master-form">
              <div className="flex justify-center mb-2">
                <div className="w-8 h-[3px] rounded-full" style={{ background: 'rgba(26,26,26,0.12)' }} />
              </div>

              <div className="flex justify-between items-center">
                <h4 className="text-[16px] font-[400] text-noria-text">Nuevo Gasto Fijo Recurrente</h4>
                <button type="button" onClick={() => setShowAddAnchorMasterModal(false)}
                  className="focus:outline-none p-1" style={{ color: 'rgba(26,26,26,0.4)' }}>✕</button>
              </div>

              <div>
                <label className="muji-header block mb-1">Nombre</label>
                <input type="text" value={anchorName} onChange={e => setAnchorName(e.target.value)}
                  placeholder="Ej. Alquiler, Condominio, Netflix" className="muji-input" required autoFocus />
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="muji-header block mb-1">Monto ({baseCurrency})</label>
                  <input type="number" step="0.01" inputMode="decimal"
                    value={anchorAmount} onChange={e => setAnchorAmount(e.target.value)}
                    placeholder="0.00" className="muji-input" required />
                </div>
                <div>
                  <label className="muji-header block mb-1">Primer Vencimiento</label>
                  <input type="date" value={anchorDueDate}
                    onChange={e => setAnchorDueDate(e.target.value)} className="muji-input" />
                </div>
              </div>

              <div>
                <label className="muji-header block mb-1">Cuenta Asociada</label>
                <select value={anchorAccountId} onChange={e => setAnchorAccountId(e.target.value)}
                  className="muji-input" required>
                  <option value="" disabled>Selecciona...</option>
                  {activeAccounts.map(acc => <option key={acc.id} value={acc.id}>{acc.name} ({acc.currency})</option>)}
                </select>
              </div>

              <CategorySelect
                id="accounts-anchor-category"
                value={anchorTagId}
                onChange={setAnchorTagId}
                tags={tags}
                kind="EXPENSE"
                className="max-w-[320px]"
                required
                allowCreate={false}
              />

              <button type="submit"
                className="w-full py-3.5 text-[13px] font-[500] uppercase tracking-wider border mt-2 transition-colors"
                style={{ background: 'transparent', color: '#1A1A1A', borderColor: '#1A1A1A' }}>
                Programar Gasto Fijo
              </button>
            </form>
          </div>
        </>
      )}

      {/* Edit Anchor Master Modal */}
      {showEditAnchorModal && editingAnchor && (
        <>
          <div className="fixed inset-0 bg-[rgba(26,26,26,0.12)] z-40" onClick={() => setShowEditAnchorModal(false)} />
          <div className="fixed bottom-0 left-0 right-0 z-50 max-h-[88vh] max-w-md mx-auto animate-slide-up overflow-y-auto border-t-2 border-l-2 border-r-2 border-[#1A1A1A]"
            style={{ background: '#F5F2ED' }}>
            <form onSubmit={handleUpdateAnchor} className="px-6 pt-4 pb-10 space-y-4" id="edit-anchor-form">
              <div className="flex justify-center mb-2">
                <div className="w-8 h-[3px] rounded-full" style={{ background: 'rgba(26,26,26,0.12)' }} />
              </div>

              <div className="flex justify-between items-center">
                <h4 className="text-[16px] font-[400] text-noria-text">Editar Gasto Programado</h4>
                <button type="button" onClick={() => setShowEditAnchorModal(false)}
                  className="focus:outline-none p-1" style={{ color: 'rgba(26,26,26,0.4)' }}>✕</button>
              </div>

              <div>
                <label className="muji-header block mb-1">Nombre</label>
                <input type="text" value={editAnchorName} onChange={e => setEditAnchorName(e.target.value)}
                  className="muji-input" required />
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="muji-header block mb-1">Monto Mensual ({baseCurrency})</label>
                  <input type="number" step="0.01" inputMode="decimal"
                    value={editAnchorAmount} onChange={e => setEditAnchorAmount(e.target.value)}
                    className="muji-input" required />
                </div>
                <div>
                  <label className="muji-header block mb-1">Fecha de cobro estimada</label>
                  <input type="date" value={editAnchorDueDate}
                    onChange={e => setEditAnchorDueDate(e.target.value)} className="muji-input" />
                </div>
              </div>

              <div>
                <label className="muji-header block mb-1">Cuenta Asociada</label>
                <select value={editAnchorAccountId} onChange={e => setEditAnchorAccountId(e.target.value)}
                  className="muji-input" required={editingAnchor.pillar !== 'SAVE'}>
                  <option value="">Ninguna...</option>
                  {activeAccounts.map(acc => <option key={acc.id} value={acc.id}>{acc.name} ({acc.currency})</option>)}
                </select>
              </div>

              {editingAnchor.pillar !== 'SAVE' && (
                <CategorySelect
                  id="accounts-edit-anchor-category"
                  value={editAnchorTagId}
                  onChange={setEditAnchorTagId}
                  tags={tags}
                  kind="EXPENSE"
                  className="max-w-[320px]"
                  required
                  allowCreate={false}
                />
              )}

              <button type="submit"
                className="w-full py-3.5 text-[13px] font-[500] uppercase tracking-wider border mt-2 transition-colors"
                style={{ background: 'transparent', color: '#1A1A1A', borderColor: '#1A1A1A' }}>
                Guardar Cambios
              </button>
            </form>
          </div>
        </>
      )}

      {/* Modal de Distribución de Fondos Multi-cuenta */}
      {distributingMaceta && (
        <AssignFundsModal
          maceta={distributingMaceta}
          onClose={() => setDistributingMaceta(null)}
          accounts={activeAccounts}
          macetaAllocations={macetaAllocations}
          dbCurrencies={dbCurrencies}
          onSaved={() => setDistributingMaceta(null)}
        />
      )}

      <BottomNav />
      <FAB />
    </div>
  );
}

/* ── SUB-COMPONENTE: Modal para Asignar Fondos Multi-cuenta ── */
function AssignFundsModal({ maceta, onClose, accounts, macetaAllocations, dbCurrencies, onSaved }) {
  const [error, setError] = useState('');
  const [allocationsInput, setAllocationsInput] = useState({});

  useEffect(() => {
    const existing = macetaAllocations.filter(a => a.macetaId === maceta.id);
    const initialInputs = {};
    existing.forEach(a => {
      initialInputs[a.accountId] = a.amount.toString();
    });
    setAllocationsInput(initialInputs);
  }, [maceta, macetaAllocations]);

  const handleSave = async (e) => {
    e.preventDefault();
    setError('');

    try {
      let totalAllocated = 0;
      const updates = [];

      for (const acc of accounts) {
        const valStr = allocationsInput[acc.id] || '';
        if (!valStr.trim()) continue;

        const amt = parseFloat(valStr);
        if (isNaN(amt) || amt < 0) {
          setError(`Monto inválido para la cuenta ${acc.name}`);
          return;
        }

        // Calcular comprometido en otras macetas
        const otherAllocations = macetaAllocations.filter(
          a => a.accountId === acc.id && a.macetaId !== maceta.id
        );
        const committedOther = otherAllocations.reduce((sum, a) => sum + a.amount, 0);
        const disponible = acc.balance - committedOther;

        if (amt > disponible) {
          setError(`No puedes asignar $${amt} desde ${acc.name}. El disponible real es $${fmt(disponible)}.`);
          return;
        }

        if (amt > 0) {
          totalAllocated += amt;
          updates.push({
            accountId: acc.id,
            amount: amt
          });
        }
      }

      // Escritura en IndexedDB
      await db.transaction('rw', [db.maceta_allocations, db.macetas], async () => {
        await db.maceta_allocations.where('macetaId').equals(maceta.id).delete();

        for (const up of updates) {
          await db.maceta_allocations.add({
            macetaId: maceta.id,
            accountId: up.accountId,
            amount: up.amount,
            currency: maceta.currency,
            locked: false
          });
        }

        await db.macetas.update(maceta.id, { currentAmount: totalAllocated });
      });

      onSaved();
    } catch (err) {
      setError('Error al guardar la asignación');
    }
  };

  const handleInputChange = (accId, val) => {
    setAllocationsInput(prev => ({
      ...prev,
      [accId]: val
    }));
  };

  return (
    <>
      <div className="fixed inset-0 bg-[rgba(26,26,26,0.12)] z-45 animate-fade-in" onClick={onClose} />
      <div className="fixed bottom-0 left-0 right-0 z-50 max-w-md mx-auto animate-slide-up overflow-y-auto"
        style={{ background: '#F5F2ED', borderRadius: '20px 20px 0 0', boxShadow: '0 -8px 40px rgba(0,0,0,0.08)', maxHeight: '85vh' }}>
        <form onSubmit={handleSave} className="px-6 pt-4 pb-10 space-y-4">
          <div className="flex justify-center mb-2">
            <div className="w-8 h-[3px] rounded-full bg-[rgba(26,26,26,0.12)]" />
          </div>
          <div className="flex justify-between items-center">
            <div>
              <h4 className="text-[15px] font-[500] uppercase tracking-wider text-noria-text">Asignar Fondos</h4>
              <p className="text-[11px] text-noria-muted uppercase tracking-wider mt-0.5">{maceta.name}</p>
            </div>
            <button type="button" onClick={onClose} className="focus:outline-none p-1 text-noria-muted">✕</button>
          </div>

          <p className="text-[12px] text-noria-muted leading-relaxed">
            Asigna montos virtuales de tus cuentas a esta meta. Esto no retirará dinero de tus cuentas, solo reservará el saldo disponible.
          </p>

          <div className="space-y-3 pt-2 max-h-60 overflow-y-auto pr-1">
            {accounts.map(acc => {
              const otherAllocations = macetaAllocations.filter(
                a => a.accountId === acc.id && a.macetaId !== maceta.id
              );
              const committedOther = otherAllocations.reduce((sum, a) => sum + a.amount, 0);
              const disponible = Math.max(0, acc.balance - committedOther);

              return (
                <div key={acc.id} className="flex justify-between items-center p-2.5 border border-[rgba(0,0,0,0.06)] rounded bg-[rgba(26,26,26,0.01)]">
                  <div className="flex-1 min-w-0 pr-2">
                    <p className="text-[13px] font-[400] text-noria-text truncate">{acc.name}</p>
                    <p className="text-[10px] text-noria-muted uppercase tracking-wider mt-0.5">
                      Total: {formatAmountWithSymbol(acc.balance, acc.currency, dbCurrencies)} · <span className="font-[500]" style={{ color: disponible > 0 ? '#5C7A52' : 'inherit' }}>Disp: {formatAmountWithSymbol(disponible, acc.currency, dbCurrencies)}</span>
                    </p>
                  </div>
                  <div className="w-28 flex items-center space-x-1">
                    <span className="text-[12px] text-noria-muted">{getCurrencySymbol(acc.currency, dbCurrencies)}</span>
                    <input
                      type="number"
                      step="1"
                      inputMode="decimal"
                      value={allocationsInput[acc.id] || ''}
                      onChange={e => handleInputChange(acc.id, e.target.value)}
                      placeholder="0"
                      className="muji-input text-right text-[13px] py-1 px-2"
                    />
                  </div>
                </div>
              );
            })}
          </div>

          {error && <p className="text-[12px] font-[500]" style={{ color: '#B8860B' }}>{error}</p>}

          <button type="submit"
            className="w-full py-3 text-[12px] font-[500] uppercase tracking-wider border mt-2 transition-colors"
            style={{ background: 'transparent', color: '#1A1A1A', borderColor: '#1A1A1A' }}>
            Guardar Distribución
          </button>
        </form>
      </div>
    </>
  );
}
