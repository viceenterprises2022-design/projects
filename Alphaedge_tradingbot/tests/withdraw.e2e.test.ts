// End-to-end check of the weekly withdraw money path against the real
// migrations (0000-0024) on a throwaway libSQL file. Hyperliquid /info and
// TronGrid are mocked; everything else (SQL, triggers, batches) is real.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'ae-wd-'));
process.env.DATABASE_URL = `file:${join(dir, 'test.db')}`;
process.env.ALPHAEDGE_TREASURY_TRC20 = 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE';
process.env.WITHDRAW_GRACE_DAYS = '3';
const WALLET = '0x' + 'b'.repeat(40);
const TX = 'c'.repeat(64);
const TX_WRONG_TOKEN = 'd'.repeat(64);

const venue = { balance: 1000, ledger: [] as any[] };
const tron: any[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: any, init?: any) => {
  const u = String(url);
  const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200 });
  if (u.includes('trongrid')) return json({ data: tron, meta: {} });
  if (!u.includes('hyperliquid')) return realFetch(url, init);
  const body = JSON.parse(init.body);
  switch (body.type) {
    case 'clearinghouseState': return json({ marginSummary: { accountValue: String(venue.balance) } });
    case 'spotClearinghouseState': return json({ balances: [] });
    case 'userNonFundingLedgerUpdates': return json(venue.ledger.filter(e => e.time >= body.startTime));
    case 'userFillsByTime': return json([]);
    default: return json({});
  }
}) as typeof fetch;

let cust: typeof import('../src/lib/customers');
let svc: typeof import('../src/lib/withdraw/service');
let dbm: typeof import('../src/db');
let schema: typeof import('../src/db/schema');

before(async () => {
  const { initDb } = await import('../src/db/init');
  await initDb();
  cust = await import('../src/lib/customers');
  svc = await import('../src/lib/withdraw/service');
  dbm = await import('../src/db');
  schema = await import('../src/db/schema');
});

const deps = () => ({ sync: cust.syncCustomer, withLock: cust.withLock });

test('demo account is seeded once, reconciles, and is excluded from every job', async () => {
  const book = await svc.withdrawBook();
  const demo = book.customers.filter(c => c.isDemo);
  assert.equal(demo.length, 1);
  const d = (await svc.withdrawDetail(demo[0].id))!;
  assert.equal(d.customer.name, 'AlphaEdge Corporate (Demo)');
  assert.equal(d.settlements.length, 8);
  assert.ok(d.settlements.some(s => s.status === 'NO_PROFIT'));
  const open = d.settlements.filter(s => s.status === 'INVOICED');
  assert.equal(open.length, 1);
  // Amount due on the account equals the open invoice exactly.
  assert.equal(d.position.amountDue, open[0].due);
  const { seedWithdrawDemo } = await import('../src/lib/withdraw/demo');
  assert.equal(await seedWithdrawDemo(), false, 'seed must be idempotent');
  const runs = await svc.runWeekly(Date.now(), deps());
  assert.ok(!runs.some(r => r.customerId === demo[0].id));
});

