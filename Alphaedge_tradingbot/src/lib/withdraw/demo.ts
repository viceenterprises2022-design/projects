// "AlphaEdge Corporate (Demo)": a sample client so the /withdraw desk can be
// shown end to end before real trading starts. Marked is_demo = 1, so wallet
// sync, the weekly run and enforcement all skip it, and its tx hashes are
// tagged demo so they can never be mistaken for real TRC20 payments.
//
// Every figure is produced by the real engine (crystallise / payOffVenue), so
// the demo statement reconciles exactly like a live one would.

import { db } from '@/db';
import {
  customers, customerRateChanges, customerState, withdrawAccounts, weeklySettlements, withdrawLedger, feePayments,
} from '@/db/schema';
import { and, desc, eq } from 'drizzle-orm';
import { crystallise, isCutoff, lastCompletedWeek, MICRO, payOffVenue, type WState } from './engine';

export const DEMO_EMAIL = 'corporate-demo@alphaedgeai.io';
const DEMO_WALLET = '0x00000000000000000000000000000000a1e0de30';
const DAY = 86_400_000;
const WEEKS = 8;
const BPS = 1000; // 10%
const CAPITAL = 25_000 * MICRO;
// Weekly equity changes: two losing weeks so the high-water mark is visible.
const RETURNS = [0.032, 0.018, -0.024, 0.011, 0.040, 0.022, -0.009, 0.026];


/**
 * When the settlement day changes, a demo built on the old day would show
 * weeks that no longer exist. The ledger is append-only, so the old demo is
 * never edited: it is retired (closed, renamed, hidden from the desk) and a
 * fresh one is built on the current cycle.
 */
async function retireMisalignedDemo(): Promise<boolean> {
  const found = await db.select({ id: customers.id }).from(customers).where(eq(customers.email, DEMO_EMAIL)).limit(1);
  if (!found[0]) return true;
  const last = await db.select({ end: weeklySettlements.periodEnd }).from(weeklySettlements)
    .where(eq(weeklySettlements.customerId, found[0].id)).orderBy(desc(weeklySettlements.periodEnd)).limit(1);
  if (!last[0] || isCutoff(last[0].end)) return false; // aligned: keep it
  const tag = Date.now().toString(16);
  await db.update(customers).set({
    status: 'closed', name: 'AlphaEdge Corporate (Demo, retired)',
    email: `corporate-demo+retired-${tag}@alphaedgeai.io`,
    walletAddress: '0x' + tag.padStart(40, 'd').slice(-40),
    notes: 'Retired demo: built on the previous settlement day.',
  }).where(and(eq(customers.id, found[0].id), eq(customers.isDemo, 1)));
  return true;
}

