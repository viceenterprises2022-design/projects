// Admin portal against the real migrations on a throwaway libSQL file.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DATABASE_URL = `file:${join(mkdtempSync(join(tmpdir(), 'ae-admin-')), 'test.db')}`;
process.env.ALPHAEDGE_TREASURY_TRC20 = 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE';
const KEY = 'k'.repeat(32);
const DAY = 86_400_000;
const venue: Record<string, { balance: number; ledger: unknown[] }> = {};
const W1 = '0x' + 'a'.repeat(40), W2 = '0x' + 'b'.repeat(40);

const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
  if (!String(url).includes('hyperliquid')) return realFetch(url, init);
  const b = JSON.parse(String(init!.body));
  const v = venue[b.user] ?? { balance: 0, ledger: [] };
  const out = b.type === 'clearinghouseState' ? { marginSummary: { accountValue: String(v.balance) } }
    : b.type === 'spotClearinghouseState' ? { balances: [] }
      : b.type === 'userNonFundingLedgerUpdates' ? (v.ledger as { time: number }[]).filter(e => e.time >= b.startTime) : [];
  return new Response(JSON.stringify(out), { status: 200 });
}) as typeof fetch;

let m: typeof import('../src/lib/admin/metrics');
let tel: typeof import('../src/lib/admin/telemetry');
let cust: typeof import('../src/lib/customers');
let svc: typeof import('../src/lib/withdraw/service');
let dbm: typeof import('../src/db');
let s: typeof import('../src/db/schema');
before(async () => {
  await (await import('../src/db/init')).initDb();
  m = await import('../src/lib/admin/metrics'); tel = await import('../src/lib/admin/telemetry');
  cust = await import('../src/lib/customers'); svc = await import('../src/lib/withdraw/service');
  dbm = await import('../src/db'); s = await import('../src/db/schema');
});
const near = (a: number, b: number, msg?: string) => assert.ok(Math.abs(a - b) < 0.01, `${msg ?? ''} expected ${b}, got ${a}`);

test('live scope is empty while only the demo account exists', async () => {
  const live = await m.moneyMetrics('live', Date.now());
  assert.equal(live.clients.total, 0);
  assert.equal(live.totals.aum, 0);
  assert.equal(live.weeks.length, 0);
});

test('demo totals satisfy balance + withdrawn - deposited = profit', async () => {
  const d = await m.moneyMetrics('demo', Date.now());
  assert.equal(d.clients.total, 1);
  assert.equal(d.totals.payouts, 2000);
  near(d.totals.profit, d.totals.aum + d.totals.payouts - d.totals.deposited, 'demo identity');
  const detail = (await svc.withdrawDetail(d.book[0].id))!;
  near(d.totals.feesPaid, detail.lifetime.feesPaid, 'fees');
  near(d.totals.due, detail.position.amountDue, 'due');
  // Weekly buckets must add back up to the lifetime figures.
  near(d.weeks.reduce((a, w) => a + w.payouts, 0), d.totals.payouts, 'payouts by week');
  near(d.weeks.reduce((a, w) => a + w.fees, 0), d.totals.feesPaid, 'fees by week');
  near(d.weeks.reduce((a, w) => a + w.profit, 0) + d.totals.openProfit, d.totals.profit, 'profit by week');
  // Each settlement sits in the week whose cutoff it closes.
  const ends = new Set(detail.settlements.map(x => x.periodEnd));
  assert.equal(d.weeks.filter(w => ends.has(w.t)).length, ends.size);
});