test('onboard at a custom 20%, weekly invoice, TRC20 payment, enforcement', async () => {
  const c = await cust.createCustomer({ name: 'Ravi', email: 'ravi@x.io', walletAddress: WALLET, profitSharePct: 20, minFee: '5' }, 'owner@ae');
  assert.equal(c.profitSharePct, 20);
  let d = (await svc.withdrawDetail(c.id))!;
  assert.equal(d.position.capital, 1000);
  assert.equal(d.ledger[0].kind, 'opening');

  // Week closes at 1,500: 20% of 500 = 100 invoiced.
  venue.balance = 1500;
  const r = await svc.settleCustomerWeek(c.id, Date.now(), deps());
  assert.equal(r.status, 'INVOICED');
  d = (await svc.withdrawDetail(c.id))!;
  assert.equal(d.settlements[0].fee, 100);
  assert.equal(d.position.amountDue, 100);
  assert.equal(d.position.profit, 0);

  // Re-running the same week never bills twice.
  assert.equal((await svc.settleCustomerWeek(c.id, Date.now(), deps())).status, 'INVOICED');
  assert.equal((await svc.withdrawDetail(c.id))!.position.amountDue, 100);

  // Wrong token is rejected permanently; the right transfer is credited by the chain amount.
  tron.push({ transaction_id: TX_WRONG_TOKEN, type: 'Transfer', token_info: { address: 'TXLAQ63Xg1NAzckPwKHvzw7CSEmLMEqcdj', decimals: 6 },
    to: process.env.ALPHAEDGE_TREASURY_TRC20, from: 'TFromxxxxxxxxxxxxxxxxxxxxxxxxxxxxx', value: '100000000', block_timestamp: Date.now() });
  const bad = await svc.submitTrc20Payment(c.id, TX_WRONG_TOKEN, 'ravi@x.io', cust.withLock);
  assert.equal(bad.status, 'rejected');

  const pending = await svc.submitTrc20Payment(c.id, TX, 'ravi@x.io', cust.withLock);
  assert.equal(pending.status, 'pending', 'not on chain yet -> pending');
  tron.push({ transaction_id: TX, type: 'Transfer', token_info: { address: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', decimals: 6 },
    to: process.env.ALPHAEDGE_TREASURY_TRC20, from: 'TFromxxxxxxxxxxxxxxxxxxxxxxxxxxxxx', value: '60000000', block_timestamp: Date.now() });
  const ok = await svc.submitTrc20Payment(c.id, TX, 'ravi@x.io', cust.withLock);
  assert.equal(ok.status, 'verified');
  assert.equal(ok.amount, 60);
  d = (await svc.withdrawDetail(c.id))!;
  assert.equal(d.position.amountDue, 40);
  assert.equal(d.settlements[0].status, 'PARTIAL');
  assert.equal(d.position.profit, 0, 'off-venue payment must not create phantom profit');

  // Same tx again: idempotent.
  await svc.submitTrc20Payment(c.id, TX, 'ravi@x.io', cust.withLock);
  assert.equal((await svc.withdrawDetail(c.id))!.position.amountDue, 40);

  // Past the due date: trading pauses; paying the rest resumes it.
  const later = Date.now() + 11 * 86_400_000;
  const ch = await svc.runEnforcement(later);
  assert.ok(ch.some(x => x.customerId === c.id && x.paused));
  assert.equal((await cust.getCustomer(c.id))!.status, 'paused');
  await svc.recordManualPayment(c.id, '40', 'bank-ref-1', 'received', 'owner@ae', cust.withLock);
  const ch2 = await svc.runEnforcement(later);
  assert.ok(ch2.some(x => x.customerId === c.id && !x.paused));
  d = (await svc.withdrawDetail(c.id))!;
  assert.equal(d.settlements[0].status, 'PAID');
  assert.equal(d.lifetime.feesPaid, 100);
});

test('mid-week withdrawal settles profit first and is invoiced exactly once', async () => {
  const c = (await svc.withdrawBook()).customers.find(x => x.email === 'ravi@x.io')!;
  // Equity grows to 1,600 (100 above the 1,500 mark), then the client withdraws 200.
  const t = Date.now() + 1000;
  venue.ledger.push({ time: t, hash: '0xw1', delta: { type: 'withdraw', usdc: '200', fee: '1', nonce: 1 } });
  venue.balance = 1400;
  await cust.syncCustomer(c.id);
  let d = (await svc.withdrawDetail(c.id))!;
  assert.equal(d.position.amountDue, 20, '20% of the 100 above the mark');
  const w = d.ledger.find(l => l.kind === 'withdrawal')!;
  assert.equal(w.fee, 20);

  const nextWeek = Date.now() + 8 * 86_400_000; // the week after 24 Dec 2026 is 7d 5.5h long
  const realNow = Date.now;
  Date.now = () => nextWeek; // the weekly run's wallet read happens after that cutoff
  let r;
  try { r = await svc.settleCustomerWeek(c.id, nextWeek, deps()); } finally { Date.now = realNow; }
  assert.equal(r.status, 'INVOICED');
  d = (await svc.withdrawDetail(c.id))!;
  assert.equal(d.settlements[0].fee, 20);
  const total = d.settlements.reduce((a, s) => a + s.fee, 0);
  assert.equal(total, 120, 'every fee invoiced exactly once');
});

test('ledger is append-only at the database', async () => {
  const { sql } = await import('drizzle-orm');
  await assert.rejects(dbm.db.run(sql`DELETE FROM withdraw_ledger`),
    (e: any) => /append-only/.test(String(e?.cause?.message ?? e?.message)));
});

test('each login sees exactly its own client record', async () => {
  const { users, customers } = schema;
  const { eq } = await import('drizzle-orm');
  const W2 = '0x' + 'e'.repeat(40);
  venue.balance = 500;
  const asha = await cust.createCustomer({ name: 'Asha', email: 'asha@x.io', walletAddress: W2, profitSharePct: 15 }, 'owner@ae');
  const ravi = (await svc.withdrawBook()).customers.find(x => x.email === 'ravi@x.io')!;

  // Logins exist for Asha and an unrelated user; Ravi signs in later.
  await dbm.db.insert(users).values([{ id: 'u-asha', email: 'asha@x.io', role: 'pending' }, { id: 'u-nobody', email: 'nobody@x.io', role: 'viewer' }]);
  assert.equal(await svc.customerForLogin('ASHA@x.io'), asha.id, 'email match, case-insensitive');
  const linked = (await dbm.db.select().from(customers).where(eq(customers.id, asha.id)))[0];
  assert.equal(linked.userId, 'u-asha', 'first match pins the login');

  assert.equal(await svc.customerForLogin('nobody@x.io'), null, 'no record -> no statement');
  assert.equal(await svc.customerForLogin('corporate-demo@alphaedgeai.io'), null, 'demo is never matched to a real login');

  // Pinned link survives an email change on the client record, and the old
  // email can no longer reach it from another login.
  await dbm.db.update(customers).set({ email: 'asha.new@x.io' }).where(eq(customers.id, asha.id));
  assert.equal(await svc.customerForLogin('asha@x.io'), asha.id);
  await dbm.db.insert(users).values({ id: 'u-imposter', email: 'asha.new@x.io', role: 'pending' });
  assert.equal(await svc.customerForLogin('asha.new@x.io'), null, 'a record already pinned to another login is not handed out by email');

  assert.notEqual(await svc.customerForLogin('ravi@x.io'), asha.id);
  assert.equal(await svc.customerForLogin('ravi@x.io'), ravi.id);
});

test('demo built on an old settlement day is retired and rebuilt on Friday weeks', async () => {
  const { customers, weeklySettlements } = schema;
  const { eq, desc } = await import('drizzle-orm');
  const { seedWithdrawDemo, DEMO_EMAIL } = await import('../src/lib/withdraw/demo');
  const { isCutoff } = await import('../src/lib/withdraw/engine');
  const cur = (await dbm.db.select().from(customers).where(eq(customers.email, DEMO_EMAIL)))[0];
  // Simulate a demo built on Monday cutoffs by appending a Monday-aligned week.
  const monday = Date.parse('2026-12-20T18:30:00Z');
  await dbm.db.insert(weeklySettlements).values({
    id: 'old-monday-week', customerId: cur.id, periodStart: monday - 7 * 86_400_000, periodEnd: monday + 30 * 86_400_000,
    status: 'NO_PROFIT', pctBps: 1000, capitalBeforeMicro: 0, outstandingBeforeMicro: 0, dueAt: monday, createdAt: monday, updatedAt: monday,
  });
  assert.equal(await seedWithdrawDemo(), true, 'misaligned demo triggers a rebuild');
  const all = await dbm.db.select().from(customers).where(eq(customers.isDemo, 1));
  assert.equal(all.filter(c => c.status !== 'closed').length, 1);
  const fresh = all.find(c => c.status !== 'closed')!;
  assert.equal(fresh.email, DEMO_EMAIL);
  const weeks = await dbm.db.select().from(weeklySettlements).where(eq(weeklySettlements.customerId, fresh.id)).orderBy(desc(weeklySettlements.periodEnd));
  assert.equal(weeks.length, 8);
  assert.ok(weeks.every(w => isCutoff(w.periodEnd) && isCutoff(w.periodStart)), 'every demo week starts and ends on a Friday cutoff');
  assert.equal(await seedWithdrawDemo(), false, 'aligned demo is left alone');
  const book = await svc.withdrawBook();
  assert.equal(book.customers.filter(c => c.isDemo).length, 1, 'retired demo hidden from the desk');
});
