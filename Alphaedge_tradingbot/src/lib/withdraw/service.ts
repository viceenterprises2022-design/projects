// Weekly withdraw service. Every money mutation runs under the per-customer
// sync lock (customers.withLock) and is written as ONE libSQL batch
// (= one transaction): account state, ledger row, settlement updates and audit
// land together or not at all.

import { db } from '@/db';
import {
  customers, customerRateChanges, customerState, withdrawAccounts, weeklySettlements, withdrawLedger,
  feePayments, withdrawAudit,
} from '@/db/schema';
import { and, asc, desc, eq, gte, inArray, lt, ne, sql } from 'drizzle-orm';
import {
  crystallise, deposit, feeOf, floatToMicro, fromMicro, isTronTxHash, lastCompletedWeekIST, nextCutoffIST,
  payOffVenue, payOnVenue, pctToBps, profitOf, projectedFee, toMicro, type WState,
} from './engine';
import { treasuryAddress, verifyUsdtTransfer } from './tron';
import { users } from '@/db/schema';
import { isNull, or } from 'drizzle-orm';

const uid = () => crypto.randomUUID();
const DAY = 86_400_000;
export const OPEN = ['INVOICED', 'PARTIAL'] as const;

export const graceDays = (): number => {
  const n = Number(process.env.WITHDRAW_GRACE_DAYS);
  return Number.isFinite(n) && n >= 0 ? n : 3;
};

type Op = any;

// ---------------------------------------------------------------------------
// Account state
// ---------------------------------------------------------------------------

export async function getAccount(customerId: string): Promise<WState & { version: number }> {
  const r = await db.select().from(withdrawAccounts).where(eq(withdrawAccounts.customerId, customerId)).limit(1);
  if (!r[0]) throw new Error('Withdraw account missing for customer');
  return { capital: r[0].capitalMicro, outstanding: r[0].outstandingMicro, version: r[0].version };
}

const saveAccount = (customerId: string, s: WState, now: number): Op =>
  db.update(withdrawAccounts).set({
    capitalMicro: s.capital, outstandingMicro: s.outstanding, updatedAt: now,
    version: sql`${withdrawAccounts.version} + 1`,
  }).where(eq(withdrawAccounts.customerId, customerId));

export async function bpsAt(customerId: string, t: number, fallbackPct: number): Promise<number> {
  const rows = await db.select().from(customerRateChanges)
    .where(eq(customerRateChanges.customerId, customerId)).orderBy(asc(customerRateChanges.effectiveAt));
  let pct = rows.length ? rows[0].pct : fallbackPct;
  for (const r of rows) if (r.effectiveAt <= t) pct = r.pct;
  return pctToBps(pct);
}

const audit = (actor: string, action: string, customerId: string | null, payload: unknown, now: number): Op =>
  db.insert(withdrawAudit).values({ id: uid(), actor, action, customerId, payload: JSON.stringify(payload ?? {}), at: now });

function ledgerRow(v: {
  customerId: string; kind: string; ref: string; before: WState; after: WState; occurredAt: number; actor: string;
  amount?: number; balance?: number | null; profit?: number | null; fee?: number; bps?: number | null;
  estimated?: boolean; note?: string | null; settlementId?: string | null;
}): Op {
  return db.insert(withdrawLedger).values({
    id: uid(), customerId: v.customerId, kind: v.kind, ref: v.ref, settlementId: v.settlementId ?? null,
    amountMicro: v.amount ?? 0, balanceMicro: v.balance ?? null, profitMicro: v.profit ?? null, feeMicro: v.fee ?? 0,
    pctBps: v.bps ?? null,
    capitalBeforeMicro: v.before.capital, outstandingBeforeMicro: v.before.outstanding,
    capitalAfterMicro: v.after.capital, outstandingAfterMicro: v.after.outstanding,
    estimated: v.estimated ? 1 : 0, note: v.note ?? null, occurredAt: v.occurredAt, createdBy: v.actor, createdAt: Date.now(),
  }).onConflictDoNothing();
}