test('live totals across a winner, a loser, a withdrawal and a payment', async () => {
  venue[W1] = { balance: 1000, ledger: [] }; venue[W2] = { balance: 5000, ledger: [] };
  const a = await cust.createCustomer({ name: 'Winner', email: 'w@x.io', walletAddress: W1, profitSharePct: 10 }, 'o');
  await cust.createCustomer({ name: 'Loser', email: 'l@x.io', walletAddress: W2, profitSharePct: 50 }, 'o');
  venue[W1].balance = 1500; venue[W2].balance = 4600;
  await cust.syncAll();
  let d = await m.moneyMetrics('live', Date.now());
  assert.deepEqual([d.totals.aum, d.totals.deposited, d.totals.profit, d.totals.projectedFees], [6100, 6000, 100, 50]);
  assert.equal(d.totals.inProfit, 1);

  // The winner withdraws 300: profit of 500 settles, a 50 fee falls due.
  venue[W1].ledger.push({ time: Date.now(), hash: '0x' + '1'.repeat(64), delta: { type: 'withdraw', usdc: '300', fee: '0', nonce: 1 } });
  venue[W1].balance = 1200;
  await cust.syncAll();
  await svc.recordManualPayment(a.id, 20, 'ref-1', null, 'o', cust.withLock);
  d = await m.moneyMetrics('live', Date.now() + 1);
  assert.equal(d.totals.payouts, 300);
  assert.equal(d.totals.payoutsMtd, 300);
  assert.equal(d.totals.feesPaid, 20);
  assert.equal(d.totals.due, 30);
  near(d.totals.profit, 100, 'withdrawing and paying a fee must not change profit');
  near(d.totals.profit, d.totals.aum + d.totals.payouts - d.totals.deposited, 'live identity');
  assert.equal((await m.moneyMetrics('demo', Date.now())).clients.total, 1, 'live clients never leak into demo');
});

test('a run reported twice counts once; late reports keep the newest state', async () => {
  const now = Date.now();
  const run = { runId: 'r1', agentId: 'ops', model: 'claude-sonnet-5-5', status: 'ok' as const, startedAt: now, durationMs: 1000,
    inputTokens: 1_000_000, outputTokens: 100_000, cacheReadTokens: 1_000_000, agent: { name: 'Ops', expectedEveryMin: 60, dailyTokenBudget: 100 } };
  assert.deepEqual(await tel.recordAgentRun(run, now), { id: 'ops:r1', duplicate: false, costUsd: 3.1 });
  assert.equal((await tel.recordAgentRun(run, now)).duplicate, true);
  await tel.recordAgentRun({ runId: 'r0', agentId: 'ops', model: 'mystery', status: 'error', error: 'old', startedAt: now - 1000, inputTokens: 5 }, now);
  const a = await m.agentMetrics(now);
  assert.equal(a.last30.runs, 2);
  assert.equal(a.last30.tokens, 2_100_005);
  near(a.last30.cost, 3.1);
  assert.equal(a.last30.unpriced, 1);
  near(a.last30.costPerRun!, 3.1, 'unpriced runs must not dilute cost per run');
  const ops = a.agents[0];
  assert.deepEqual([ops.name, ops.state, ops.overBudget, ops.budget], ['Ops', 'healthy', true, 100]);
  assert.equal((await m.agentMetrics(now + 3 * 3_600_000)).agents[0].state, 'late');
});

test('malformed runs are refused', () => {
  const ok = { runId: 'x', agentId: 'a', model: 'm', status: 'ok' };
  const now = Date.now();
  for (const bad of [null, [], { ...ok, runId: '' }, { ...ok, agentId: 'a b' }, { ...ok, status: 'fine' }, { ...ok, inputTokens: -1 },
    { ...ok, inputTokens: 1.5 }, { ...ok, inputTokens: '5' }, { ...ok, costUsd: -1 }, { ...ok, startedAt: Math.floor(now / 1000) }, { ...ok, startedAt: now + DAY }]) {
    assert.throws(() => tel.parseRun(bad, now), JSON.stringify(bad));
  }
});

