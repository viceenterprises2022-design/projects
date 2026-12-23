// Read model for the admin portal. Everything here is read-only except the
// closed-day trade rollup, which only ever adds rows for finished days.
//
// Money rules, kept strict because these are the headline numbers:
//   - Live clients and the demo account are never added together.
//   - Paper trades from the demo desk never count as client profit.
//   - Amounts stay in integer micro-USDT until the response is built.

import { db } from '@/db';
import {
  agentDaily, agentRuns, agents, assetState, customers, customerState, earlyAccessLeads, feePayments, jobHealth, levelLocks,
  regimeState, simulatorTrades, tradeDaily, tradeDailyState, users, weeklySettlements, withdrawAccounts, withdrawAudit, withdrawLedger,
} from '@/db/schema';
import { and, desc, eq, gte, inArray, lt, or, sql } from 'drizzle-orm';
import { utcDay } from '@/lib/format';
import { ENGINE_ASSETS, ENGINE_PARAMS, getDemoAccount, lastQuotaReset, LEVEL_IDS, LEVELS } from '@/lib/engine';
import { FIRST_UTC_CUTOFF, floatToMicro, fromMicro, LAST_IST_CUTOFF, lastCompletedWeek, nextCutoff, pctToBps, profitOf, projectedFee } from '@/lib/withdraw/engine';
import { OPEN } from '@/lib/withdraw/service';
import { treasuryAddress } from '@/lib/withdraw/tron';
import { JOBS, type JobId } from './jobs';

export type Scope = 'live' | 'demo';
const DAY = 86_400_000;
const MIN = 60_000;
const WEEK = 7 * DAY;
const U = fromMicro;
export const utcMidnight = (ms: number) => Math.floor(ms / DAY) * DAY;
const utcMonthStart = (ms: number) => { const d = new Date(ms); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1); };
const cutoffsFrom = (first: number | null, last: number): number[] => {
  const out: number[] = [];
  for (let c = first; c !== null && c <= last; c = nextCutoff(c)) out.push(c);
  return out;
};
const WALLET_STALE_MS = 30 * MIN;
const PAYMENT_KINDS = ['payment_trc20', 'payment_venue'];

// ---------------------------------------------------------------------------
// Clients and money
// ---------------------------------------------------------------------------