/** Spread a payment or waiver over open invoices, oldest first. */
async function allocateOps(customerId: string, amount: number, mode: 'paid' | 'waived', now: number): Promise<Op[]> {
  const open = await db.select().from(weeklySettlements)
    .where(and(eq(weeklySettlements.customerId, customerId), inArray(weeklySettlements.status, [...OPEN])))
    .orderBy(asc(weeklySettlements.periodStart));
  const ops: Op[] = [];
  let left = amount;
  for (const s of open) {
    if (left <= 0) break;
    const due = s.feeMicro - s.paidMicro - s.waivedMicro;
    if (due <= 0) continue;
    const take = Math.min(due, left);
    left -= take;
    const paid = s.paidMicro + (mode === 'paid' ? take : 0);
    const waived = s.waivedMicro + (mode === 'waived' ? take : 0);
    const settled = paid + waived >= s.feeMicro;
    const status = !settled ? 'PARTIAL' : paid === 0 ? 'WAIVED' : 'PAID';
    ops.push(db.update(weeklySettlements).set({
      paidMicro: paid, waivedMicro: waived, status, closedAt: settled ? now : null, updatedAt: now,
    }).where(eq(weeklySettlements.id, s.id)));
  }
  return ops;
}

// ---------------------------------------------------------------------------
// Wallet flows (called from customers.syncCustomer for each new venue flow)
// ---------------------------------------------------------------------------

export type FlowInput = {
  id: string; kind: string; amount: number; occurredAt: number;
  balanceBefore: number | null; // floats from the venue, reconstructed for outflows
};

/**
 * Returns the new state and the ops to persist it. Inflows raise capital,
 * withdrawals crystallise all profit first (so a client cannot dodge the fee
 * by withdrawing mid-week), venue fee payments settle invoices.
 */
export async function opsForFlow(customerId: string, pctFallback: number, s: WState, f: FlowInput, now: number):
  Promise<{ state: WState; ops: Op[]; fee: number }> {
  const amount = floatToMicro(f.amount);
  if (amount <= 0) return { state: s, ops: [], fee: 0 };
  if (f.kind === 'deposit' || f.kind === 'transfer_in') {
    const st = deposit(s, amount);
    return { state: st, fee: 0, ops: [ledgerRow({ customerId, kind: 'deposit', ref: f.id, before: s, after: st, amount, occurredAt: f.occurredAt, actor: 'sync' })] };
  }
  if (f.kind === 'withdrawal' || f.kind === 'transfer_out') {
    const balance = floatToMicro(f.balanceBefore ?? 0);
    const bps = await bpsAt(customerId, f.occurredAt, pctFallback);
    const c = crystallise(s, balance, amount, bps);
    const gapMin = Math.round((now - f.occurredAt) / 60_000);
    return {
      state: c.state, fee: c.fee,
      ops: [ledgerRow({
        customerId, kind: 'withdrawal', ref: f.id, before: s, after: c.state, amount, balance, profit: c.profit,
        fee: c.fee, bps, estimated: true, occurredAt: f.occurredAt, actor: 'sync',
        note: `Balance at withdrawal reconstructed from balance ${gapMin} min later`,
      })],
    };
  }
  if (f.kind === 'fee_payment') {
    const r = payOnVenue(s, amount);
    const ops: Op[] = [ledgerRow({
      customerId, kind: 'payment_venue', ref: f.id, before: s, after: r.state, amount, occurredAt: f.occurredAt, actor: 'sync',
      note: r.excess > 0 ? `Overpaid by ${fromMicro(r.excess).toFixed(2)} USDT; excess treated as a withdrawal` : null,
    })];
    if (r.applied > 0) ops.push(...await allocateOps(customerId, r.applied, 'paid', now));
    return { state: r.state, ops, fee: 0 };
  }
  return { state: s, ops: [], fee: 0 };
}

// ---------------------------------------------------------------------------
// Weekly run (Friday 00:30 IST cron)
// ---------------------------------------------------------------------------

export type WeeklyResult = { customerId: string; status: string; fee?: number; error?: string };

