import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(tmpdir(), 'goldpro-reset-'));
process.env.DATABASE_URL = `file:${path.join(dir, 'x.db')}`;
delete process.env.TURSO_DATABASE_URL;

test('0028 zeroes every tier, archives history, clears locks and starts Gold Pro at $2,500', async () => {
  const { db } = await import('../src/db');
  const { migrate } = await import('drizzle-orm/libsql/migrator');
  const { demoAccount, simulatorTrades, levelLocks, engineRounds } = await import('../src/db/schema');
  const { getLevelStates, LEVELS, riskPerTradeFor } = await import('../src/lib/engine');

  // Bring the database to the state just before 0028, then dirty it.
  const before = path.join(dir, 'before');
  cpSync('drizzle', before, { recursive: true });
  const jp = path.join(before, 'meta/_journal.json');
  const j = JSON.parse(readFileSync(jp, 'utf8'));
  j.entries = j.entries.filter((e: { idx: number }) => e.idx < 28);
  writeFileSync(jp, JSON.stringify(j));
  await migrate(db, { migrationsFolder: before });

  const old = Date.now() - 60_000;
  await db.insert(demoAccount).values({ id: 'demo', baseUsd: 10_000, startedAt: old - 1 }).onConflictDoUpdate({ target: demoAccount.id, set: { startedAt: old - 1 } });
  for (const level of [1, 2, 3, 4]) {
    await db.insert(simulatorTrades).values({
      id: `t${level}`, level, roundId: level, asset: 'BTC-PERP', timestamp: '', strikePrice: 1, expiryPrice: 1,
      side: 'BUY', size: 1, entryPrice: 0.5, exitPrice: 0, outcome: 'LOSS', pnl: -900, createdAt: old,
    });
  }
  await db.insert(levelLocks).values({ level: 2, lossLockedAt: old, updatedAt: old });
  await db.insert(engineRounds).values({ id: 'r', asset: 'XAU', epoch: 1, startedAt: old, expiresAt: old, strikePrice: 1, status: 'open' });

  await migrate(db, { migrationsFolder: 'drizzle' });

  const [acct] = await db.select().from(demoAccount);
  const states = await getLevelStates(acct.startedAt);
  const want: Record<number, number> = { 4: 2_500, 1: 5_000, 2: 10_000, 3: 25_000 };
  for (const s of states) {
    assert.equal(s.bankroll, want[s.level]);
    assert.deepEqual([s.pnl, s.wins, s.losses, s.tradesToday], [0, 0, 0, 0]);
    assert.equal(s.dailyStopActive || s.profitLockActive, false);
  }
  assert.equal(states.length, 4);
  assert.equal((await db.select().from(simulatorTrades)).length, 4); // archived, not deleted
  assert.equal((await db.select().from(engineRounds))[0].status, 'skipped');

  // Untouched rules.
  assert.equal(riskPerTradeFor(2_500), 0.02);
  assert.deepEqual([4, 1, 2, 3].map(l => LEVELS[l].dailyTrades), [null, 50, 100, 250]);
  rmSync(dir, { recursive: true, force: true });
});