export async function moneyMetrics(scope: Scope, now: number) {
  const list = await db.select({
    id: customers.id, name: customers.name, status: customers.status, pauseReason: customers.pauseReason, pct: customers.profitSharePct,
    createdAt: customers.createdAt, balance: customerState.lastBalance, syncedAt: customerState.lastSyncedAt, syncError: customerState.lastError,
    capital: withdrawAccounts.capitalMicro, outstanding: withdrawAccounts.outstandingMicro,
  }).from(customers)
    .leftJoin(customerState, eq(customerState.customerId, customers.id))
    .leftJoin(withdrawAccounts, eq(withdrawAccounts.customerId, customers.id))
    .where(eq(customers.isDemo, scope === 'demo' ? 1 : 0));
  // Retired demo records are history of a sample, not of a client.
  const rows = scope === 'demo' ? list.filter(c => c.status !== 'closed') : list;
  const ids = rows.map(r => r.id);

  const monthStart = utcMonthStart(now);
  const chartFrom = now - 400 * DAY;
  const [ledger, settlements, weekly] = ids.length ? await Promise.all([
    db.select({
      customerId: withdrawLedger.customerId, kind: withdrawLedger.kind,
      amount: sql<number>`sum(${withdrawLedger.amountMicro})`,
      profit: sql<number>`sum(max(coalesce(${withdrawLedger.profitMicro}, 0), 0))`,
      cleared: sql<number>`sum(${withdrawLedger.outstandingBeforeMicro} - ${withdrawLedger.outstandingAfterMicro})`,
      amountMtd: sql<number>`sum(case when ${withdrawLedger.occurredAt} >= ${monthStart} then ${withdrawLedger.amountMicro} else 0 end)`,
      clearedMtd: sql<number>`sum(case when ${withdrawLedger.occurredAt} >= ${monthStart} then ${withdrawLedger.outstandingBeforeMicro} - ${withdrawLedger.outstandingAfterMicro} else 0 end)`,
    }).from(withdrawLedger).where(inArray(withdrawLedger.customerId, ids)).groupBy(withdrawLedger.customerId, withdrawLedger.kind),
    db.select({
      customerId: weeklySettlements.customerId, periodEnd: weeklySettlements.periodEnd, status: weeklySettlements.status,
      balance: weeklySettlements.balanceMicro, fee: weeklySettlements.feeMicro, paid: weeklySettlements.paidMicro,
      waived: weeklySettlements.waivedMicro, dueAt: weeklySettlements.dueAt,
    }).from(weeklySettlements).where(and(inArray(weeklySettlements.customerId, ids), 
      // Unpaid invoices count however old they are; the window only bounds the chart.
      or(gte(weeklySettlements.periodEnd, chartFrom), inArray(weeklySettlements.status, [...OPEN]))))
      .orderBy(weeklySettlements.periodEnd),
    // `week` is the cutoff that ends the settlement week, on the calendar in
    // withdraw/engine.ts including its one-off longer week. A settlement is
    // stamped exactly at its cutoff and belongs to the week it closes.
    db.select({
      week: sql<number>`case
        when ${withdrawLedger.occurredAt} > ${FIRST_UTC_CUTOFF} then ${FIRST_UTC_CUTOFF} + cast((${withdrawLedger.occurredAt} - ${FIRST_UTC_CUTOFF} + ${WEEK - 1}) / ${WEEK} as integer) * ${WEEK}
        when ${withdrawLedger.occurredAt} > ${LAST_IST_CUTOFF} then ${FIRST_UTC_CUTOFF}
        else ${LAST_IST_CUTOFF} - cast((${LAST_IST_CUTOFF} - ${withdrawLedger.occurredAt}) / ${WEEK} as integer) * ${WEEK} end`.as('week'),
      payouts: sql<number>`sum(case when ${withdrawLedger.kind} = 'withdrawal' then ${withdrawLedger.amountMicro} else 0 end)`,
      profit: sql<number>`sum(case when ${withdrawLedger.kind} in ('weekly', 'withdrawal') then max(coalesce(${withdrawLedger.profitMicro}, 0), 0) else 0 end)`,
      fees: sql<number>`sum(case when ${withdrawLedger.kind} in ('payment_trc20', 'payment_venue') then ${withdrawLedger.outstandingBeforeMicro} - ${withdrawLedger.outstandingAfterMicro} else 0 end)`,
    }).from(withdrawLedger).where(and(inArray(withdrawLedger.customerId, ids), gte(withdrawLedger.occurredAt, now - 182 * DAY)))
      .groupBy(sql`week`).orderBy(sql`week`),
  ]) : [[], [], []];

  const overdueBy = new Map<string, number>();
  for (const s of settlements) {
    if ((s.status === 'INVOICED' || s.status === 'PARTIAL') && s.dueAt < now) {
      overdueBy.set(s.customerId, (overdueBy.get(s.customerId) ?? 0) + s.fee - s.paid - s.waived);
    }
  }

  const clients = rows.map(c => {
    const led = ledger.filter(l => l.customerId === c.id);
    const sum = (kinds: string[], f: 'amount' | 'profit' | 'cleared' | 'amountMtd' | 'clearedMtd') =>
      led.filter(l => kinds.includes(l.kind)).reduce((a, l) => a + Number(l[f]), 0);
    const balance = c.balance === null ? null : floatToMicro(c.balance);
    const state = { capital: c.capital ?? 0, outstanding: c.outstanding ?? 0 };
    // Lifetime trading P&L = profit already settled + profit (or loss) since.
    // Equivalent to balance + withdrawals + fees paid from the wallet - deposits.
    // A closed client keeps the result at the last balance we read.
    const open = balance === null ? 0 : profitOf(balance, state);
    const settled = sum(['weekly', 'withdrawal'], 'profit');
    return {
      id: c.id, name: c.name, status: c.status, pauseReason: c.pauseReason, pct: c.pct, since: c.createdAt,
      balance, syncedAt: c.syncedAt, syncError: c.syncError,
      stale: scope === 'live' && c.status !== 'closed' && (!c.syncedAt || now - c.syncedAt > WALLET_STALE_MS),
      deposited: sum(['opening', 'deposit'], 'amount'),
      profit: settled + open, openProfit: open,
      payouts: sum(['withdrawal'], 'amount'), payoutsMtd: sum(['withdrawal'], 'amountMtd'),
      feesPaid: sum(PAYMENT_KINDS, 'cleared'), feesPaidMtd: sum(PAYMENT_KINDS, 'clearedMtd'),
      due: state.outstanding, overdue: overdueBy.get(c.id) ?? 0,
      projectedFee: balance === null || c.status !== 'active' ? 0 : projectedFee(balance, state, pctToBps(c.pct)),
    };
  });
  const current = clients.filter(c => c.status !== 'closed');
  const tot = (l: typeof clients, f: 'balance' | 'deposited' | 'profit' | 'payouts' | 'payoutsMtd' | 'feesPaid' | 'feesPaidMtd' | 'due' | 'overdue' | 'projectedFee') =>
    l.reduce((a, c) => a + (c[f] ?? 0), 0);

  // AUM at each weekly cutoff. If one client's balance could not be read that
  // week, carry their previous one: a data gap must not look like an outflow.
  const lastBal = new Map<string, number>();
  const aum = new Map<number, number>();
  // A closed client counts up to their last settlement and not beyond it.
  const lastWeek = new Map<string, number>();
  for (const s of settlements) lastWeek.set(s.customerId, s.periodEnd);
  const closed = clients.filter(c => c.status === 'closed').map(c => c.id);
  for (const s of settlements) {
    if (s.periodEnd < chartFrom) continue;
    if (s.balance !== null) lastBal.set(s.customerId, s.balance);
    for (const id of closed) if (s.periodEnd > (lastWeek.get(id) ?? 0)) lastBal.delete(id);
    aum.set(s.periodEnd, [...lastBal.values()].reduce((a, b) => a + b, 0));
  }
  const aumNow = tot(current, 'balance');
  const aumSeries = [...aum.entries()].slice(-26).map(([t, v]) => ({ t, v: U(v) }));
  if (current.length) aumSeries.push({ t: now, v: U(aumNow) });

  const top = Math.max(0, ...current.map(c => c.balance ?? 0));
  const deposited = tot(clients, 'deposited');
  return {
    scope,
    clients: {
      total: current.length, active: current.filter(c => c.status === 'active').length,
      paused: current.filter(c => c.status === 'paused').length, closed: clients.length - current.length,
      newThisMonth: current.filter(c => c.since >= monthStart).length,
      withoutBalance: current.filter(c => c.balance === null).length,
    },
    totals: {
      aum: U(aumNow), deposited: U(deposited), profit: U(tot(clients, 'profit')), openProfit: U(clients.reduce((a, c) => a + c.openProfit, 0)),
      returnPct: deposited > 0 ? (tot(clients, 'profit') / deposited) * 100 : null,
      payouts: U(tot(clients, 'payouts')), payoutsMtd: U(tot(clients, 'payoutsMtd')),
      feesPaid: U(tot(clients, 'feesPaid')), feesPaidMtd: U(tot(clients, 'feesPaidMtd')),
      due: U(tot(clients, 'due')), overdue: U(tot(clients, 'overdue')), projectedFees: U(tot(current, 'projectedFee')),
      topClientPct: aumNow > 0 ? (top / aumNow) * 100 : null,
      inProfit: current.filter(c => c.profit > 0).length,
    },
    nextCutoff: nextCutoff(now),
    aumSeries,
    // Every week from the first to the current one, so a quiet week reads as
    // zero instead of vanishing from the axis.
    weeks: cutoffsFrom(weekly.length ? Number(weekly[0].week) : null, nextCutoff(now)).map(t => {
      const w = weekly.find(x => Number(x.week) === t);
      return { t, payouts: U(Number(w?.payouts ?? 0)), profit: U(Number(w?.profit ?? 0)), fees: U(Number(w?.fees ?? 0)) };
    }),
    book: clients.map(c => ({
      ...c, balance: c.balance === null ? null : U(c.balance), deposited: U(c.deposited), profit: U(c.profit), openProfit: U(c.openProfit),
      payouts: U(c.payouts), feesPaid: U(c.feesPaid), due: U(c.due), overdue: U(c.overdue), projectedFee: U(c.projectedFee),
    })).sort((a, b) => (b.balance ?? 0) - (a.balance ?? 0)),
  };
}