export async function settleCustomerWeek(customerId: string, nowMs: number,
  deps: { sync: (id: string) => Promise<unknown>; withLock: <T>(id: string, fn: () => Promise<T>) => Promise<T> }): Promise<WeeklyResult> {
  const { start, end } = lastCompletedWeekIST(nowMs);
  const c = (await db.select().from(customers).where(eq(customers.id, customerId)).limit(1))[0];
  if (!c) throw new Error('Customer not found');
  if (c.isDemo) return { customerId, status: 'SKIPPED_DEMO' };

  const existing = await db.select({ status: weeklySettlements.status }).from(weeklySettlements)
    .where(and(eq(weeklySettlements.customerId, customerId), eq(weeklySettlements.periodStart, start))).limit(1);
  if (existing[0]) return { customerId, status: existing[0].status };

  let syncError: string | null = null;
  try { await deps.sync(customerId); } catch (e: any) { syncError = String(e?.message || e); }

  return deps.withLock(customerId, async () => {
    const now = Date.now();
    const s = await getAccount(customerId);
    const st = (await db.select().from(customerState).where(eq(customerState.customerId, customerId)).limit(1))[0];
    const bps = await bpsAt(customerId, end, c.profitSharePct);
    const base = {
      id: uid(), customerId, periodStart: start, periodEnd: end, pctBps: bps,
      capitalBeforeMicro: s.capital, outstandingBeforeMicro: s.outstanding,
      dueAt: end + graceDays() * DAY, createdAt: now, updatedAt: now,
    };

    // Equity must be read after the cutoff. A failed or stale read must not
    // produce a fee figure: record it and alert; never pause a client for our
    // own data outage.
    const fresh = st?.lastSyncedAt && st.lastSyncedAt >= end && !syncError;
    if (!fresh || st?.lastBalance === null || st?.lastBalance === undefined) {
      await db.batch([
        db.insert(weeklySettlements).values({ ...base, status: 'SYNC_FAILED', note: syncError ?? 'No balance read after cutoff' }).onConflictDoNothing(),
        audit('cron', 'weekly.sync_failed', customerId, { syncError }, now),
      ]);
      return { customerId, status: 'SYNC_FAILED', error: syncError ?? undefined };
    }

    const balance = floatToMicro(st.lastBalance);
    // Window: from the end of this client's previous settlement (contiguous
    // even if a weekly run was missed) to this cutoff.
    const prev = await db.select({ end: weeklySettlements.periodEnd }).from(weeklySettlements)
      .where(eq(weeklySettlements.customerId, customerId)).orderBy(desc(weeklySettlements.periodEnd)).limit(1);
    const windowStart = prev[0]?.end ?? 0;
    const wf = await db.select({ total: sql<number>`coalesce(sum(${withdrawLedger.feeMicro}), 0)` }).from(withdrawLedger)
      .where(and(eq(withdrawLedger.customerId, customerId), eq(withdrawLedger.kind, 'withdrawal'),
        gte(withdrawLedger.occurredAt, windowStart), lt(withdrawLedger.occurredAt, end)));
    const openRows = await db.select().from(weeklySettlements)
      .where(and(eq(weeklySettlements.customerId, customerId), inArray(weeklySettlements.status, [...OPEN])));
    const openDue = openRows.reduce((a, r) => a + r.feeMicro - r.paidMicro - r.waivedMicro, 0);

    const c1 = crystallise(s, balance, 0, bps);
    const belowMin = c1.fee > 0 && c1.fee < c.minFeeMicro;
    const cutoffFee = belowMin ? 0 : c1.fee;
    const after = belowMin ? s : c1.state;
    // The invoice is ALL unbilled debt: amount due minus what open invoices
    // already cover. Deriving it from the account (not from summing events)
    // makes double-billing impossible, whatever the timing of withdrawals,
    // prepayments, missed runs or a change of settlement day. Invariant: outstanding >= openDue,
    // because payments settle open invoices before anything else.
    const fee = Math.max(0, after.outstanding - openDue);
    const rest = Math.max(0, fee - cutoffFee);
    const withdrawalFee = Math.min(Number(wf[0]?.total ?? 0), rest); // display split only
    const carried = rest - withdrawalFee;
    const status = fee > 0 ? 'INVOICED' : c1.profit <= 0 ? 'NO_PROFIT' : 'BELOW_MIN';

    const ops: Op[] = [
      db.insert(weeklySettlements).values({
        ...base, status, balanceMicro: balance, profitMicro: c1.profit, cutoffFeeMicro: cutoffFee,
        withdrawalFeeMicro: withdrawalFee, carriedMicro: carried, feeMicro: fee,
        note: belowMin ? `Fee ${fromMicro(c1.fee).toFixed(2)} below minimum; profit carries to next week` : null,
      }).onConflictDoNothing(),
      audit('cron', 'weekly.settled', customerId, { status, balance, fee, cutoffFee, withdrawalFee, carried }, now),
    ];
    if (cutoffFee > 0) {
      ops.push(saveAccount(customerId, after, now));
      ops.push(ledgerRow({
        customerId, kind: 'weekly', ref: `week:${start}`, before: s, after, balance, profit: c1.profit, fee: cutoffFee,
        bps, settlementId: base.id, occurredAt: end, actor: 'cron',
      }));
    }
    await db.batch(ops as [Op, ...Op[]]);
    return { customerId, status, fee };
  });
}