test('trade rollup equals a direct scan, before and after midnight, and survives a reset', async () => {
  const { db } = dbm;
  const mid = m.utcMidnight(Date.now());
  await m.tradeRollup(Date.now()); // creates the demo account row
  await db.update(s.demoAccount).set({ startedAt: mid - 3 * DAY + 5000 });
  let i = 0;
  const add = (at: number, pnl: number, level = 1) => db.insert(s.simulatorTrades).values({
    id: `t${i++}`, level, roundId: i, asset: 'BTC', timestamp: '', strikePrice: 1, expiryPrice: 1, side: 'BUY', size: 1, entryPrice: 1, exitPrice: 1,
    outcome: pnl > 0 ? 'WIN' : 'LOSS', pnl, createdAt: at });
  await add(mid - 3 * DAY, 999);            // before the reset: never counted
  await add(mid - 3 * DAY + 6000, 10); await add(mid - DAY, -4); await add(mid - 1, 7); await add(mid, 100); await add(mid + 1000, -50, 4);
  const net = (r: Awaited<ReturnType<typeof m.tradeRollup>>) => r.rows.reduce((a, x) => a + x.grossWin - x.grossLoss, 0);
  const noon = mid + DAY / 2;
  for (const t of [mid + 60_000, noon, noon]) near(net(await m.tradeRollup(t)), 63, 'today');
  // Next day: today's rows close exactly once, new rows are read live.
  await add(mid + DAY + 60_000, 5);
  for (const t of [mid + DAY + 120_000, mid + DAY + DAY / 2, mid + DAY + DAY / 2]) {
    const r = await m.tradeRollup(t);
    near(net(r), 68, 'next day');
    assert.equal(r.rows.reduce((a, x) => a + x.n, 0), 6);
  }
  await db.update(s.demoAccount).set({ startedAt: mid + DAY + 60_000 });
  near(net(await m.tradeRollup(mid + DAY + DAY / 2)), 5, 'after reset');
});

test('job heartbeats: waiting, failing, recovered, late', async () => {
  const jobs = await import('../src/lib/admin/jobs');
  const state = async (now: number) => (await m.opsMetrics(now)).jobs.find(j => j.id === 'wallet-sync')!.state;
  assert.equal(await state(Date.now()), 'waiting');
  await jobs.recordJob('wallet-sync', Date.now(), { ok: false, error: 'HTTP 502' });
  assert.equal(await state(Date.now()), 'failing');
  await new Promise(r => setTimeout(r, 5));
  await jobs.recordJob('wallet-sync', Date.now(), { ok: true });
  assert.equal(await state(Date.now()), 'healthy');
  assert.equal(await state(Date.now() + 20 * 60_000), 'late');
});

test('ingest endpoint: closed without a key, rejects a wrong key, stores with the right one', async () => {
  const { POST } = await import('../src/app/api/agents/runs/route');
  const { NextRequest } = await import('next/server');
  const call = (auth: string, body: string) => POST(new NextRequest('https://x/api/agents/runs', { method: 'POST', body, headers: { authorization: auth } }));
  const body = JSON.stringify({ runId: 'http', agentId: 'http-agent', model: 'claude-haiku-5-5', status: 'ok', inputTokens: 10 });
  assert.equal((await call('Bearer undefined', body)).status, 503);
  process.env.AGENT_INGEST_KEY = KEY;
  assert.equal((await call('Bearer nope', body)).status, 401);
  assert.equal((await call('', body)).status, 401);
  assert.equal((await call(`Bearer ${KEY}`, '{')).status, 400);
  assert.equal((await call(`Bearer ${KEY}`, body)).status, 200);
});

test('snapshot always raises live alerts, even while the demo account is shown', async () => {
  const live = await m.portalSnapshot('live'), demo = await m.portalSnapshot('demo');
  assert.equal(demo.money.scope, 'demo');
  assert.deepEqual(demo.alerts.map(a => a.text), live.alerts.map(a => a.text));
  assert.ok(live.alerts.some(a => a.text.includes('CRON_SECRET')));
});

// Regressions found in review of PR #7.
test('closing a client keeps lifetime profit, and drops them from later AUM points', async () => {
  const { eq } = await import('drizzle-orm');
  const { db } = dbm;
  const before = await m.moneyMetrics('live', Date.now());
  const loser = before.book.find(c => c.name === 'Loser')!, winner = before.book.find(c => c.name === 'Winner')!;
  const end = Date.now() - 20 * DAY;
  const week = (customerId: string, periodEnd: number, balance: number) => ({
    id: `${customerId}-${periodEnd}`, customerId, periodStart: periodEnd - 7 * DAY, periodEnd, status: 'NO_PROFIT', pctBps: 0,
    balanceMicro: balance * 1e6, capitalBeforeMicro: 0, outstandingBeforeMicro: 0, dueAt: periodEnd, createdAt: 0, updatedAt: 0 });
  await db.insert(s.weeklySettlements).values([week(loser.id, end, 5000), week(winner.id, end, 1000), week(winner.id, end + 7 * DAY, 1100)]);
  assert.deepEqual((await m.moneyMetrics('live', Date.now())).aumSeries.slice(0, 2).map(p => p.v), [6000, 6100], 'an open client is carried over a missed week');
  await cust.updateCustomer(loser.id, { status: 'closed' }, 'o');
  const after = await m.moneyMetrics('live', Date.now());
  near(after.totals.profit, before.totals.profit, 'profit after closing');
  assert.deepEqual(after.aumSeries.slice(0, 2).map(p => p.v), [6000, 1100]);
  assert.equal(after.totals.aum, winner.balance);
  // An invoice older than the chart window is still overdue.
  await db.update(s.customers).set({ status: 'active' }).where(eq(s.customers.id, loser.id));
  await db.insert(s.weeklySettlements).values({ ...week(loser.id, Date.now() - 500 * DAY, 1), status: 'INVOICED', feeMicro: 7e6, cutoffFeeMicro: 7e6 });
  assert.equal((await m.moneyMetrics('live', Date.now())).totals.overdue, 7);
});