// ---------------------------------------------------------------------------
// AI agents and tokens
// ---------------------------------------------------------------------------

export async function agentMetrics(now: number) {
  const today = utcDay(now);
  const from = utcDay(now - 29 * DAY);
  const month = today.slice(0, 7);
  const [registry, daily, recent] = await Promise.all([
    db.select().from(agents).orderBy(agents.name),
    db.select().from(agentDaily).where(gte(agentDaily.day, from < `${month}-01` ? from : `${month}-01`)),
    db.select().from(agentRuns).orderBy(desc(agentRuns.startedAt)).limit(25),
  ]);
  type Row = typeof daily[number];
  const total = (l: Row[]) => {
    const s = { runs: 0, errors: 0, durationMs: 0, maxDurationMs: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, unpriced: 0 };
    for (const r of l) {
      s.runs += r.runs; s.errors += r.errors; s.durationMs += r.durationMs; s.maxDurationMs = Math.max(s.maxDurationMs, r.maxDurationMs);
      s.input += r.inputTokens; s.output += r.outputTokens; s.cacheRead += r.cacheReadTokens; s.cacheWrite += r.cacheWriteTokens;
      s.cost += r.costMicro; s.unpriced += r.unpricedRuns;
    }
    const allInput = s.input + s.cacheRead + s.cacheWrite;
    return {
      runs: s.runs, errors: s.errors, successPct: s.runs ? ((s.runs - s.errors) / s.runs) * 100 : null,
      avgMs: s.runs ? s.durationMs / s.runs : null, maxMs: s.maxDurationMs,
      input: s.input, output: s.output, cacheRead: s.cacheRead, cacheWrite: s.cacheWrite, tokens: allInput + s.output,
      cacheHitPct: allInput ? (s.cacheRead / allInput) * 100 : null,
      cost: s.cost / 1e6, costPerRun: s.runs > s.unpriced ? s.cost / 1e6 / (s.runs - s.unpriced) : null, unpriced: s.unpriced,
    };
  };
  const last30 = daily.filter(r => r.day >= from);
  const series = Array.from({ length: 30 }, (_, i) => {
    const day = utcDay(now - (29 - i) * DAY);
    const t = total(last30.filter(r => r.day === day));
    return { day, tokens: t.tokens, cost: t.cost, runs: t.runs, errors: t.errors, unpriced: t.unpriced };
  });
  const mtd = total(daily.filter(r => r.day.startsWith(month)));
  const dom = Number(today.slice(8));
  const daysInMonth = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate();
  return {
    ingestReady: (process.env.AGENT_INGEST_KEY ?? '').length >= 24,
    today: total(daily.filter(r => r.day === today)), last30: total(last30), mtd,
    projectedMonthCost: mtd.runs > mtd.unpriced ? (mtd.cost / dom) * daysInMonth : null,
    series,
    agents: registry.map(a => {
      const t = total(last30.filter(r => r.agentId === a.id));
      const todayTokens = total(last30.filter(r => r.agentId === a.id && r.day === today)).tokens;
      const late = a.expectedEveryMin !== null && (!a.lastRunAt || now - a.lastRunAt > (a.expectedEveryMin * 2 + 5) * MIN);
      return {
        id: a.id, name: a.name, purpose: a.purpose, expectedEveryMin: a.expectedEveryMin, budget: a.dailyTokenBudget, todayTokens,
        overBudget: !!a.dailyTokenBudget && todayTokens > a.dailyTokenBudget,
        lastRunAt: a.lastRunAt, lastError: a.lastError,
        state: late ? 'late' as const : a.lastStatus === 'error' ? 'failing' as const : 'healthy' as const,
        ...t,
      };
    }),
    models: [...new Set(last30.map(r => r.model))].map(m => ({ model: m, ...total(last30.filter(r => r.model === m)) }))
      .sort((a, b) => b.tokens - a.tokens),
    recent: recent.map(r => ({
      id: r.id, agentId: r.agentId, model: r.model, status: r.status, startedAt: r.startedAt, durationMs: r.durationMs,
      tokens: r.inputTokens + r.outputTokens + r.cacheReadTokens + r.cacheWriteTokens, cost: r.costMicro === null ? null : r.costMicro / 1e6, error: r.error,
    })),
  };
}

