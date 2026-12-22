import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const file = path.join(tmpdir(), `level-release-${process.pid}.db`);
process.env.DATABASE_URL = `file:${file}`;
delete process.env.TURSO_DATABASE_URL;

test('releasing a tier clears its locks for good, leaves others locked and limits armed', async () => {
  const { initDb } = await import('../src/db/init');
  const { db } = await import('../src/db');
  const { simulatorTrades, levelLocks } = await import('../src/db/schema');
  const { getLevelStates, releaseLevel } = await import('../src/lib/engine');
  const { eq } = await import('drizzle-orm');
  await initDb();
  // The migration's one-off release stamps Level 1; start this test unstamped.
  const [seeded] = await db.select().from(levelLocks).where(eq(levelLocks.level, 1));
  assert.ok(Math.abs(seeded.dayResetAt! - Date.now()) < 60_000);
  await db.delete(levelLocks);

  let n = 0;
  const trade = (level: number, pnl: number) => db.insert(simulatorTrades).values({
    id: `t${++n}`, level, roundId: n, asset: 'BTC-PERP', timestamp: '', strikePrice: 1, expiryPrice: 1,
    side: 'BUY', size: 1, entryPrice: 0.5, exitPrice: 0, outcome: pnl > 0 ? 'WIN' : 'LOSS', pnl, createdAt: Date.now(),
  });
  const wait = () => new Promise(r => setTimeout(r, 10));
  const state = async (l: number) => (await getLevelStates(0)).find(s => s.level === l)!;

  // Loss breaker: L1 and L2 both down 20%.
  await trade(1, -1000); await trade(2, -2000); await wait();
  assert.equal((await state(1)).dailyStopActive, true);
  assert.equal((await state(2)).dailyStopActive, true);
  await releaseLevel(1); await wait();
  for (let i = 0; i < 2; i++) assert.equal((await state(1)).dailyStopActive, false); // must not re-trip
  assert.equal((await state(2)).dailyStopActive, true);
  assert.equal((await state(1)).bankroll, 4000); // history kept
  assert.equal((await state(1)).tradesToday, 0);

  // Still armed: 15% of the released 4,000 is 600.
  await trade(1, -500); assert.equal((await state(1)).dailyStopActive, false);
  await trade(1, -100); assert.equal((await state(1)).dailyStopActive, true);

  // Profit lock releases the same way.
  await releaseLevel(1); await wait();
  await trade(1, 1000);
  assert.equal((await state(1)).profitLockActive, true);
  await wait(); await releaseLevel(1); await wait();
  for (let i = 0; i < 2; i++) assert.equal((await state(1)).profitLockActive, false);
  rmSync(file, { force: true });
});