test('a repeated run cannot change the agent state or settings', async () => {
  const now = Date.now();
  const run = { runId: 'dup', agentId: 'dupe', model: 'm', status: 'ok', startedAt: now, agent: { name: 'First' } };
  await tel.recordAgentRun(run, now);
  assert.equal((await tel.recordAgentRun({ ...run, status: 'error', error: 'x', startedAt: now + 1000, agent: { name: 'Second' } }, now + 2000)).duplicate, true);
  // The same millisecond as the original must not slip through either.
  assert.equal((await tel.recordAgentRun({ ...run, agent: { name: 'Third' } }, now)).duplicate, true);
  const a = (await m.agentMetrics(now)).agents.find(x => x.id === 'dupe')!;
  assert.deepEqual([a.name, a.state, a.lastRunAt], ['First', 'healthy', now]);
});

test('blank or over-long identifiers are refused, never truncated', () => {
  const ok = { runId: 'x', agentId: 'a', model: 'm', status: 'ok' };
  for (const bad of [{ ...ok, runId: '   ' }, { ...ok, model: ' ' }, { ...ok, runId: 'r'.repeat(129) }, { ...ok, agentId: 'a'.repeat(65) }, { ...ok, model: 'm'.repeat(81) }]) {
    assert.throws(() => tel.parseRun(bad, Date.now()), JSON.stringify(bad).slice(0, 60));
  }
});

test('one-hour cache writes cost twice the input rate', () => {
  const p = (x: object) => tel.parseRun({ runId: 'x', agentId: 'a', model: 'claude-sonnet-5-5', status: 'ok', ...x }, Date.now()).run;
  assert.equal(p({ cacheWriteTokens: 1_000_000 }).costMicro, 2_500_000);
  const h = p({ cacheWriteTokens: 1_000_000, cacheWrite1hTokens: 1_000_000 });
  assert.deepEqual([h.costMicro, h.cacheWriteTokens], [6_500_000, 2_000_000]);
});

test('an engine tick that throws is recorded as a failure', async () => {
  const { db } = dbm;
  const { sql } = await import('drizzle-orm');
  await db.run(sql`alter table engine_rounds rename to engine_rounds_x`);
  const { GET } = await import('../src/app/api/engine/state/route');
  assert.equal((await GET()).status, 500);
  await db.run(sql`alter table engine_rounds_x rename to engine_rounds`);
  assert.equal((await m.opsMetrics(Date.now())).jobs.find(j => j.id === 'engine-tick')!.state, 'failing');
});

test('a failed migration is retried on the next call instead of being skipped for good', async () => {
  const { db } = dbm;
  const { sql } = await import('drizzle-orm');
  // A second, not yet initialised copy of the module, as on a new server.
  const { createRequire } = await import('node:module');
  const req = createRequire(join(process.cwd(), 'tests', 'x.js'));
  delete req.cache[req.resolve('../src/db/init.ts')];
  const { initDb } = req('../src/db/init.ts') as typeof import('../src/db/init');
  await db.run(sql`drop table agents`);
  await db.run(sql`delete from __drizzle_migrations where created_at = (select max(created_at) from __drizzle_migrations)`);
  const cwd = process.cwd();
  process.chdir(tmpdir()); // migrations folder not found
  try { await initDb(); } finally { process.chdir(cwd); } // still serves: the engine must not stop
  await assert.rejects(async () => { await db.run(sql`select 1 from agents`); });
  await initDb();
  await db.run(sql`select 1 from agents`);
});