// ---------------------------------------------------------------------------
// Trading engine (paper desk)
// ---------------------------------------------------------------------------

type TradeAgg = { day: string; level: number; asset: string; n: number; wins: number; grossWin: number; grossLoss: number };
const tradeDay = sql<string>`date(${simulatorTrades.createdAt} / 1000, 'unixepoch')`;

const aggregateTrades = (from: number, to: number): Promise<TradeAgg[]> => db.select({
  day: tradeDay.as('day'), level: simulatorTrades.level, asset: simulatorTrades.asset,
  n: sql<number>`count(*)`, wins: sql<number>`sum(case when ${simulatorTrades.outcome} = 'WIN' then 1 else 0 end)`,
  grossWin: sql<number>`sum(case when ${simulatorTrades.pnl} > 0 then ${simulatorTrades.pnl} else 0.0 end)`,
  grossLoss: sql<number>`sum(case when ${simulatorTrades.pnl} < 0 then -${simulatorTrades.pnl} else 0.0 end)`,
}).from(simulatorTrades)
  .where(and(gte(simulatorTrades.createdAt, from), lt(simulatorTrades.createdAt, to)))
  .groupBy(sql`day`, simulatorTrades.level, simulatorTrades.asset);

/**
 * Trades are stamped with the settlement time, so a finished day never gains
 * rows. Finished days are rolled up once; only today is read from the source.
 * The 10-minute margin covers a tick still in flight at midnight.
 */
