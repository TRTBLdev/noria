import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/db.js';
import {
  registerDebtPayment,
  applyExistingTransaction,
  applyExpenseReceivable,
  applyIncomePayable,
  applyTransactionToMultipleDebts,
  getPersonalExpensePortion,
  isBudgetIncomeTransaction,
  isOpenPayable,
  OUTGOING_REMAINDER_ACTIONS,
  unlinkTransactionApplication,
} from '../src/db/transactionApplications.js';
import {
  compensateMultipleDebts,
  planMultiDebtCompensation,
  unlinkDebtCompensation,
} from '../src/db/debtCompensation.js';
import {
  buildConsolidatedPartyCards,
  buildPartyNetBalances,
  buildTopicDebtGroups,
} from '../src/utils/debtGrouping.js';

const VES = [{ code: 'VES', symbol: 'Bs', decimalPlaces: 2, baseRelation: 'BASE', isActive: true }];

beforeEach(async () => {
  await db.delete();
  await db.open();
  await db.app_config.put({ key: 'baseCurrency', value: 'VES' });
  await db.currencies.bulkPut(VES);
});

afterAll(() => db.close());

describe('Caso real Mami (12–17 dic): agrupación OUT->COBRAR, IN->PAGAR, balance neto y neteo múltiple', () => {
  it.each(['COBRAR', 'PAGAR'])('reparte %s FIFO, revierte y vincula sin duplicar caja', async type => {
    const accountId = await db.accounts.add({ currency: 'VES', balance: 100 });
    const thirdPartyId = await db.third_parties.add({ name: 'Mami' });
    const debt = { type, currency: 'VES', thirdPartyId, topic: 'Salud', status: 'ACTIVE', paidAmount: 0 };
    const recent = await db.debts.add({ ...debt, totalAmount: 30, createdAt: new Date(2000) });
    const older = await db.debts.add({ ...debt, totalAmount: 50, createdAt: new Date(1000) });
    const foreign = await db.debts.add({ ...debt, totalAmount: 12, currency: 'USD' });
    const [group] = buildTopicDebtGroups(await db.debts.toArray());
    const groupTarget = { ...debt, key: group.key, totalAmount: 80, ids: [recent, older] };
    const input = { debtId: recent, groupTarget, accountId, debtAmount: 60 };
    await expect(registerDebtPayment(db, { ...input, debtAmount: 81 })).rejects.toThrow();
    expect(await db.transactions.count()).toBe(0);
    await registerDebtPayment(db, input);
    const [tx] = await db.transactions.toArray();
    expect(await db.transactions.count()).toBe(1);
    const expected = type === 'COBRAR' ? 160 : 40;
    expect((await db.accounts.get(accountId)).balance).toBe(expected);
    expect((await db.debts.get(older)).status).toBe('SETTLED');
    expect((await db.debts.get(recent)).paidAmount).toBe(10);
    expect((await db.debts.get(foreign)).paidAmount).toBe(0);
    await unlinkTransactionApplication(db, tx.id);
    expect((await db.debts.get(older)).paidAmount).toBe(0);
    const options = { transactionId: tx.id, targetId: recent, targetType: 'DEBT', kind: 'DEBT_PAYMENT', groupTarget };
    await applyExistingTransaction(db, options);
    expect((await db.debts.get(recent)).paidAmount).toBe(10);
    expect((await db.accounts.get(accountId)).balance).toBe(expected);
    await unlinkTransactionApplication(db, tx.id);
    const transactionId = await db.transactions.add({ ...tx, id: undefined, amount: 90 });
    await applyExistingTransaction(db, { ...options, transactionId,
      remainderAction: type === 'COBRAR' ? 'CREATE_PAYABLE' : 'CREATE_RECEIVABLE' });
    expect(await db.transaction_applications.count()).toBe(3);
    await unlinkTransactionApplication(db, transactionId);
    expect(await db.transaction_applications.count()).toBe(0);
    expect(await db.debts.count()).toBe(3);
  });

  it('crea grupo y origen de forma atómica, excluye a otras personas', async () => {
    const thirdPartyId = await db.third_parties.add({ name: 'Mami' });
    const member = await db.debts.add({ type: 'COBRAR', thirdPartyId, currency: 'VES', amount: 3, status: 'ACTIVE' });
    const other = await db.debts.add({ type: 'COBRAR', thirdPartyId: thirdPartyId + 1, currency: 'VES', amount: 3, status: 'ACTIVE' });
    const transactionId = await db.transactions.add({ accountId: 1, currency: 'VES', amount: 5, type: 'IN', description: 'Anticipo' });
    const options = { transactionId, thirdPartyId, topic: 'Salud', creating: true, createNew: true };
    await expect(applyIncomePayable(db, { ...options, memberIds: [member, other] })).rejects.toThrow();
    expect((await db.debts.get(member)).topic).toBeUndefined();
    await applyIncomePayable(db, { ...options, memberIds: [member] });
    expect((await db.debts.get(member)).topic).toBe('Salud');
    expect(await db.debts.where('type').equals('PAGAR').first()).toMatchObject({ description: 'Anticipo', topic: 'Salud' });
  });

  it('reproduce exactamente 329,571.36 PAGAR vs 267,735.24 COBRAR => 61,836.12 neto a favor de Mami y netea en 1 paso', async () => {
    const accountId = await db.accounts.add({ name: 'BDV', currency: 'VES', balance: 500000, isArchived: false });
    const mamiId = await db.third_parties.add({ name: 'Mami' });
    const mami = await db.third_parties.get(mamiId);

    // Deudas PAGAR existentes: #29 saldo a favor 245,060.36 + #31 toallas 4,511
    const pagar29 = await db.debts.add({
      id: 29, type: 'PAGAR', thirdPartyId: mamiId, currency: 'VES',
      description: 'Saldo a favor de Mami', amount: 245060.36, totalAmount: 245060.36, paidAmount: 0,
      status: 'ACTIVE', createdAt: new Date('2026-12-12T10:00:00'),
    });
    const pagar31 = await db.debts.add({
      id: 31, type: 'PAGAR', thirdPartyId: mamiId, currency: 'VES',
      description: 'Toallas', amount: 4511, totalAmount: 4511, paidAmount: 0,
      status: 'ACTIVE', createdAt: new Date('2026-12-13T10:00:00'),
    });

    // 3 ingresos IN sin vincular (30k + 10k + 40k) -> crear Saldo a favor PAGAR y acumular
    const in1 = await db.transactions.add({ type: 'IN', accountId, currency: 'VES', amount: 30000, date: new Date('2026-12-14T10:00:00'), description: 'Pago móvil Mami 30k' });
    const in2 = await db.transactions.add({ type: 'IN', accountId, currency: 'VES', amount: 10000, date: new Date('2026-12-15T10:00:00'), description: 'Pago móvil Mami 10k' });
    const in3 = await db.transactions.add({ type: 'IN', accountId, currency: 'VES', amount: 40000, date: new Date('2026-12-16T10:00:00'), description: 'Pago móvil Mami 40k' });

    const { targetId: saldoNuevoId } = await applyIncomePayable(db, {
      transactionId: in1,
      thirdPartyId: mamiId,
      createNew: true,
      description: 'Depósitos Mami dic',
    });
    await applyIncomePayable(db, { transactionId: in2, thirdPartyId: mamiId, targetId: saldoNuevoId });
    await applyIncomePayable(db, { transactionId: in3, thirdPartyId: mamiId, targetId: saldoNuevoId });

    expect(await db.debts.get(saldoNuevoId)).toMatchObject({
      type: 'PAGAR',
      description: 'Depósitos Mami dic',
      totalAmount: 80000,
      paidAmount: 0,
      status: 'ACTIVE',
    });
    expect(isBudgetIncomeTransaction(await db.transactions.get(in1))).toBe(false);

    // Deudas COBRAR existentes: #27 Baratico, #28 Rifa, #30 6F, Taxis/agua/jugo
    const c27 = await db.debts.add({
      id: 27, type: 'COBRAR', thirdPartyId: mamiId, currency: 'VES',
      description: 'Baratico', amount: 14103.16, totalAmount: 14103.16, paidAmount: 0,
      status: 'ACTIVE', createdAt: new Date('2026-12-12T12:00:00'),
    });
    const c28 = await db.debts.add({
      id: 28, type: 'COBRAR', thirdPartyId: mamiId, currency: 'VES',
      description: 'Rifa', amount: 20000, totalAmount: 20000, paidAmount: 0,
      status: 'ACTIVE', createdAt: new Date('2026-12-13T12:00:00'),
    });
    const c30 = await db.debts.add({
      id: 30, type: 'COBRAR', thirdPartyId: mamiId, currency: 'VES',
      description: '6F', amount: 166150.60, totalAmount: 166150.60, paidAmount: 0,
      status: 'ACTIVE', createdAt: new Date('2026-12-14T12:00:00'),
    });
    const cTaxis = await db.debts.add({
      type: 'COBRAR', thirdPartyId: mamiId, currency: 'VES',
      description: 'Taxis / agua / jugo', amount: 41600, totalAmount: 41600, paidAmount: 0,
      status: 'ACTIVE', createdAt: new Date('2026-12-15T12:00:00'),
    });

    // 3 gastos OUT (#530, #532, #533 = 25,881.48) agrupados en nueva deuda COBRAR "Salud Mami"
    const tx530 = await db.transactions.add({ id: 530, type: 'OUT', accountId, currency: 'VES', amount: 10000, date: new Date('2026-12-15T15:00:00'), description: 'Farmacia 1' });
    const tx532 = await db.transactions.add({ id: 532, type: 'OUT', accountId, currency: 'VES', amount: 8500.48, date: new Date('2026-12-16T15:00:00'), description: 'Farmacia 2' });
    const tx533 = await db.transactions.add({ id: 533, type: 'OUT', accountId, currency: 'VES', amount: 7381, date: new Date('2026-12-17T15:00:00'), description: 'Laboratorio' });

    const { targetId: saludId } = await applyExpenseReceivable(db, {
      transactionId: tx530,
      thirdPartyId: mamiId,
      createNew: true,
      description: 'Salud Mami',
    });
    await applyExpenseReceivable(db, { transactionId: tx532, thirdPartyId: mamiId, targetId: saludId });
    await applyExpenseReceivable(db, { transactionId: tx533, thirdPartyId: mamiId, targetId: saludId });

    expect(await db.debts.get(saludId)).toMatchObject({
      type: 'COBRAR',
      description: 'Salud Mami',
      totalAmount: 25881.48,
      paidAmount: 0,
      status: 'ACTIVE',
    });

    // Verificar Balance Neto por Persona
    const allDebts = (await db.debts.toArray()).map(d => ({ ...d, thirdParty: mami }));
    const balances = buildPartyNetBalances(allDebts);
    expect(balances).toHaveLength(1);
    expect(balances[0].cobrarTotal).toBeCloseTo(267735.24, 2);
    expect(balances[0].pagarTotal).toBeCloseTo(329571.36, 2);
    expect(balances[0].net).toBeCloseTo(-61836.12, 2);
    expect(balances[0].canCompensate).toBe(true);

    // Compensar todas las deudas de Mami en 1 sola operación atómica
    const compResult = await compensateMultipleDebts(db, {
      thirdPartyId: mamiId,
      receivableDebtIds: [c27, c28, c30, cTaxis, saludId],
      payableDebtIds: [pagar29, pagar31, saldoNuevoId],
      note: 'Corte 17 dic',
      date: '2026-12-18',
    });

    expect(compResult.totalAmount).toBeCloseTo(267735.24, 2);
    expect(compResult.receivableAllocations).toHaveLength(5);
    expect(compResult.payableAllocations).toHaveLength(3);

    // Todas las COBRAR saldadas
    for (const id of [c27, c28, c30, cTaxis, saludId]) {
      const debt = await db.debts.get(id);
      expect(debt.status).toBe('SETTLED');
      expect(debt.paidAmount).toBeCloseTo(debt.totalAmount, 2);
    }

    // Deudas PAGAR: #29 (245,060.36) y #31 (4,511) saldadas, saldoNuevo (80,000) con 18,163.88 pagado => 61,836.12 restante
    expect(await db.debts.get(pagar29)).toMatchObject({ status: 'SETTLED', paidAmount: 245060.36 });
    expect(await db.debts.get(pagar31)).toMatchObject({ status: 'SETTLED', paidAmount: 4511 });
    const saldoAfter = await db.debts.get(saldoNuevoId);
    expect(saldoAfter.status).toBe('ACTIVE');
    expect(saldoAfter.totalAmount - saldoAfter.paidAmount).toBeCloseTo(61836.12, 2);

    // Saldo bancario intacto
    expect((await db.accounts.get(accountId)).balance).toBe(500000);

    // Reversión atómica en 1 paso
    await unlinkDebtCompensation(db, compResult.compensationGroupId);
    for (const id of [c27, c28, c30, cTaxis, saludId, pagar29, pagar31, saldoNuevoId]) {
      const debt = await db.debts.get(id);
      expect(debt.status).toBe('ACTIVE');
      expect(debt.paidAmount).toBe(0);
    }
  });

  it('permite cambiar en editMode (replaceExisting) un gasto OUT vinculado a PAGAR hacia una nueva deuda COBRAR', async () => {
    const accountId = await db.accounts.add({ name: 'BDV', currency: 'VES', balance: 50000, isArchived: false });
    const mamiId = await db.third_parties.add({ name: 'Mami' });
    const pagarId = await db.debts.add({
      type: 'PAGAR', thirdPartyId: mamiId, currency: 'VES',
      description: 'Deuda previa', amount: 5000, totalAmount: 5000, paidAmount: 0, status: 'ACTIVE',
    });
    const txId = await db.transactions.add({
      type: 'OUT', accountId, currency: 'VES', amount: 5000, description: 'Farmacia', date: new Date('2026-12-16'),
    });

    // Primero se vinculó por error como pago de deuda PAGAR
    await applyTransactionToMultipleDebts(db, {
      transactionId: txId,
      thirdPartyId: mamiId,
      allocations: [{ debtId: pagarId, sourceAmount: 5000, targetAmount: 5000 }],
      baseCurrency: 'VES',
      currencies: VES,
    });
    expect(await db.debts.get(pagarId)).toMatchObject({ status: 'SETTLED', paidAmount: 5000 });

    // Luego en editMode se convierte a nueva deuda COBRAR "Salud Mami"
    const { targetId: cobrarId } = await applyExpenseReceivable(db, {
      transactionId: txId,
      thirdPartyId: mamiId,
      createNew: true,
      description: 'Salud Mami',
      replaceExisting: true,
    });

    expect(await db.debts.get(pagarId)).toMatchObject({ status: 'ACTIVE', paidAmount: 0 });
    expect(await db.debts.get(cobrarId)).toMatchObject({
      type: 'COBRAR',
      description: 'Salud Mami',
      totalAmount: 5000,
      paidAmount: 0,
      status: 'ACTIVE',
    });
  });

  it('planMultiDebtCompensation soporta monto parcial en orden FIFO', () => {
    const plan = planMultiDebtCompensation({
      receivableDebts: [
        { id: 1, description: 'R1', currency: 'VES', remaining: 100, createdAt: '2026-12-01' },
        { id: 2, description: 'R2', currency: 'VES', remaining: 200, createdAt: '2026-12-02' },
      ],
      payableDebts: [
        { id: 3, description: 'P1', currency: 'VES', remaining: 150, createdAt: '2026-12-01' },
        { id: 4, description: 'P2', currency: 'VES', remaining: 250, createdAt: '2026-12-02' },
      ],
      amount: 120,
      decimals: 2,
    });
    expect(plan.totalAmount).toBe(120);
    expect(plan.receivableAllocations).toMatchObject([
      { debtId: 1, appliedAmount: 100, remainingAfter: 0, willSettle: true },
      { debtId: 2, appliedAmount: 20, remainingAfter: 180, willSettle: false },
    ]);
    expect(plan.payableAllocations).toMatchObject([
      { debtId: 3, appliedAmount: 120, remainingAfter: 30, willSettle: false },
    ]);
  });

  it('desvincular un ingreso IN de saldo a favor restaura el ingreso libre y borra la deuda si queda en 0', async () => {
    const accountId = await db.accounts.add({ name: 'BDV', currency: 'VES', balance: 100000, isArchived: false });
    const mamiId = await db.third_parties.add({ name: 'Mami' });
    const inId = await db.transactions.add({ type: 'IN', accountId, currency: 'VES', amount: 30000, date: new Date('2026-12-14'), tagId: 9 });

    const { targetId } = await applyIncomePayable(db, { transactionId: inId, thirdPartyId: mamiId, createNew: true });
    expect(await db.debts.get(targetId)).toMatchObject({ totalAmount: 30000, type: 'PAGAR' });
    await unlinkTransactionApplication(db, inId);
    expect(await db.debts.get(targetId)).toBeUndefined();
    expect(isBudgetIncomeTransaction(await db.transactions.get(inId))).toBe(true);
  });

  it('nunca revive una deuda SETTLED (ej. Quesos y agua) y permite vincular un gasto puntual a #29 sin FIFO', async () => {
    const accountId = await db.accounts.add({ name: 'BDV', currency: 'VES', balance: 300000, isArchived: false });
    const mamiId = await db.third_parties.add({ name: 'Mami' });
    const mami = await db.third_parties.get(mamiId);

    // Deuda SETTLED sin transaction_applications (caso histórico tipo "Quesos y agua")
    const settledDebtId = await db.debts.add({
      type: 'PAGAR', thirdPartyId: mamiId, currency: 'VES',
      description: 'Quesos y agua', amount: 8500, totalAmount: 8500, paidAmount: 8500,
      status: 'SETTLED', createdAt: new Date('2026-12-01T10:00:00'),
    });
    const pagar29 = await db.debts.add({
      id: 29, type: 'PAGAR', thirdPartyId: mamiId, currency: 'VES',
      description: 'Saldo a favor de Mami', amount: 245060.36, totalAmount: 245060.36, paidAmount: 0,
      status: 'ACTIVE', createdAt: new Date('2026-12-12T10:00:00'),
    });

    const settledDebt = await db.debts.get(settledDebtId);
    // Incluso evaluando con paidAmount=0 en memoria, SETTLED jamás se considera abierta
    expect(isOpenPayable({ ...settledDebt, paidAmount: 0 })).toBe(false);

    const allDebts = (await db.debts.toArray()).map(d => ({ ...d, thirdParty: mami }));
    const balances = buildPartyNetBalances(allDebts);
    expect(balances).toHaveLength(1);
    expect(balances[0].pagarDebts.map(d => d.id)).toEqual([29]);
    expect(balances[0].pagarTotal).toBeCloseTo(245060.36, 2);

    // Vincular un gasto puntual directo a #29 sin FIFO ni mensajes de remanente
    const gastoId = await db.transactions.add({
      type: 'OUT', accountId, currency: 'VES', amount: 15000, description: 'Mercado Mami', date: new Date('2026-12-17'),
    });
    await applyExistingTransaction(db, {
      transactionId: gastoId,
      targetType: 'DEBT',
      targetId: pagar29,
      kind: 'DEBT_PAYMENT',
      baseCurrency: 'VES',
      currencies: VES,
    });

    expect(await db.debts.get(pagar29)).toMatchObject({ paidAmount: 15000, status: 'ACTIVE' });
    expect(await db.debts.get(settledDebtId)).toMatchObject({ status: 'SETTLED' });
  });

  it('consolida una sola tarjeta por persona y por tema con saldos VES y USD lado a lado sin mezclar monedas', () => {
    const mami = { id: 3, name: 'Mami' };
    const debts = [
      { id: 1, type: 'COBRAR', thirdPartyId: 3, thirdParty: mami, description: 'Salud Mami (VES)', currency: 'VES', totalAmount: 27281.48, paidAmount: 0, remaining: 27281.48, status: 'ACTIVE' },
      { id: 2, type: 'COBRAR', thirdPartyId: 3, thirdParty: mami, description: 'Salud Mami (USD)', currency: 'USD', totalAmount: 54, paidAmount: 0, remaining: 54, status: 'ACTIVE' },
      { id: 3, type: 'PAGAR', thirdPartyId: 3, thirdParty: mami, description: 'Saldo a favor de Mami', currency: 'VES', totalAmount: 10000, paidAmount: 0, remaining: 10000, status: 'ACTIVE' },
    ];

    const partyCards = buildConsolidatedPartyCards(debts);
    expect(partyCards).toHaveLength(1);
    expect(partyCards[0].thirdPartyName).toBe('Mami');
    expect(partyCards[0].canCompensate).toBe(true);
    expect(partyCards[0].compensatableCurrencies).toEqual(['VES']);
    expect(partyCards[0].currencies.map(c => c.currency)).toEqual(['VES', 'USD']);
    expect(partyCards[0].currencies[0].net).toBeCloseTo(17281.48, 2);
    expect(partyCards[0].currencies[1].net).toBeCloseTo(54, 2);

    expect(buildTopicDebtGroups(debts)).toEqual([]);
    debts[0].topic = ' Salud Mami ';
    debts[1].topic = 'Salud Mami';
    debts[2].topic = '  ';
    const topics = buildTopicDebtGroups(debts);
    expect(topics).toHaveLength(1);
    expect(buildTopicDebtGroups([...debts, { ...debts[0], thirdPartyId: 4 }])).toHaveLength(2);
    const salud = topics.find(t => t.label === 'Salud Mami');
    expect(salud).toBeTruthy();
    expect(salud.count).toBe(2);
    expect(salud.currencies).toEqual([
      { currency: 'VES', cobrar: 27281.48, pagar: 0, net: 27281.48 },
      { currency: 'USD', cobrar: 54, pagar: 0, net: 54 },
    ]);
  });

  it('permite aplicar un gasto OUT que excede la deuda PAGAR sin bloqueo DEBT_OVERPAYMENT (CREATE_RECEIVABLE y PERSONAL_EXPENSE)', async () => {
    const accountId = await db.accounts.add({ name: 'BDV', currency: 'VES', balance: 100000, isArchived: false });
    const mamiId = await db.third_parties.add({ name: 'Mami' });
    const pagarId = await db.debts.add({
      type: 'PAGAR', thirdPartyId: mamiId, currency: 'VES',
      description: 'Toallas', amount: 4511, totalAmount: 4511, paidAmount: 0, status: 'ACTIVE',
    });

    // Caso 1: Excedente -> nueva deuda COBRAR
    const tx1 = await db.transactions.add({
      type: 'OUT', accountId, currency: 'VES', amount: 10000, tagId: 5, pillar: 'NEED',
      description: 'Compra mixta', date: new Date('2026-12-17'),
    });
    await applyExistingTransaction(db, {
      transactionId: tx1,
      targetType: 'DEBT',
      targetId: pagarId,
      kind: 'DEBT_PAYMENT',
      remainderAction: OUTGOING_REMAINDER_ACTIONS.CREATE_RECEIVABLE,
      baseCurrency: 'VES',
      currencies: VES,
    });

    expect(await db.debts.get(pagarId)).toMatchObject({ status: 'SETTLED', paidAmount: 4511 });
    const createdCobrar = await db.debts.where('type').equals('COBRAR').first();
    expect(createdCobrar).toMatchObject({ thirdPartyId: mamiId, currency: 'VES', totalAmount: 5489, status: 'ACTIVE' });

    // Desvincular revierte ambos lados atómicamente
    await unlinkTransactionApplication(db, tx1);
    expect(await db.debts.get(pagarId)).toMatchObject({ status: 'ACTIVE', paidAmount: 0 });
    expect(await db.debts.where('type').equals('COBRAR').count()).toBe(0);

    // Caso 2: Excedente -> gasto personal
    await applyExistingTransaction(db, {
      transactionId: tx1,
      targetType: 'DEBT',
      targetId: pagarId,
      kind: 'DEBT_PAYMENT',
      remainderAction: OUTGOING_REMAINDER_ACTIONS.PERSONAL_EXPENSE,
      baseCurrency: 'VES',
      currencies: VES,
    });
    expect(await db.debts.get(pagarId)).toMatchObject({ status: 'SETTLED', paidAmount: 4511 });
    const txAfter = await db.transactions.get(tx1);
    expect(getPersonalExpensePortion(txAfter)).toMatchObject({ amount: 5489, tagId: 5, pillar: 'NEED' });
  });

  it('persiste topic opcional y agrupa Tomografía mami ($54 USD) con gastos VES bajo el tema Salud Mami conservando su nombre propio', async () => {
    const accountVes = await db.accounts.add({ name: 'BDV', currency: 'VES', balance: 100000, isArchived: false });
    const accountUsd = await db.accounts.add({ name: 'Zinli', currency: 'USD', balance: 200, isArchived: false });
    const mamiId = await db.third_parties.add({ name: 'Mami' });
    const mami = await db.third_parties.get(mamiId);

    const txVes = await db.transactions.add({
      type: 'OUT', accountId: accountVes, currency: 'VES', amount: 27281.48,
      description: 'Farmacia y laboratorio', date: new Date('2026-12-16'),
    });
    const txUsd = await db.transactions.add({
      type: 'OUT', accountId: accountUsd, currency: 'USD', amount: 54,
      description: 'Tomografía mami', date: new Date('2026-12-17'),
    });

    const { targetId: debtVesId } = await applyExpenseReceivable(db, {
      transactionId: txVes, thirdPartyId: mamiId, createNew: true,
      description: 'Farmacia y laboratorio', topic: 'Salud Mami',
    });
    const { targetId: debtUsdId } = await applyExpenseReceivable(db, {
      transactionId: txUsd, thirdPartyId: mamiId, createNew: true,
      description: 'Tomografía mami', topic: 'Salud Mami',
    });

    const debtVes = await db.debts.get(debtVesId);
    const debtUsd = await db.debts.get(debtUsdId);
    expect(debtVes).toMatchObject({ description: 'Farmacia y laboratorio', topic: 'Salud Mami' });
    expect(debtUsd).toMatchObject({ description: 'Tomografía mami', topic: 'Salud Mami' });

    const topics = buildTopicDebtGroups([
      { ...debtVes, remaining: debtVes.totalAmount, thirdParty: mami },
      { ...debtUsd, remaining: debtUsd.totalAmount, thirdParty: mami },
    ]);
    expect(topics).toHaveLength(1);
    expect(topics[0].label).toBe('Salud Mami');
    expect(topics[0].debts.map(d => d.description)).toEqual(['Farmacia y laboratorio', 'Tomografía mami']);
    expect(topics[0].currencies).toEqual([
      { currency: 'VES', cobrar: 27281.48, pagar: 0, net: 27281.48 },
      { currency: 'USD', cobrar: 54, pagar: 0, net: 54 },
    ]);
  });
});
