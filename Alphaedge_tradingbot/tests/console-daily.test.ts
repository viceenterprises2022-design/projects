import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AnalyticsAccumulator, dailyRows, istDay } from '../src/lib/analytics';

const row = (createdAt: number, level: number, asset: string, side: string, pnl: number) =>
  ({ id: String(createdAt) + asset, createdAt, level, asset, side, outcome: pnl > 0 ? 'WIN' : 'LOSS', pnl, size: 10, entryPrice: 0.5 });

test('IST day boundary: 18:29 UTC is still the same IST day, 18:30 UTC is the next', () => {
  assert.equal(istDay(Date.parse('2026-12-20T18:29:59Z')), '2026-12-20');
  assert.equal(istDay(Date.parse('2026-12-20T18:30:00Z')), '2026-12-21');
});

test('daily rows aggregate per day, tier, asset and side, and sum to the tier stats', () => {
  const acc = new AnalyticsAccumulator();
  const t0 = Date.parse('2026-12-20T04:00:00Z');
  acc.push(row(t0, 1, 'BTC', 'UP', 1.25));
  acc.push(row(t0 + 1000, 1, 'BTC', 'UP', -0.5));
  acc.push(row(t0 + 2000, 2, 'ETH', 'DOWN', 2));
  acc.push(row(t0 + 86_400_000, 1, 'BTC', 'UP', -1.35));
  const d = dailyRows(acc);
  assert.equal(d.length, 3);
  assert.deepEqual(d[0], ['2026-12-20', 1, 'BTC', 'UP', 0.75, 2, 1, 10]);
  const total = d.reduce((a, r) => a + r[4], 0);
  assert.equal(Math.round(total * 100) / 100, Math.round(acc.result()['0'].stats.net * 100) / 100);
});