export async function tradeRollup(now: number) {
  const acct = await getDemoAccount();
  const epoch = acct.startedAt;
  const boundary = utcMidnight(now - 10 * MIN);
  const st = await db.select().from(tradeDailyState).where(eq(tradeDailyState.epoch, epoch)).limit(1);
  const closedUntil = st[0]?.closedUntil ?? epoch;
  if (boundary > closedUntil) {
    const fresh = await aggregateTrades(closedUntil, boundary);
    // Two owners loading the portal at once compute the same rows, so the
    // second write is a no-op rather than a double count.
    const ops = [];
    for (let i = 0; i < fresh.length; i += 100) {
      ops.push(db.insert(tradeDaily).values(fresh.slice(i, i + 100).map(r => ({ epoch, ...r }))).onConflictDoNothing());
    }
    await db.batch([
      db.insert(tradeDailyState).values({ epoch, closedUntil: boundary })
        .onConflictDoUpdate({ target: tradeDailyState.epoch, set: { closedUntil: sql`max(${tradeDailyState.closedUntil}, excluded.closed_until)` } }),
      ...ops,
    ]);
  }
  const from = Math.max(boundary, epoch);
  const [closed, open] = await Promise.all([
    db.select({
      day: tradeDaily.day, level: tradeDaily.level, asset: tradeDaily.asset, n: tradeDaily.n, wins: tradeDaily.wins,
      grossWin: tradeDaily.grossWin, grossLoss: tradeDaily.grossLoss,
    }).from(tradeDaily).where(eq(tradeDaily.epoch, epoch)),
    aggregateTrades(from, Number.MAX_SAFE_INTEGER),
  ]);
  return { startedAt: epoch, rows: [...closed, ...open] as TradeAgg[] };
}