export async function seedWithdrawDemo(nowMs = Date.now()): Promise<boolean> {
  if (process.env.WITHDRAW_DEMO === 'off') return false;
  if (!(await retireMisalignedDemo())) return false;

  const id = `demo-alphaedge-corporate-${Date.now().toString(36)}`;
  // Demo payment refs are unique per build (a rebuild after a cycle change
  // must not collide with the retired demo's rows) and never valid hex, so
  // they can never be mistaken for, or collide with, a real Tron tx hash.
  const build = id.slice(-8);
  const demoHash = (n: number) => `demo${build}${String(n).padStart(4, '0')}`.padEnd(64, '0');
  // Walk back through the real calendar: weeks are not all the same length
  // across the move to UTC cutoffs.
  const periods = [lastCompletedWeek(nowMs)];
  while (periods.length < WEEKS) periods.unshift(lastCompletedWeek(periods[0].start));
  const firstStart = periods[0].start;
  const onboardedAt = firstStart;
  const ops: any[] = [];
  const ledger = (v: Partial<typeof withdrawLedger.$inferInsert> & { kind: string; ref: string; before: WState; after: WState; occurredAt: number }) => {
    const { before, after, ...rest } = v;
    ops.push(db.insert(withdrawLedger).values({
      id: crypto.randomUUID(), customerId: id, amountMicro: 0, feeMicro: 0, estimated: 0, createdBy: 'demo-seed', createdAt: nowMs,
      capitalBeforeMicro: before.capital, outstandingBeforeMicro: before.outstanding,
      capitalAfterMicro: after.capital, outstandingAfterMicro: after.outstanding, ...rest,
    }));
  };

  ops.push(db.insert(customers).values({
    id, userId: null, name: 'AlphaEdge Corporate (Demo)', email: DEMO_EMAIL, walletAddress: DEMO_WALLET, venue: 'hyperliquid',
    profitSharePct: BPS / 100, status: 'active', initialCapital: CAPITAL / MICRO, syncFrom: onboardedAt,
    notes: 'Demo account with sample data. Excluded from sync, weekly billing and enforcement.',
    createdBy: 'demo-seed', createdAt: onboardedAt, isDemo: 1, pauseReason: null, minFeeMicro: 10 * MICRO,
  }));
  ops.push(db.insert(customerRateChanges).values({ id: crypto.randomUUID(), customerId: id, pct: BPS / 100, effectiveAt: onboardedAt, setBy: 'demo-seed' }));

  let s: WState = { capital: CAPITAL, outstanding: 0 };
  ledger({ kind: 'opening', ref: 'onboarding', before: { capital: 0, outstanding: 0 }, after: s, amountMicro: CAPITAL, balanceMicro: CAPITAL,
    pctBps: BPS, note: 'Onboarded at 10% profit share', occurredAt: onboardedAt });

  let balance = CAPITAL;
  for (let w = 0; w < WEEKS; w++) {
    const { start, end } = periods[w];
    let withdrawalFee = 0;

    // Week 5: the client withdraws 2,000 mid-week; profit settles first.
    if (w === 4) {
      const at = start + 3 * DAY + 5 * 3_600_000;
      balance = Math.round(balance * 1.021);
      const amount = 2_000 * MICRO;
      const c = crystallise(s, balance, amount, BPS);
      ledger({ kind: 'withdrawal', ref: `demo-wd-${w}`, before: s, after: c.state, amountMicro: amount, balanceMicro: balance,
        profitMicro: c.profit, feeMicro: c.fee, pctBps: BPS, occurredAt: at, note: 'Client withdrawal (demo)' });
      s = c.state; balance -= amount; withdrawalFee = c.fee;
    }

    balance = Math.round(balance * (1 + RETURNS[w]));
    const before = s;
    const c = crystallise(s, balance, 0, BPS);
    s = c.state;
    if (c.fee > 0) {
      ledger({ kind: 'weekly', ref: `week:${start}`, before, after: s, balanceMicro: balance, profitMicro: c.profit,
        feeMicro: c.fee, pctBps: BPS, occurredAt: end });
    }
    const fee = c.fee + withdrawalFee;
    const isLast = w === WEEKS - 1;
    const sid = crypto.randomUUID();
    let paid = 0;
    if (fee > 0 && !isLast) {
      const payAt = end + (w === 2 ? 3 : 1) * DAY + 6 * 3_600_000;
      const r = payOffVenue(s, fee);
      ledger({ kind: 'payment_trc20', ref: demoHash(w), before: s, after: r.state, amountMicro: fee, occurredAt: payAt,
        note: 'USDT TRC20 (demo transaction)' });
      ops.push(db.insert(feePayments).values({
        id: crypto.randomUUID(), customerId: id, txHash: demoHash(w), amountMicro: fee, network: 'TRC20',
        fromAddress: 'TDemoClientWa11etxxxxxxxxxxxxxxxxx', toAddress: 'TDemoTreasuryxxxxxxxxxxxxxxxxxxxxx',
        status: 'demo', reason: 'Demo payment', submittedBy: DEMO_EMAIL, verifiedAt: payAt, createdAt: payAt,
      }));
      s = r.state; paid = fee;
    }
    ops.push(db.insert(weeklySettlements).values({
      id: sid, customerId: id, periodStart: start, periodEnd: end, pctBps: BPS, balanceMicro: balance,
      capitalBeforeMicro: before.capital, outstandingBeforeMicro: before.outstanding,
      profitMicro: c.profit, cutoffFeeMicro: c.fee, withdrawalFeeMicro: withdrawalFee, carriedMicro: 0, feeMicro: fee,
      paidMicro: paid, waivedMicro: 0,
      // The open demo invoice is always shown as current, never overdue: the
      // demo is outside enforcement, so an overdue badge would contradict it.
      dueAt: isLast ? Math.max(end + 3 * DAY, nowMs + 2 * DAY) : end + 3 * DAY, closedAt: paid ? end + DAY : null,
      status: fee === 0 ? 'NO_PROFIT' : paid >= fee ? 'PAID' : 'INVOICED',
      note: w === 2 ? 'Losing week: no fee, loss carried forward' : w === 3 ? 'Recovery below high-water mark: no fee' : null,
      createdAt: end, updatedAt: end,
    }));
  }

  // Mid-week drift since the last cutoff, so the live "this week" figures move.
  const liveBalance = Math.round(balance * 1.012);
  ops.push(db.insert(customerState).values({
    customerId: id, capitalBasis: s.capital / MICRO, outstandingFee: s.outstanding / MICRO, lastBalance: liveBalance / MICRO,
    lastSyncedAt: nowMs, lastLedgerTime: nowMs, lastError: null, syncLockUntil: null,
  }));
  ops.push(db.insert(withdrawAccounts).values({ customerId: id, capitalMicro: s.capital, outstandingMicro: s.outstanding, version: 0, updatedAt: nowMs }));
  await db.batch(ops as [any, ...any[]]);
  return true;
}