export async function runWeekly(nowMs: number, deps: Parameters<typeof settleCustomerWeek>[2]): Promise<WeeklyResult[]> {
  const list = await db.select({ id: customers.id }).from(customers)
    .where(and(ne(customers.status, 'closed'), eq(customers.isDemo, 0)));
  const out: WeeklyResult[] = [];
  for (const { id } of list) {
    try { out.push(await settleCustomerWeek(id, nowMs, deps)); }
    catch (e: any) { out.push({ customerId: id, status: 'ERROR', error: e.message }); }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Payments, waivers, enforcement
// ---------------------------------------------------------------------------

async function applyOffVenue(customerId: string, amount: number, kind: 'payment_trc20' | 'waiver', ref: string,
  actor: string, note: string | null, withLock: <T>(id: string, fn: () => Promise<T>) => Promise<T>, extra: Op[] = []) {
  return withLock(customerId, async () => {
    const now = Date.now();
    const s = await getAccount(customerId);
    if (kind === 'waiver' && amount > s.outstanding) throw new Error(`Waiver exceeds amount due (${fromMicro(s.outstanding).toFixed(2)} USDT)`);
    const r = payOffVenue(s, amount);
    const ops: Op[] = [
      saveAccount(customerId, r.state, now),
      ledgerRow({
        customerId, kind, ref, before: s, after: r.state, amount, occurredAt: now, actor,
        note: [note, r.excess > 0 ? `Overpaid by ${fromMicro(r.excess).toFixed(2)} USDT: refund or credit manually` : null].filter(Boolean).join(' · ') || null,
      }),
      ...await allocateOps(customerId, r.applied, kind === 'waiver' ? 'waived' : 'paid', now),
      audit(actor, kind, customerId, { amount, ref, applied: r.applied, excess: r.excess }, now),
      ...extra,
    ];
    await db.batch(ops as [Op, ...Op[]]);
    return r;
  });
}

/** Client (or owner on their behalf) submits a USDT TRC20 tx hash. */
export async function submitTrc20Payment(customerId: string, txHashRaw: unknown, actor: string,
  withLock: <T>(id: string, fn: () => Promise<T>) => Promise<T>) {
  if (!isTronTxHash(txHashRaw)) throw new Error('Transaction hash must be 64 hex characters');
  const txHash = txHashRaw.trim().toLowerCase();
  const dup = await db.select().from(feePayments).where(eq(feePayments.txHash, txHash)).limit(1);
  if (dup[0] && dup[0].status !== 'pending') {
    if (dup[0].customerId !== customerId) throw new Error('This transaction is already registered to another account');
    return { status: dup[0].status, amount: fromMicro(dup[0].amountMicro), reason: dup[0].reason };
  }
  const now = Date.now();
  const id = dup[0]?.id ?? uid();
  if (!dup[0]) {
    await db.insert(feePayments).values({
      id, customerId, txHash, status: 'pending', submittedBy: actor, createdAt: now, toAddress: treasuryAddress(),
    });
  }
  const c = (await db.select().from(customers).where(eq(customers.id, customerId)).limit(1))[0];
  const v = await verifyUsdtTransfer(txHash, (c?.createdAt ?? 0) - DAY);
  if (!v.ok) {
    await db.update(feePayments).set({ status: v.retryable ? 'pending' : 'rejected', reason: v.reason }).where(eq(feePayments.id, id));
    return { status: v.retryable ? 'pending' : 'rejected', amount: 0, reason: v.reason };
  }
  const t = v.transfer;
  await applyOffVenue(customerId, t.amountMicro, 'payment_trc20', txHash, actor,
    `USDT TRC20 from ${t.from}`, withLock,
    [db.update(feePayments).set({
      status: 'verified', amountMicro: t.amountMicro, fromAddress: t.from, toAddress: t.to, verifiedAt: Date.now(), reason: null,
    }).where(eq(feePayments.id, id))]);
  return { status: 'verified', amount: fromMicro(t.amountMicro), reason: null };
}

/** Owner records a payment TronGrid cannot see yet, or one received another way. */
export async function recordManualPayment(customerId: string, amountRaw: unknown, refRaw: unknown, note: unknown, actor: string,
  withLock: <T>(id: string, fn: () => Promise<T>) => Promise<T>) {
  const amount = toMicro(amountRaw);
  if (amount <= 0) throw new Error('Amount must be positive');
  const ref = String(refRaw ?? '').trim() || `manual:${uid()}`;
  const now = Date.now();
  const extra: Op[] = [db.insert(feePayments).values({
    id: uid(), customerId, txHash: isTronTxHash(ref) ? ref.toLowerCase() : ref, amountMicro: amount, status: 'manual',
    reason: note ? String(note).slice(0, 300) : null, submittedBy: actor, verifiedAt: now, createdAt: now, toAddress: treasuryAddress(),
  }).onConflictDoNothing()];
  return applyOffVenue(customerId, amount, 'payment_trc20', ref, actor, `Recorded by owner${note ? ': ' + String(note).slice(0, 200) : ''}`, withLock, extra);
}

export async function waiveFee(customerId: string, amountRaw: unknown, note: unknown, actor: string,
  withLock: <T>(id: string, fn: () => Promise<T>) => Promise<T>) {
  const amount = toMicro(amountRaw);
  if (amount <= 0) throw new Error('Amount must be positive');
  return applyOffVenue(customerId, amount, 'waiver', `waiver:${uid()}`, actor, note ? String(note).slice(0, 300) : 'Waived by owner', withLock);
}

/**
 * "Withdraw every week", enforced. A client with an invoice unpaid past its
 * due date is paused (no new entries); the pause lifts by itself once paid.
 * Only pauses this function set (reason ENFORCEMENT:...) are ever lifted.
 */
export async function runEnforcement(nowMs: number) {
  const list = await db.select().from(customers).where(and(ne(customers.status, 'closed'), eq(customers.isDemo, 0)));
  const changes: { customerId: string; paused: boolean }[] = [];
  for (const c of list) {
    const overdue = await db.select({ id: weeklySettlements.id }).from(weeklySettlements)
      .where(and(eq(weeklySettlements.customerId, c.id), inArray(weeklySettlements.status, [...OPEN]), lt(weeklySettlements.dueAt, nowMs))).limit(1);
    const owned = c.status === 'active' || (c.pauseReason ?? '').startsWith('ENFORCEMENT:');
    if (overdue.length && c.status === 'active') {
      await db.batch([
        db.update(customers).set({ status: 'paused', pauseReason: 'ENFORCEMENT: weekly fee overdue' }).where(eq(customers.id, c.id)),
        audit('enforcement', 'customer.paused', c.id, { reason: 'weekly fee overdue' }, nowMs),
      ]);
      changes.push({ customerId: c.id, paused: true });
    } else if (!overdue.length && c.status === 'paused' && owned) {
      await db.batch([
        db.update(customers).set({ status: 'active', pauseReason: null }).where(eq(customers.id, c.id)),
        audit('enforcement', 'customer.resumed', c.id, {}, nowMs),
      ]);
      changes.push({ customerId: c.id, paused: false });
    }
  }
  return changes;
}

// ---------------------------------------------------------------------------
// Views (amounts converted to USDT numbers at the edge only)
// ---------------------------------------------------------------------------

const U = fromMicro;

export async function withdrawDetail(customerId: string, nowMs = Date.now()) {
  const c = (await db.select().from(customers).where(eq(customers.id, customerId)).limit(1))[0];
  if (!c) return null;
  const [acct, st, settlements, ledger, payments, rates] = await Promise.all([
    getAccount(customerId),
    db.select().from(customerState).where(eq(customerState.customerId, customerId)).limit(1),
    db.select().from(weeklySettlements).where(eq(weeklySettlements.customerId, customerId)).orderBy(desc(weeklySettlements.periodStart)).limit(260),
    db.select().from(withdrawLedger).where(eq(withdrawLedger.customerId, customerId)).orderBy(desc(withdrawLedger.occurredAt)).limit(500),
    db.select().from(feePayments).where(eq(feePayments.customerId, customerId)).orderBy(desc(feePayments.createdAt)).limit(200),
    db.select().from(customerRateChanges).where(eq(customerRateChanges.customerId, customerId)).orderBy(desc(customerRateChanges.effectiveAt)),
  ]);
  const balanceF = st[0]?.lastBalance ?? null;
  const balance = balanceF === null ? null : floatToMicro(balanceF);
  const bps = pctToBps(c.profitSharePct);
  const profit = balance === null ? null : profitOf(balance, acct);

  let feesInvoiced = 0, feesPaid = 0, feesWaived = 0, profitCrystallised = 0, feesCrystallised = 0, deposited = 0, withdrawn = 0;
  for (const s of settlements) { feesInvoiced += s.feeMicro; feesPaid += s.paidMicro; feesWaived += s.waivedMicro; }
  for (const l of ledger) {
    if ((l.kind === 'weekly' || l.kind === 'withdrawal') && (l.profitMicro ?? 0) > 0) {
      profitCrystallised += l.profitMicro!;
      feesCrystallised += l.feeMicro;
    }
    if (l.kind === 'deposit' || l.kind === 'opening') deposited += l.amountMicro;
    if (l.kind === 'withdrawal') withdrawn += l.amountMicro;
  }
  const overdue = settlements.filter(s => (OPEN as readonly string[]).includes(s.status) && s.dueAt < nowMs);

  return {
    customer: {
      id: c.id, name: c.name, email: c.email, walletAddress: c.walletAddress, status: c.status, pauseReason: c.pauseReason,
      profitSharePct: c.profitSharePct, minFee: U(c.minFeeMicro), isDemo: !!c.isDemo, since: c.syncFrom, notes: c.notes,
    },
    position: {
      balance: balance === null ? null : U(balance), capital: U(acct.capital), amountDue: U(acct.outstanding),
      profit: profit === null ? null : U(profit),
      projectedFee: balance === null ? null : U(projectedFee(balance, acct, bps)),
      lastSyncedAt: st[0]?.lastSyncedAt ?? null, lastError: st[0]?.lastError ?? null,
    },
    nextCutoff: nextCutoffIST(nowMs),
    overdue: overdue.length > 0,
    lifetime: {
      profitCrystallised: U(profitCrystallised), feesInvoiced: U(feesInvoiced), feesPaid: U(feesPaid), feesWaived: U(feesWaived),
      // Profit that stays with the client: crystallised profit minus the fee on it, plus anything waived.
      clientKept: U(profitCrystallised - feesCrystallised + feesWaived), deposited: U(deposited), withdrawn: U(withdrawn),
      weeks: settlements.length, paidWeeks: settlements.filter(s => s.status === 'PAID').length,
    },
    settlements: settlements.map(s => ({
      id: s.id, periodStart: s.periodStart, periodEnd: s.periodEnd, status: s.status, pct: s.pctBps / 100,
      balance: s.balanceMicro === null ? null : U(s.balanceMicro), capital: U(s.capitalBeforeMicro), profit: U(s.profitMicro),
      cutoffFee: U(s.cutoffFeeMicro), withdrawalFee: U(s.withdrawalFeeMicro), carried: U(s.carriedMicro),
      fee: U(s.feeMicro), paid: U(s.paidMicro), waived: U(s.waivedMicro), due: U(s.feeMicro - s.paidMicro - s.waivedMicro),
      dueAt: s.dueAt, closedAt: s.closedAt, note: s.note,
    })),
    ledger: ledger.map(l => ({
      id: l.id, kind: l.kind, ref: l.ref, amount: U(l.amountMicro), balance: l.balanceMicro === null ? null : U(l.balanceMicro),
      profit: l.profitMicro === null ? null : U(l.profitMicro), fee: U(l.feeMicro), pct: l.pctBps === null ? null : l.pctBps / 100,
      capitalAfter: U(l.capitalAfterMicro), dueAfter: U(l.outstandingAfterMicro), estimated: !!l.estimated, note: l.note, at: l.occurredAt,
    })),
    payments: payments.map(p => ({
      id: p.id, txHash: p.txHash, network: p.network, amount: U(p.amountMicro), from: p.fromAddress, status: p.status,
      reason: p.reason, at: p.verifiedAt ?? p.createdAt,
    })),
    rates: rates.map(r => ({ pct: r.pct, effectiveAt: r.effectiveAt, setBy: r.setBy })),
    treasury: treasuryAddress(),
  };
}

export async function withdrawBook(nowMs = Date.now()) {
  const rows = await db.select().from(customers).orderBy(asc(customers.name));
  const out = [];
  for (const c of rows) {
    if (c.isDemo && c.status === 'closed') continue; // retired demo records
    const d = await withdrawDetail(c.id, nowMs);
    if (!d) continue;
    const open = d.settlements.filter(s => s.status === 'INVOICED' || s.status === 'PARTIAL');
    out.push({
      ...d.customer, ...d.position, overdue: d.overdue, openInvoices: open.length,
      lastWeek: d.settlements[0] ? { status: d.settlements[0].status, fee: d.settlements[0].fee, periodStart: d.settlements[0].periodStart } : null,
      feesPaid: d.lifetime.feesPaid,
    });
  }
  return { customers: out, treasury: treasuryAddress(), nextCutoff: nextCutoffIST(nowMs), graceDays: graceDays() };
}

/**
 * The single client record a login may see. Matched by the linked user id
 * first (survives an email change on the client record), then by email. The
 * first email match is pinned to the login's user id, so the link is explicit
 * from then on. Demo records are never matched to a real login.
 */
export async function customerForLogin(email: string): Promise<string | null> {
  const e = email.toLowerCase();
  const u = await db.select({ id: users.id }).from(users).where(eq(users.email, e)).limit(1);
  const userId = u[0]?.id ?? null;
  const rows = await db.select({ id: customers.id, userId: customers.userId, email: customers.email }).from(customers)
    .where(and(eq(customers.isDemo, 0), ne(customers.status, 'closed'),
      userId ? or(eq(customers.userId, userId), eq(customers.email, e)) : eq(customers.email, e)))
    .orderBy(asc(customers.createdAt));
  const byUser = userId ? rows.find(r => r.userId === userId) : undefined;
  const hit = byUser ?? rows.find(r => r.email === e && !r.userId);
  if (!hit) return null;
  if (userId && !hit.userId) {
    await db.update(customers).set({ userId }).where(and(eq(customers.id, hit.id), isNull(customers.userId)));
  }
  return hit.id;
}

// Re-exported for tests and the onboarding route.
export { feeOf, pctToBps, toMicro, fromMicro };
