import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const file = path.join(tmpdir(), `gold-instrument-${process.pid}.db`);
process.env.DATABASE_URL = `file:${file}`;
delete process.env.TURSO_DATABASE_URL;

const PAXG = 3578, GOLD = 3598;
let goldDexUp = true;

// Hyperliquid stub: PAXG and GOLD trade $20 apart; everything else is flat.
globalThis.fetch = (async (url: any, init: any) => {
  if (!String(url).includes('hyperliquid')) throw new Error('offline');
  const body = JSON.parse(init.body);
  const json = (x: unknown) => new Response(JSON.stringify(x), { status: 200 });
  if (body.type === 'allMids') {
    if (body.dex === 'xyz') return goldDexUp ? json({ 'xyz:GOLD': String(GOLD) }) : new Response('', { status: 503 });
    return json({ BTC: '45000', ETH: '1500', PAXG: String(PAXG) });
  }
  if (body.type === 'candleSnapshot') {
    const { coin, interval, startTime, endTime } = body.req;
    const base = ({ BTC: 45000, ETH: 1500, PAXG, 'xyz:GOLD': GOLD } as Record<string, number>)[coin];
    const step = interval === '1m' ? 60_000 : 300_000;
    const out = [];
    for (let t = Math.floor(startTime / step) * step, i = 0; t <= endTime; t += step, i++) {
      out.push({ t, c: String(base * (1 + (i % 2 ? 0.0001 : 0))) });
    }
    return json(out);
  }
  throw new Error(`unexpected ${body.type}`);
}) as typeof fetch;

test('switching XAU from PAXG to GOLD never settles or enters across the two prices', async () => {
  const { initDb } = await import('../src/db/init');
  const { db } = await import('../src/db');
  const { engineRounds, simulatorTrades } = await import('../src/db/schema');
  const { engineTick, getMarks, ROUND_MS } = await import('../src/lib/engine');
  const { eq } = await import('drizzle-orm');
  await initDb();

  const epoch = Math.floor(Date.now() / ROUND_MS);
  const row = (e: number) => ({
    id: `XAU_${e}`, asset: 'XAU', epoch: e, startedAt: e * ROUND_MS, expiresAt: (e + 1) * ROUND_MS, status: 'open',
  });
  // Both written by the old build: no feed_coin, PAXG strikes.
  await db.insert(engineRounds).values({
    ...row(epoch - 2), strikePrice: PAXG + 5, side: 'BUY', size: 10, entryPrice: 0.5, levelSizes: '{"4":10}',
  });
  await db.insert(engineRounds).values({ ...row(epoch), strikePrice: PAXG });

  const tick = await engineTick();
  assert.deepEqual(tick.errors.filter(e => e.startsWith('settle') || e.startsWith('open')), []);

  const [trade] = await db.select().from(simulatorTrades).where(eq(simulatorTrades.roundId, epoch - 2));
  assert.ok(Math.abs(trade.expiryPrice - PAXG) < 1, `settled at ${trade.expiryPrice}, expected PAXG`);
  assert.equal(trade.outcome, 'LOSS'); // against GOLD this would have been a false win

  const [legacy] = await db.select().from(engineRounds).where(eq(engineRounds.id, `XAU_${epoch}`));
  assert.equal(legacy.side, null); // no entry on the phantom $20 edge

  // A round opened by this build is struck and stamped on GOLD.
  await db.delete(engineRounds).where(eq(engineRounds.id, `XAU_${epoch}`));
  await engineTick();
  const rounds = await db.select().from(engineRounds).where(eq(engineRounds.asset, 'XAU'));
  const fresh = rounds.find(r => r.epoch >= epoch)!;
  assert.equal(fresh.feedCoin, 'xyz:GOLD');
  assert.equal(fresh.strikePrice, GOLD);

  // Gold dex outage: BTC and ETH keep their marks, XAU sits out.
  goldDexUp = false;
  await new Promise(r => setTimeout(r, 1600)); // past the marks cache
  assert.deepEqual(Object.keys(await getMarks()).sort(), ['BTC-PERP', 'ETH-PERP']);
  rmSync(file, { force: true });
});
