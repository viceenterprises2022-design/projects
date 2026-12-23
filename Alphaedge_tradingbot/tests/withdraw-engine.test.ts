import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  crystallise, cutoffJustPassed, deposit, feeOf, isCutoff, lastCompletedWeek, MICRO, nextCutoff, payOffVenue, payOnVenue, pctToBps,
  profitOf, projectedFee, toMicro, isTronAddress, isTronTxHash, type WState,
} from '../src/lib/withdraw/engine';

const U = (n: number) => Math.round(n * MICRO);
const start = (capital: number): WState => ({ capital: U(capital), outstanding: 0 });

test("owner's examples at custom rates: capital 1,000, balance 1,500", () => {
  assert.equal(projectedFee(U(1500), start(1000), pctToBps(10)), U(50));
  assert.equal(projectedFee(U(1500), start(1000), pctToBps(50)), U(250));
  assert.equal(projectedFee(U(1500), start(1000), pctToBps(12.5)), U(62.5));
  assert.equal(projectedFee(U(1500), start(1000), pctToBps(20)), U(100));
});

test('rates outside 0..100 or with more than 2 decimals of a percent are rejected', () => {
  assert.throws(() => pctToBps(101));
  assert.throws(() => pctToBps(-1));
  assert.equal(pctToBps('15'), 1500);
});

test('weekly crystallisation resets profit to zero and books the fee as due', () => {
  const c = crystallise(start(1000), U(1500), 0, 1000);
  assert.equal(c.fee, U(50));
  assert.deepEqual(c.state, { capital: U(1450), outstanding: U(50) });
  assert.equal(profitOf(U(1500), c.state), 0);
});

test('unpaid fee is never charged again as profit', () => {
  const w1 = crystallise(start(1000), U(1500), 0, 1000);
  const w2 = crystallise(w1.state, U(1500), 0, 1000); // flat week, fee still unpaid
  assert.equal(w2.fee, 0);
  assert.equal(w2.state.outstanding, U(50));
});

test('high-water mark: losing week free, recovery free, only new highs charged', () => {
  let s = crystallise(start(1000), U(1100), 0, 1000).state;            // +100 -> fee 10
  s = payOffVenue(s, U(10)).state;                                      // paid in TRC20
  const loss = crystallise(s, U(1000), 0, 1000);                        // -100
  assert.equal(loss.fee, 0);
  const recovery = crystallise(loss.state, U(1100), 0, 1000);           // back to old high
  assert.equal(recovery.fee, 0);
  const newHigh = crystallise(recovery.state, U(1150), 0, 1000);        // +50 above it
  assert.equal(newHigh.fee, U(5));
});

test('off-venue TRC20 payment: wallet untouched, so capital rises by the payment', () => {
  const s = crystallise(start(1000), U(1500), 0, 1000).state;
  const r = payOffVenue(s, U(50));
  assert.deepEqual(r.state, { capital: U(1500), outstanding: 0 });
  assert.equal(profitOf(U(1500), r.state), 0);
  const over = payOffVenue(s, U(80));
  assert.equal(over.applied, U(50));
  assert.equal(over.excess, U(30));
});

test('on-venue payment: balance and debt fall together', () => {
  const s = crystallise(start(1000), U(1500), 0, 1000).state;
  const r = payOnVenue(s, U(50));
  assert.equal(profitOf(U(1450), r.state), 0);
});

test('mid-week withdrawal settles profit first, at the client rate', () => {
  const c = crystallise(start(1000), U(1500), U(300), 2000);
  assert.equal(c.fee, U(100));
  assert.equal(profitOf(U(1200), c.state), 0);
});

test('deposit is capital, not profit', () => {
  const s = deposit(start(1000), U(500));
  assert.equal(profitOf(U(1500), s), 0);
});

test('micro precision and floor rounding', () => {
  assert.equal(toMicro('12.345678'), 12_345_678);
  assert.throws(() => toMicro('1.1234567'));
  assert.equal(feeOf(999, 1000), 99);
});

const T = Date.parse, isoOf = (ms: number) => new Date(ms).toISOString();

test('calendar: the 24 Dec 2026 run is unchanged by the move to UTC', () => {
  const w = lastCompletedWeek(T('2026-12-24T19:00:00Z'));
  assert.equal(isoOf(w.start), '2026-12-17T18:30:00.000Z');
  assert.equal(isoOf(w.end), '2026-12-24T18:30:00.000Z');
  assert.equal(isoOf(lastCompletedWeek(T('2026-12-24T18:29:59Z')).end), '2026-12-17T18:30:00.000Z');
  assert.equal(isoOf(nextCutoff(T('2026-12-23T18:00:00Z'))), '2026-12-24T18:30:00.000Z');
  assert.ok(!isCutoff(T('2026-12-20T18:30:00Z')), 'Monday is not a cutoff');
});

test('calendar: from 1 Jan 2027 weeks close Friday 00:00 UTC', () => {
  assert.equal(isoOf(nextCutoff(T('2026-12-24T18:30:00Z'))), '2027-01-01T00:00:00.000Z');
  assert.ok(!isCutoff(T('2026-12-31T18:30:00Z')), 'old cutoff no longer applies');
  assert.deepEqual(lastCompletedWeek(T('2027-01-01T00:30:00Z')), { start: T('2026-12-24T18:30:00Z'), end: T('2027-01-01T00:00:00Z') });
  assert.deepEqual(lastCompletedWeek(T('2027-01-08T00:30:00Z')), { start: T('2027-01-01T00:00:00Z'), end: T('2027-01-08T00:00:00Z') });
  assert.equal(new Date(T('2027-01-08T00:00:00Z')).getUTCDay(), 5);
});

test('calendar: weeks are contiguous, with no gap or overlap across the change', () => {
  let w = lastCompletedWeek(T('2027-03-01T00:00:00Z'));
  for (let i = 0; i < 20; i++) {
    const p = lastCompletedWeek(w.start);
    assert.equal(p.end, w.start); assert.equal(nextCutoff(p.end), w.end); assert.ok(isCutoff(w.end));
    w = p;
  }
});

test('cron: only the firing right after a real cutoff settles', () => {
  const run = (s: string) => cutoffJustPassed(T(s));
  assert.ok(run('2026-12-24T19:00:30Z'));
  assert.ok(!run('2026-12-25T00:30:00Z'), 'new cron idle in the last IST week');
  assert.ok(!run('2026-12-31T19:00:00Z'), 'old cron idle after the change');
  assert.ok(run('2027-01-01T00:30:30Z'));
  assert.ok(!run('2027-01-07T19:00:00Z'));
  assert.ok(run('2027-01-08T00:30:30Z'));
});

test('TRC20 formats', () => {
  assert.ok(isTronAddress('TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'));
  assert.ok(!isTronAddress('0x' + 'a'.repeat(40)));
  assert.ok(isTronTxHash('a'.repeat(64)));
  assert.ok(!isTronTxHash('demo'.padEnd(64, '0')));
});