export async function tradingMetrics(now: number) {
  const [{ startedAt, rows }, locks, assets, regime] = await Promise.all([
    tradeRollup(now), db.select().from(levelLocks), db.select().from(assetState), db.select().from(regimeState).limit(1),
  ]);
  const today = utcDay(now);
  const stats = (l: TradeAgg[]) => {
    let n = 0, wins = 0, gw = 0, gl = 0;
    const byDay = new Map<string, number>();
    for (const r of l) {
      n += r.n; wins += r.wins; gw += r.grossWin; gl += r.grossLoss;
      byDay.set(r.day, (byDay.get(r.day) ?? 0) + r.grossWin - r.grossLoss);
    }
    let eq0 = 0, peak = 0, dd = 0;
    for (const [, v] of [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      eq0 += v; peak = Math.max(peak, eq0); dd = Math.max(dd, peak - eq0);
    }
    const t = l.filter(r => r.day === today);
    return {
      n, hitPct: n ? (wins / n) * 100 : null, net: gw - gl, pf: gl > 0 ? gw / gl : null, expectancy: n ? (gw - gl) / n : null, maxDailyDd: dd,
      todayN: t.reduce((a, r) => a + r.n, 0), todayNet: t.reduce((a, r) => a + r.grossWin - r.grossLoss, 0),
    };
  };
  const lossMs = ENGINE_PARAMS.lossLockHours * 3_600_000;
  const byDay = new Map<string, number>();
  for (const r of rows) byDay.set(r.day, (byDay.get(r.day) ?? 0) + r.grossWin - r.grossLoss);
  return {
    startedAt, total: stats(rows),
    tiers: LEVEL_IDS.map(level => {
      const k = locks.find(x => x.level === level);
      const uncapped = LEVELS[level].dailyTrades === null;
      const state = !uncapped && k?.lossLockedAt && now - k.lossLockedAt < lossMs ? 'loss stop' as const
        : !uncapped && k?.profitLockedAt && k.profitLockedAt >= lastQuotaReset(now) ? 'profit lock' as const : 'trading' as const;
      const s = stats(rows.filter(r => r.level === level));
      return { level, label: LEVELS[level].label, base: LEVELS[level].base, equity: (LEVELS[level].base ?? 0) + s.net, state, ...s };
    }),
    // Assets traded earlier but since removed from the desk still count in the total.
    assets: [...new Set([...ENGINE_ASSETS, ...rows.map(r => r.asset)])].map(asset => ({
      asset, enabled: ENGINE_ASSETS.includes(asset) && (assets.find(a => a.asset === asset)?.enabled ?? 1) === 1, ...stats(rows.filter(r => r.asset === asset)),
    })),
    series: [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b)).slice(-30).map(([day, v]) => ({ day, v })),
    regime: regime[0] ? { mode: regime[0].lastMode, reason: regime[0].manualReason ?? regime[0].shockReason ?? null, updatedAt: regime[0].updatedAt } : null,
  };
}

// ---------------------------------------------------------------------------
// Backend operations
// ---------------------------------------------------------------------------

async function venuePing() {
  const t = Date.now();
  try {
    const r = await fetch('https://api.hyperliquid.xyz/info', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"type":"allMids"}', cache: 'no-store', signal: AbortSignal.timeout(4000),
    });
    await r.arrayBuffer();
    return { ok: r.ok, ms: Date.now() - t, error: r.ok ? null : `HTTP ${r.status}` };
  } catch (e) {
    return { ok: false, ms: Date.now() - t, error: e instanceof Error ? e.message : 'failed' };
  }
}

