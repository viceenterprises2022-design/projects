import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  crystallise, deposit, feeOf, isCutoff, lastCompletedWeekIST, MICRO, nextCutoffIST, payOffVenue, payOnVenue, pctToBps,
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

test('IST calendar: Friday 00:30 IST run (Thu 19:00 UTC) sees the week that just closed', () => {
  // Thu 24 Dec 2026 19:00 UTC = Fri 25 Dec 00:30 IST
  const { start: s, end } = lastCompletedWeekIST(Date.parse('2026-12-24T19:00:00Z'));
  assert.equal(new Date(end).toISOString(), '2026-12-24T18:30:00.000Z');   // Fri 25 Dec 00:00 IST
  assert.equal(new Date(s).toISOString(), '2026-12-17T18:30:00.000Z');     // Fri 18 Dec 00:00 IST
  assert.ok(isCutoff(end));
  assert.ok(!isCutoff(Date.parse('2026-12-20T18:30:00Z')), 'Monday 00:00 IST is no longer a cutoff');
});

test('IST calendar: next cutoff is the coming Friday 00:00 IST, including just before and after it', () => {
  assert.equal(new Date(nextCutoffIST(Date.parse('2026-12-22T09:30:00Z'))).toISOString(), '2026-12-24T18:30:00.000Z'); // Tue 15:00 IST
  assert.equal(new Date(nextCutoffIST(Date.parse('2026-12-24T18:29:59Z'))).toISOString(), '2026-12-24T18:30:00.000Z'); // Thu 23:59:59 IST
  assert.equal(new Date(nextCutoffIST(Date.parse('2026-12-24T18:30:00Z'))).toISOString(), '2026-12-31T18:30:00.000Z'); // exactly at cutoff
});

test('TRC20 formats', () => {
  assert.ok(isTronAddress('TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'));
  assert.ok(!isTronAddress('0x' + 'a'.repeat(40)));
  assert.ok(isTronTxHash('a'.repeat(64)));
  assert.ok(!isTronTxHash('demo'.padEnd(64, '0')));
});
