// Weekly profit-share engine. Pure functions: no DB, no network, no clock.
//
// Replaces the float model in lib/profit-share.ts. Same accounting identity,
// three changes:
//   1. Money is integer micro-USDT (1 USDT = 1_000_000). Floats rounded to
//      cents drift once fees are split across thousands of events; integers
//      do not, and every figure on a client statement re-derives exactly.
//   2. The fee rate is basis points per client (1000 = 10%). Set at
//      onboarding, changed forward-only via customer_rate_changes, so clients
//      on 10%, 20% or 50% share one engine.
//   3. Crystallisation runs every Friday 00:00 IST, not only when the client
//      withdraws. That is the "withdraw every week" rule expressed in a
//      non-custodial system: AlphaEdge holds trade-only keys and can never
//      debit the wallet, so the week's fee is invoiced and paid in USDT TRC20.
//
// State per client:
//   capital      the figure profit is measured against (high-water mark).
//   outstanding  fee crystallised but unpaid. It still sits in the client's
//                wallet, so it is excluded from profit, otherwise an unpaid
//                fee would be charged again as profit next week.
//
//   profit = balance - capital - outstanding
//
// After any crystallisation, capital is reset so profit reads exactly zero.
// A loss leaves capital untouched, so the client pays nothing on the recovery
// until equity climbs back above the previous high-water mark.

export const MICRO = 1_000_000;

export type WState = { capital: number; outstanding: number };

export type Crystallisation = {
  state: WState;
  profit: number; // profit measured at the event (can be <= 0)
  fee: number;    // fee crystallised (0 on a loss)
};

export type Application = {
  state: WState;
  applied: number; // amount that reduced the debt
  excess: number;  // amount beyond the debt
};

const assertInt = (n: number, what: string) => {
  if (!Number.isSafeInteger(n)) throw new Error(`${what} must be an integer number of micro-USDT, got ${n}`);
};

export function assertBps(bps: number): void {
  if (!Number.isInteger(bps) || bps < 0 || bps > 10_000) {
    throw new Error(`Profit share must be between 0% and 100% (got ${bps / 100}%)`);
  }
}

/** pct (e.g. 12.5) -> bps (1250). Two decimals of precision, as the onboarding form allows. */
export function pctToBps(pct: unknown): number {
  const n = typeof pct === 'string' ? Number(pct) : pct;
  if (typeof n !== 'number' || !Number.isFinite(n)) throw new Error('Profit share must be a number');
  const bps = Math.round(n * 100);
  assertBps(bps);
  return bps;
}

/** USDT decimal (number or string) -> micro. Rejects more than 6 decimals. */
export function toMicro(v: unknown): number {
  const s = typeof v === 'number' ? v.toFixed(6) : String(v ?? '').trim();
  const m = /^(-)?(\d+)(?:\.(\d{1,6})\d*)?$/.exec(s);
  if (!m) throw new Error(`Invalid USDT amount: ${v}`);
  if (typeof v === 'string' && /\.\d{7,}$/.test(s)) throw new Error(`USDT has 6 decimals; got ${v}`);
  const micro = Number(m[2]) * MICRO + Number((m[3] ?? '').padEnd(6, '0') || '0');
  assertInt(micro, 'amount');
  return m[1] ? -micro : micro;
}

/** Venue balances arrive as floats; round half away from zero to the micro. */
export const floatToMicro = (n: number): number => {
  if (!Number.isFinite(n)) throw new Error(`Non-finite balance ${n}`);
  return Math.round(n * MICRO);
};

export const fromMicro = (m: number): number => m / MICRO;

/** Fee on a positive profit. Floors to the micro-unit: sub-unit dust stays with the client. */
export function feeOf(profit: number, bps: number): number {
  assertInt(profit, 'profit');
  assertBps(bps);
  if (profit <= 0) return 0;
  return Number((BigInt(profit) * BigInt(bps)) / BigInt(10_000));
}

export const profitOf = (balance: number, s: WState): number => balance - s.capital - s.outstanding;

/** Fee the client would owe if the week closed at this balance. */
export const projectedFee = (balance: number, s: WState, bps: number): number => feeOf(profitOf(balance, s), bps);