export async function opsMetrics(now: number) {
  const t = Date.now();
  await db.select({ one: sql<number>`1` }).from(users).limit(1);
  const dbMs = Date.now() - t;
  const [jobs, roles, leads, pays, failedWeeks, audit, venue] = await Promise.all([
    db.select().from(jobHealth),
    db.select({ role: users.role, n: sql<number>`count(*)` }).from(users).where(sql`${users.email} like '%@%'`).groupBy(users.role),
    db.select({ n: sql<number>`count(*)` }).from(earlyAccessLeads),
    db.select({ status: feePayments.status, n: sql<number>`count(*)` }).from(feePayments)
      .where(inArray(feePayments.status, ['pending', 'rejected'])).groupBy(feePayments.status),
    db.select({ n: sql<number>`count(*)` }).from(weeklySettlements)
      .where(and(eq(weeklySettlements.status, 'SYNC_FAILED'), gte(weeklySettlements.periodEnd, now - 35 * DAY))),
    db.select().from(withdrawAudit).orderBy(desc(withdrawAudit.at)).limit(15),
    venuePing(),
  ]);
  const lastCutoff = lastCompletedWeek(now).end;
  const role = (r: string) => Number(roles.find(x => x.role === r)?.n ?? 0);
  return {
    db: { ms: dbMs }, venue,
    jobs: (Object.keys(JOBS) as JobId[]).map(id => {
      const h = jobs.find(j => j.job === id);
      const j = JOBS[id];
      const state = !h ? 'waiting' as const
        // Settlement weeks vary in length, so judge that job by its cutoff.
        : (id === 'weekly-settlement' ? h.lastRunAt < lastCutoff && now - lastCutoff > 2 * 60 * MIN : now - h.lastRunAt > j.lateAfterMin * MIN) ? 'late' as const
          : h.lastErrorAt && h.lastErrorAt >= (h.lastOkAt ?? 0) ? 'failing' as const : 'healthy' as const;
      return {
        id, label: j.label, everyMin: j.everyMin, state, lastRunAt: h?.lastRunAt ?? null, lastOkAt: h?.lastOkAt ?? null,
        lastError: h?.lastError ?? null, lastErrorAt: h?.lastErrorAt ?? null, durationMs: h?.lastDurationMs ?? null, detail: h?.lastDetail ?? null,
        runs: h?.runs ?? 0, failures: h?.failures ?? 0,
      };
    }),
    access: { owners: role('owner'), viewers: role('viewer'), pending: role('pending'), blocked: role('blocked'), waitlist: Number(leads[0]?.n ?? 0) },
    payments: { pending: Number(pays.find(p => p.status === 'pending')?.n ?? 0), rejected: Number(pays.find(p => p.status === 'rejected')?.n ?? 0) },
    failedSettlements: Number(failedWeeks[0]?.n ?? 0),
    audit: audit.map(a => ({ id: a.id, actor: a.actor, action: a.action, customerId: a.customerId, at: a.at })),
    config: [
      { key: 'CRON_SECRET', ok: !!process.env.CRON_SECRET, why: 'Lets the scheduled wallet sync, settlement and enforcement jobs run' },
      { key: 'ALPHAEDGE_TREASURY_TRC20', ok: !!treasuryAddress(), why: 'Wallet that client fee payments are checked against' },
      { key: 'AGENT_INGEST_KEY', ok: (process.env.AGENT_INGEST_KEY ?? '').length >= 24, why: 'Lets AI agents report runs and tokens' },
    ],
    release: { commit: process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) ?? null, message: process.env.VERCEL_GIT_COMMIT_MESSAGE?.split('\n')[0] ?? null,
      env: process.env.VERCEL_ENV ?? 'local', region: process.env.VERCEL_REGION ?? null },
  };
}