test('a database already on 0028 still gets the portal tables', async () => {
  // Drizzle skips any migration dated at or before the last one applied, with
  // no error, so a migration merged late must carry a later date.
  const { cpSync, readFileSync, writeFileSync } = await import('node:fs');
  const { createClient } = await import('@libsql/client');
  const { drizzle } = await import('drizzle-orm/libsql');
  const { migrate } = await import('drizzle-orm/libsql/migrator');
  const dir = mkdtempSync(join(tmpdir(), 'ae-upgrade-'));
  cpSync('drizzle', join(dir, 'm'), { recursive: true });
  const jp = join(dir, 'm/meta/_journal.json');
  const j = JSON.parse(readFileSync(jp, 'utf8')) as { entries: { idx: number; when: number }[] };
  j.entries.reduce((prev, e) => { assert.ok(e.when > prev, `migration ${e.idx} is dated before the one it follows`); return e.when; }, 0);
  writeFileSync(jp, JSON.stringify({ ...j, entries: j.entries.filter(e => e.idx <= 28) }));
  const client = createClient({ url: `file:${join(dir, 'x.db')}` });
  const old = drizzle(client);
  await migrate(old, { migrationsFolder: join(dir, 'm') });
  await assert.rejects(() => client.execute('select 1 from agents'));
  await migrate(old, { migrationsFolder: 'drizzle' });
  for (const t of ['agents', 'agent_runs', 'agent_daily', 'job_health', 'trade_daily', 'trade_daily_state']) await client.execute(`select 1 from ${t}`);
});

test('weekly charts follow the settlement calendar across the move to UTC', async () => {
  const { db } = dbm;
  const e = await import('../src/lib/withdraw/engine');
  const { LAST_IST_CUTOFF: L, FIRST_UTC_CUTOFF: F } = e;
  const c = await cust.createCustomer({ name: 'Calendar', email: 'cal@x.io', walletAddress: '0x' + 'c'.repeat(40), profitSharePct: 10 }, 'o');
  const now = F + 9 * DAY;
  // The ledger is append-only, so measure what these rows add.
  const before = new Map((await m.moneyMetrics('live', now)).weeks.map(x => [x.t, x.payouts]));
  // One dollar amount per instant, so each lands in an identifiable week.
  const at: [number, number][] = [[L - 7 * DAY, 1], [L - 1, 2], [L, 4], [L + 1, 8], [F - 1, 16], [F, 32], [F + 1, 64], [F + 7 * DAY, 128], [F + 7 * DAY + 1, 256]];
  await db.insert(s.withdrawLedger).values(at.map(([occurredAt, usd], i) => ({
    id: `cal${i}`, customerId: c.id, kind: 'withdrawal', amountMicro: usd * 1e6, ref: `cal${i}`, occurredAt, createdAt: occurredAt, createdBy: 'test',
    capitalBeforeMicro: 0, capitalAfterMicro: 0, outstandingBeforeMicro: 0, outstandingAfterMicro: 0 })));
  const w = (await m.moneyMetrics('live', now)).weeks;
  assert.deepEqual(w.map(x => [x.t, x.payouts - (before.get(x.t) ?? 0)]), [[L - 7 * DAY, 1], [L, 6], [F, 56], [F + 7 * DAY, 192], [F + 14 * DAY, 256]]);
  assert.ok(w.every(x => e.isCutoff(x.t)));
});

test('the one-off longer week does not raise a false settlement alert', async () => {
  const { db } = dbm;
  const { LAST_IST_CUTOFF: L, FIRST_UTC_CUTOFF: F } = await import('../src/lib/withdraw/engine');
  await db.insert(s.jobHealth).values({ job: 'weekly-settlement', lastRunAt: L + 1_800_000, lastOkAt: L + 1_800_000 });
  const state = async (now: number) => (await m.opsMetrics(now)).jobs.find(j => j.id === 'weekly-settlement')!.state;
  assert.equal(await state(F - 60_000), 'healthy');
  assert.equal(await state(F + 3_600_000), 'healthy');
  assert.equal(await state(F + 3 * 3_600_000), 'late');
});