export function deposit(s: WState, amount: number): WState {
  assertInt(amount, 'deposit');
  if (amount <= 0) throw new Error('Deposit must be positive');
  return { ...s, capital: s.capital + amount };
}

/**
 * Crystallise at a balance. `amount` is what leaves the wallet at the same
 * moment: 0 for the Friday run, the withdrawn amount for a client withdrawal.
 * Withdrawals therefore settle all profit first, exactly like the weekly run.
 */
export function crystallise(s: WState, balanceBefore: number, amount: number, bps: number): Crystallisation {
  assertInt(balanceBefore, 'balance');
  assertInt(amount, 'amount');
  if (amount < 0) throw new Error('Withdrawal amount must be >= 0');
  const profit = profitOf(balanceBefore, s);
  if (profit <= 0) {
    // Loss or flat: no fee. Capital falls by the withdrawn amount only, which
    // preserves the loss gap (high-water mark).
    return { state: { ...s, capital: s.capital - amount }, profit, fee: 0 };
  }
  const fee = feeOf(profit, bps);
  const outstanding = s.outstanding + fee;
  // Choose capital so that profit after the event is exactly zero:
  //   (balanceBefore - amount) - capital - outstanding = 0
  const capital = balanceBefore - amount - outstanding;
  return { state: { capital, outstanding }, profit, fee };
}

/**
 * Fee paid OFF the trading wallet (USDT TRC20 from the client's own funds),
 * or waived. The trading balance is unchanged and the debt shrinks, so
 * capital rises by the same amount; otherwise the settled sum would reappear
 * as profit and be charged again.
 */
export function payOffVenue(s: WState, amount: number): Application {
  assertInt(amount, 'payment');
  if (amount <= 0) throw new Error('Payment must be positive');
  const applied = Math.min(amount, Math.max(0, s.outstanding));
  return {
    state: { outstanding: s.outstanding - applied, capital: s.capital + applied },
    applied,
    excess: amount - applied,
  };
}

/**
 * Fee paid FROM the trading wallet (a Hyperliquid transfer to the AlphaEdge
 * fee address). Balance and debt fall together: profit unchanged. Anything
 * beyond the debt left the wallet like a withdrawal, so capital falls by it.
 */
export function payOnVenue(s: WState, amount: number): Application {
  assertInt(amount, 'payment');
  if (amount <= 0) throw new Error('Payment must be positive');
  const applied = Math.min(amount, Math.max(0, s.outstanding));
  const excess = amount - applied;
  return { state: { outstanding: s.outstanding - applied, capital: s.capital - excess }, applied, excess };
}

// ---------------------------------------------------------------------------
// Calendar: a settlement week runs Friday 00:00 IST -> next Friday 00:00 IST
// (changed from Monday on 2026-12-22). IST has no DST, so +05:30 is exact.
// The cron in vercel.json must fire just after this cutoff:
//   Thursday 19:00 UTC = Friday 00:30 IST.
// ---------------------------------------------------------------------------

const IST = 330 * 60_000;
const DAY = 86_400_000;

/** JS weekday of the cutoff (0 = Sunday). */
export const SETTLEMENT_WEEKDAY = 5;
export const SETTLEMENT_DAY = 'Friday';

export function lastCompletedWeekIST(nowMs: number): { start: number; end: number } {
  const ist = new Date(nowMs + IST);
  const sinceCutoffDay = (ist.getUTCDay() - SETTLEMENT_WEEKDAY + 7) % 7;
  const end = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate() - sinceCutoffDay) - IST;
  return { start: end - 7 * DAY, end };
}

/** True when `ms` is exactly a settlement cutoff (Friday 00:00 IST). */
export const isCutoff = (ms: number): boolean => lastCompletedWeekIST(ms).end === ms;

export const nextCutoffIST = (nowMs: number): number => lastCompletedWeekIST(nowMs).end + 7 * DAY;

// ---------------------------------------------------------------------------
// TRC20 address check (base58, 34 chars, starts with T). Format only; the
// checksum is verified implicitly when TronGrid resolves the transfer.
// ---------------------------------------------------------------------------
export const isTronAddress = (a: unknown): a is string =>
  typeof a === 'string' && /^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(a.trim());
export const isTronTxHash = (h: unknown): h is string =>
  typeof h === 'string' && /^[0-9a-fA-F]{64}$/.test(h.trim());