// ---------------------------------------------------------------------------
// What needs attention
// ---------------------------------------------------------------------------

type Money = Awaited<ReturnType<typeof moneyMetrics>>;
type Agents = Awaited<ReturnType<typeof agentMetrics>>;
type Ops = Awaited<ReturnType<typeof opsMetrics>>;
type Trading = Awaited<ReturnType<typeof tradingMetrics>>;
export type Alert = { level: 'critical' | 'warning'; text: string; tab: 'clients' | 'agents' | 'tokens' | 'operations' };

/** `live` is always the live book: demo data must never raise or hide an alert. */
export function alertsFor(live: Money, a: Agents, t: Trading, o: Ops): Alert[] {
  const out: Alert[] = [];
  const add = (level: Alert['level'], tab: Alert['tab'], text: string) => out.push({ level, tab, text });
  const s = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;
  for (const j of o.jobs) {
    if (j.state === 'late') add('critical', 'operations', `${j.label} has stopped running`);
    if (j.state === 'failing') add('critical', 'operations', `${j.label} is failing: ${j.lastError}`);
  }
  if (!o.venue.ok) add('critical', 'operations', `Hyperliquid is not responding (${o.venue.error})`);
  const cfg = (k: string) => o.config.find(c => c.key === k)?.ok;
  if (!cfg('CRON_SECRET')) add('critical', 'operations', 'CRON_SECRET is not set, so wallet sync and weekly settlement cannot run on schedule');
  if (!cfg('ALPHAEDGE_TREASURY_TRC20')) add(live.clients.total ? 'critical' : 'warning', 'operations', 'No valid treasury wallet is set, so client fee payments cannot be verified');
  if (o.failedSettlements) add('critical', 'clients', `${s(o.failedSettlements, 'weekly settlement')} failed in the last 5 weeks because the balance could not be read`);
  const overdue = live.book.filter(c => c.overdue > 0);
  if (overdue.length) add('critical', 'clients', `${s(overdue.length, 'client')} overdue on ${live.totals.overdue.toFixed(2)} USDT of fees`);
  const stale = live.book.filter(c => c.stale);
  if (stale.length) add('warning', 'clients', `${s(stale.length, 'client wallet')} not synced for over 30 minutes, so AUM may be out of date`);
  if (o.payments.pending) add('warning', 'clients', `${s(o.payments.pending, 'fee payment')} waiting for confirmation on Tron`);
  for (const g of a.agents) {
    if (g.state === 'late') add('critical', 'agents', `${g.name} has missed its schedule`);
    else if (g.state === 'failing') add('warning', 'agents', `${g.name} failed on its last run: ${g.lastError}`);
    if (g.overBudget) add('warning', 'tokens', `${g.name} is over its daily token budget`);
  }
  for (const x of t.tiers) if (x.state === 'loss stop') add('warning', 'agents', `${x.label} paper tier is stopped by its daily loss limit`);
  if (t.regime?.mode === 'lockdown') add('warning', 'agents', `Paper desk is in lockdown${t.regime.reason ? `: ${t.regime.reason}` : ''}`);
  if (o.access.pending) add('warning', 'operations', `${s(o.access.pending, 'access request')} waiting for approval`);
  return out.sort((x, y) => (x.level === y.level ? 0 : x.level === 'critical' ? -1 : 1));
}

export async function portalSnapshot(scope: Scope, now = Date.now()) {
  const [live, demo, a, t, o] = await Promise.all([
    moneyMetrics('live', now), scope === 'demo' ? moneyMetrics('demo', now) : null, agentMetrics(now), tradingMetrics(now), opsMetrics(now),
  ]);
  return { generatedAt: now, money: demo ?? live, liveClients: live.clients.total, agents: a, trading: t, ops: o, alerts: alertsFor(live, a, t, o) };
}
export type Snapshot = Awaited<ReturnType<typeof portalSnapshot>>;
