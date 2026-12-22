'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import ThemeToggle from '../ThemeToggle';
import StatCard from '../admin/StatCard';
import { shortAddr } from '@/lib/format';
import { SETTLEMENT_DAY } from '@/lib/withdraw/engine';

// /withdraw: weekly profit-share desk (owner) and statement (client).
// All money is USDT. Equity is read from the client's own Hyperliquid wallet
// (trade-only keys, never debited); the weekly fee is paid in USDT TRC20.

type Settlement = {
  id: string; periodStart: number; periodEnd: number; status: string; pct: number; balance: number | null; capital: number;
  profit: number; cutoffFee: number; withdrawalFee: number; carried: number; fee: number; paid: number; waived: number;
  due: number; dueAt: number; closedAt: number | null; note: string | null;
};
type LedgerRow = {
  id: string; kind: string; ref: string; amount: number; balance: number | null; profit: number | null; fee: number;
  pct: number | null; capitalAfter: number; dueAfter: number; estimated: boolean; note: string | null; at: number;
};
type Payment = { id: string; txHash: string; network: string; amount: number; from: string | null; status: string; reason: string | null; at: number };
type Detail = {
  customer: { id: string; name: string; email: string; walletAddress: string; status: string; pauseReason: string | null;
    profitSharePct: number; minFee: number; isDemo: boolean; since: number; notes?: string | null };
  position: { balance: number | null; capital: number; amountDue: number; profit: number | null; projectedFee: number | null;
    lastSyncedAt: number | null; lastError?: string | null };
  nextCutoff: number; overdue: boolean;
  lifetime: { profitCrystallised: number; feesInvoiced: number; feesPaid: number; feesWaived: number; clientKept: number;
    deposited: number; withdrawn: number; weeks: number; paidWeeks: number };
  settlements: Settlement[]; ledger: LedgerRow[]; payments: Payment[];
  rates: { pct: number; effectiveAt: number; setBy: string }[]; treasury: string | null;
};
type BookRow = Detail['customer'] & Detail['position'] & {
  overdue: boolean; openInvoices: number; feesPaid: number; lastWeek: { status: string; fee: number; periodStart: number } | null;
};
type Book = { customers: BookRow[]; treasury: string | null; nextCutoff: number; graceDays: number };

const usdt = (n: number | null | undefined, dp = 2) =>
  n === null || n === undefined ? '—' : `${n < 0 ? '−' : ''}${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp })}`;
const signed = (n: number | null) => (n === null ? '—' : `${n >= 0 ? '+' : '−'}${usdt(Math.abs(n))}`);
const ist = (ms: number | null) => ms === null ? '—'
  : new Date(ms).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false, day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
const day = (ms: number) => new Date(ms).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short' });
function countdown(target: number, now: number) {
  const t = Math.max(0, target - now);
  const d = Math.floor(t / 864e5), h = Math.floor((t % 864e5) / 36e5), m = Math.floor((t % 36e5) / 6e4);
  return `${d}d ${String(h).padStart(2, '0')}h ${String(m).padStart(2, '0')}m`;
}
const TAG: Record<string, string> = {
  PAID: 'win', WAIVED: 'dim', INVOICED: 'gold', PARTIAL: 'gold', NO_PROFIT: 'dim', BELOW_MIN: 'dim', SYNC_FAILED: 'loss',
  verified: 'win', manual: 'azure', demo: 'violet', pending: 'gold', rejected: 'loss',
};
const KIND: Record<string, string> = {
  opening: 'Opening capital', deposit: 'Deposit', withdrawal: 'Withdrawal (profit settled first)', weekly: 'Weekly settlement',
  payment_trc20: 'Fee paid · USDT TRC20', payment_venue: 'Fee paid · Hyperliquid', waiver: 'Fee waived',
};

async function call(url: string, body?: unknown) {
  const r = await fetch(url, body === undefined ? { cache: 'no-store' } : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}

function Header({ title, sub, right }: { title: string; sub: string; right?: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12, margin: '18px 0' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 14, minWidth: 0 }}>
        <span className="f-brand-mark" style={{ width: 40, height: 40, fontSize: 17, borderRadius: 13 }}>P</span>
        <div style={{ minWidth: 0 }}>
          <div className="f-serif-grad" style={{ fontSize: 22 }}>{title}</div>
          <div className="f-kicker" style={{ overflowWrap: 'anywhere' }}>{sub}</div>
        </div>
      </div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>{right}<ThemeToggle compact /></div>
    </div>
  );
}

const Msg = ({ text, tone }: { text: string; tone: 'err' | 'ok' | 'warn' }) => (
  <div className="f-panel" style={{ marginBottom: 14, borderColor: tone === 'warn' ? 'color-mix(in srgb, var(--gold) 50%, transparent)' : undefined }}>
    <div className="f-empty" style={{ textAlign: 'left', color: tone === 'err' ? 'var(--oxide)' : tone === 'ok' ? 'var(--sage)' : 'var(--gold)' }}>{text}</div>
  </div>
);

// ---------------------------------------------------------------------------
// Statement (client view, and the owner's per-client view)
// ---------------------------------------------------------------------------

function Statement({ d, owner, onChange }: { d: Detail; owner: boolean; onChange: (d: Detail) => void }) {
  const [tab, setTab] = useState<'weeks' | 'ledger' | 'payments' | 'rates'>('weeks');
  const [now, setNow] = useState(Date.now());
  const [tx, setTx] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ text: string; tone: 'err' | 'ok' | 'warn' } | null>(null);
  const [form, setForm] = useState({ pct: String(d.customer.profitSharePct), amount: '', ref: '', note: '', minFee: String(d.customer.minFee) });
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(t); }, []);

  const c = d.customer, p = d.position;
  const open = d.settlements.find(s => s.status === 'INVOICED' || s.status === 'PARTIAL');
  const paused = c.status === 'paused';

  const pay = async () => {
    setBusy('pay'); setMsg(null);
    try {
      const r = await call('/api/withdraw/pay', { txHash: tx, customerId: c.id });
      setMsg(r.status === 'verified'
        ? { tone: 'ok', text: `Payment of ${usdt(r.amount)} USDT verified on Tron. Thank you.` }
        : r.status === 'pending'
          ? { tone: 'warn', text: `Received. Waiting for Tron confirmation (${r.reason}). It is re-checked every hour.` }
          : { tone: 'err', text: `Rejected: ${r.reason}` });
      setTx('');
      const j = await call(`/api/withdraw${owner ? `?customer=${c.id}` : ''}`);
      onChange(j.detail);
    } catch (e: any) { setMsg({ tone: 'err', text: e.message }); } finally { setBusy(null); }
  };

  const act = async (action: string, extra: Record<string, unknown> = {}, confirmText?: string) => {
    if (confirmText && !window.confirm(confirmText)) return;
    setBusy(action); setMsg(null);
    try {
      const j = await call(`/api/withdraw/${c.id}`, { action, ...extra });
      onChange(j.detail); setMsg({ tone: 'ok', text: 'Done.' });
    } catch (e: any) { setMsg({ tone: 'err', text: e.message }); } finally { setBusy(null); }
  };

  const input = (k: keyof typeof form, label: string, ph: string, type = 'text') => (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0 }}>
      <span className="f-kicker">{label}</span>
      <input className="f-input" type={type} value={form[k]} placeholder={ph} onChange={e => setForm({ ...form, [k]: e.target.value })} />
    </label>
  );

  return (
    <>
      {c.isDemo && <Msg tone="warn" text="Demo account with sample data. It is skipped by wallet sync, the weekly settlement run and enforcement; payments shown are simulated." />}
      {paused && <Msg tone="err" text={`Trading paused${c.pauseReason ? `: ${c.pauseReason.replace(/^ENFORCEMENT:\s*/, '')}` : ''}. ${owner ? '' : 'It resumes automatically once the amount due is paid.'}`} />}
      {owner && p.lastError && <Msg tone="err" text={`Last wallet sync failed: ${p.lastError}`} />}
      {msg && <Msg tone={msg.tone} text={msg.text} />}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10, marginBottom: 14 }}>
        <StatCard label="Capital (high-water mark)" value={usdt(p.capital)} sub="profit is measured above this" />
        <StatCard label="Wallet equity" value={usdt(p.balance)} sub={p.lastSyncedAt ? `read ${ist(p.lastSyncedAt)} IST` : 'not read yet'} />
        <StatCard label="Profit this week" value={signed(p.profit)} tone={(p.profit ?? 0) > 0 ? 'pos' : (p.profit ?? 0) < 0 ? 'neg' : undefined} sub="unrealised, above capital" />
        <StatCard label={`AlphaEdge share (${c.profitSharePct}%)`} value={usdt(p.projectedFee)} tone="gold" sub="if the week closed now" />
        <StatCard label="Amount due" value={usdt(p.amountDue)} tone={p.amountDue > 0 ? (d.overdue ? 'neg' : 'gold') : 'pos'} sub={d.overdue ? 'overdue' : open ? `due by ${ist(open.dueAt)} IST` : 'nothing owed'} />
        <StatCard label="Next settlement" value={countdown(d.nextCutoff, now)} tone="violet" sub={`${SETTLEMENT_DAY.slice(0, 3)} ${ist(d.nextCutoff)} IST`} />
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 14, marginBottom: 14 }}>
        <div className="f-panel" style={{ padding: 16 }}>
          <div className="f-panel-head" style={{ padding: 0, marginBottom: 12 }}><h2 className="f-panel-title"><span className="f-serif-grad">This week</span></h2></div>
          {(() => {
            const gross = Math.max(0, p.profit ?? 0), fee = p.projectedFee ?? 0, keep = gross - fee;
            const w = gross > 0 ? (fee / gross) * 100 : 0;
            return (
              <>
                <div className="f-mono" style={{ fontSize: 30, fontWeight: 700, color: 'var(--sage)' }}>{usdt(keep)} <span className="f-faint" style={{ fontSize: 12, fontWeight: 400 }}>USDT stays with {owner ? 'client' : 'you'}</span></div>
                <div style={{ display: 'flex', height: 8, borderRadius: 4, overflow: 'hidden', margin: '12px 0', background: 'var(--hairline)' }}>
                  <div style={{ width: `${w}%`, background: 'var(--gold)' }} /><div style={{ flex: 1, background: 'var(--violet)' }} />
                </div>
                <Row k="Profit above capital" v={usdt(gross)} />
                <Row k={`AlphaEdge share · ${c.profitSharePct}%`} v={usdt(fee)} color="var(--gold)" />
                <Row k={owner ? 'Client keeps' : 'You keep'} v={usdt(keep)} color="var(--violet)" />
                <div className="f-mono f-faint" style={{ fontSize: 10, marginTop: 10 }}>
                  Billed every {SETTLEMENT_DAY} 00:00 IST. A losing week costs nothing, and recovering a loss is never charged.
                  Withdrawing mid-week settles profit first at the same rate.
                </div>
              </>
            );
          })()}
        </div>

        <div className="f-panel" style={{ padding: 16 }}>
          <div className="f-panel-head" style={{ padding: 0, marginBottom: 12 }}><h2 className="f-panel-title"><span className="f-serif-grad">Pay AlphaEdge · USDT TRC20</span></h2></div>
          {p.amountDue <= 0 ? <div className="f-empty" style={{ textAlign: 'left' }}>Nothing due. The next invoice is raised {SETTLEMENT_DAY} 00:00 IST if the week closes in profit.</div> : (
            <>
              <Row k="Amount due" v={`${usdt(p.amountDue)} USDT`} color={d.overdue ? 'var(--oxide)' : 'var(--gold)'} />
              <Row k="Network" v="Tron (TRC20) · USDT" />
              <div className="f-kicker" style={{ margin: '10px 0 4px' }}>Send to</div>
              <div className="f-mono" style={{ fontSize: 12, overflowWrap: 'anywhere', color: 'var(--ivory)' }}>
                {d.treasury ?? 'Treasury address not configured yet. Contact AlphaEdge before paying.'}
              </div>
              {d.treasury && <button className="f-btn" style={{ padding: '6px 12px', fontSize: 10, marginTop: 8 }} onClick={() => navigator.clipboard?.writeText(d.treasury!).catch(() => {})}>COPY ADDRESS</button>}
              <div style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
                <input className="f-input" style={{ flex: '1 1 260px' }} placeholder="Transaction hash (64 hex characters)" value={tx}
                  onChange={e => setTx(e.target.value.trim())} spellCheck={false} disabled={c.isDemo || !d.treasury} />
                <button className="f-btn" style={{ padding: '8px 14px', fontSize: 10 }} onClick={pay}
                  disabled={busy === 'pay' || tx.length !== 64 || c.isDemo || !d.treasury}>{busy === 'pay' ? 'VERIFYING…' : 'SUBMIT PAYMENT'}</button>
              </div>
              <div className="f-mono f-faint" style={{ fontSize: 10, marginTop: 8 }}>
                The amount credited is read from the Tron blockchain. Send only USDT on TRC20; other tokens or networks cannot be credited.
              </div>
            </>
          )}
        </div>
      </div>

      {owner && (
        <div className="f-panel" style={{ padding: 16, marginBottom: 14 }}>
          <div className="f-panel-head" style={{ padding: 0, marginBottom: 12 }}><h2 className="f-panel-title"><span className="f-serif-grad">Owner controls</span></h2></div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12, alignItems: 'end' }}>
            {input('pct', 'Agreed profit share %', 'e.g. 10', 'number')}
            <button className="f-btn" style={{ padding: '9px 12px', fontSize: 10 }} disabled={!!busy || form.pct === String(c.profitSharePct)}
              onClick={() => act('set_pct', { pct: form.pct }, `Change ${c.name}'s profit share from ${c.profitSharePct}% to ${form.pct}%? It applies from now on; past weeks keep their rate.`)}>SAVE SHARE</button>
            {input('minFee', 'Minimum weekly fee (USDT)', '0', 'number')}
            <button className="f-btn" style={{ padding: '9px 12px', fontSize: 10 }} disabled={!!busy} onClick={() => act('set_min_fee', { minFee: form.minFee })}>SAVE MINIMUM</button>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12, alignItems: 'end', marginTop: 14 }}>
            {input('amount', 'Amount (USDT)', '0.00', 'number')}
            {input('ref', 'TRC20 tx hash or reference', 'for a payment')}
            {input('note', 'Note', 'reason (audited)')}
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <button className="f-btn" style={{ padding: '9px 12px', fontSize: 10 }} disabled={!!busy || !form.amount}
                onClick={() => act('manual_payment', { amount: form.amount, ref: form.ref, note: form.note }, `Record ${form.amount} USDT received from ${c.name}?`)}>RECORD PAYMENT</button>
              <button className="f-btn" style={{ padding: '9px 12px', fontSize: 10 }} disabled={!!busy || !form.amount}
                onClick={() => act('waive', { amount: form.amount, note: form.note }, `Waive ${form.amount} USDT for ${c.name}? This cannot be undone.`)}>WAIVE</button>
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 14 }}>
            <button className="f-btn" style={{ padding: '7px 12px', fontSize: 10 }} disabled={!!busy || c.isDemo} onClick={() => act('sync')}>{busy === 'sync' ? 'SYNCING…' : 'SYNC WALLET'}</button>
            <button className="f-btn" style={{ padding: '7px 12px', fontSize: 10 }} disabled={!!busy || c.isDemo}
              onClick={() => act('settle_now', {}, 'Run the settlement for the last completed week now? It is idempotent: a week already settled is not billed again.')}>SETTLE LAST WEEK</button>
            {paused
              ? <button className="f-btn" style={{ padding: '7px 12px', fontSize: 10 }} disabled={!!busy} onClick={() => act('resume')}>RESUME TRADING</button>
              : <button className="f-btn" style={{ padding: '7px 12px', fontSize: 10 }} disabled={!!busy} onClick={() => act('pause', { note: form.note }, `Pause ${c.name}? No new entries until resumed.`)}>PAUSE TRADING</button>}
            <a className="f-btn" style={{ padding: '7px 12px', fontSize: 10, textDecoration: 'none' }} href={`/api/withdraw/export?customer=${c.id}`}>EXPORT CSV</a>
          </div>
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10, marginBottom: 14 }}>
        <StatCard label="Profit settled" value={usdt(d.lifetime.profitCrystallised)} tone="pos" sub={`${d.lifetime.weeks} weeks on record`} />
        <StatCard label="AlphaEdge share paid" value={usdt(d.lifetime.feesPaid)} tone="gold" sub={d.lifetime.feesWaived ? `${usdt(d.lifetime.feesWaived)} waived` : `${d.lifetime.paidWeeks} weeks paid`} />
        <StatCard label={owner ? 'Client kept' : 'You kept'} value={usdt(d.lifetime.clientKept)} tone="violet" sub="settled profit after share" />
        <StatCard label="Deposited / withdrawn" value={`${usdt(d.lifetime.deposited)} / ${usdt(d.lifetime.withdrawn)}`} sub="capital flows" />
      </div>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 10 }}>
        <div className="f-tabs">
          {(['weeks', 'ledger', 'payments', ...(owner ? ['rates'] as const : [])] as const).map(t => (
            <button key={t} className={`f-tab ${tab === t ? 'active' : ''}`} onClick={() => setTab(t)}>
              {t === 'weeks' ? 'Weekly history' : t === 'ledger' ? 'Transactions' : t === 'payments' ? 'Payments' : 'Rate history'}
            </button>
          ))}
        </div>
        {!owner && <a className="f-btn" style={{ padding: '7px 12px', fontSize: 10, textDecoration: 'none' }} href="/api/withdraw/export">EXPORT CSV</a>}
      </div>

      <div className="f-panel" style={{ overflowX: 'auto', marginBottom: 24 }}>
        {tab === 'weeks' && (
          <table className="f-table">
            <thead><tr><th>Week (IST)</th><th>Status</th><th className="num">Share</th><th className="num">Capital</th><th className="num">Equity</th>
              <th className="num">Profit</th><th className="num">Weekly fee</th><th className="num">Withdrawal fee</th><th className="num">Invoiced</th>
              <th className="num">Paid</th><th className="num">Due</th><th>Due by</th></tr></thead>
            <tbody>
              {d.settlements.length === 0 && <tr><td colSpan={12} className="f-faint">No settlements yet. The first is raised the {SETTLEMENT_DAY} after onboarding.</td></tr>}
              {d.settlements.map(s => (
                <tr key={s.id} title={s.note ?? ''}>
                  <td>{day(s.periodStart)} → {day(s.periodEnd)}</td>
                  <td><span className={`f-tag ${TAG[s.status] ?? 'dim'}`}>{s.status.replace(/_/g, ' ')}</span></td>
                  <td className="num">{s.pct}%</td><td className="num">{usdt(s.capital)}</td><td className="num">{usdt(s.balance)}</td>
                  <td className="num" style={{ color: s.profit > 0 ? 'var(--sage)' : s.profit < 0 ? 'var(--oxide)' : undefined }}>{signed(s.profit)}</td>
                  <td className="num">{s.cutoffFee ? usdt(s.cutoffFee) : '—'}</td><td className="num">{s.withdrawalFee ? usdt(s.withdrawalFee) : '—'}</td>
                  <td className="num" style={{ color: 'var(--gold)' }}>{s.fee ? usdt(s.fee) : '—'}</td>
                  <td className="num" style={{ color: 'var(--sage)' }}>{s.paid ? usdt(s.paid) : '—'}</td>
                  <td className="num" style={{ color: s.due > 0 ? 'var(--oxide)' : undefined }}>{s.due ? usdt(s.due) : '—'}</td>
                  <td>{s.fee ? ist(s.dueAt) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {tab === 'ledger' && (
          <table className="f-table">
            <thead><tr><th>Time (IST)</th><th>Event</th><th className="num">Amount</th><th className="num">Equity</th><th className="num">Profit</th>
              <th className="num">Fee</th><th className="num">Capital after</th><th className="num">Due after</th><th>Reference</th></tr></thead>
            <tbody>
              {d.ledger.length === 0 && <tr><td colSpan={9} className="f-faint">No transactions yet.</td></tr>}
              {d.ledger.map(l => (
                <tr key={l.id} title={l.note ?? ''}>
                  <td>{ist(l.at)}</td><td>{KIND[l.kind] ?? l.kind}{l.estimated ? ' *' : ''}</td>
                  <td className="num">{l.amount ? usdt(l.amount) : '—'}</td><td className="num">{usdt(l.balance)}</td>
                  <td className="num">{l.profit === null ? '—' : signed(l.profit)}</td>
                  <td className="num" style={{ color: l.fee ? 'var(--gold)' : undefined }}>{l.fee ? usdt(l.fee) : '—'}</td>
                  <td className="num">{usdt(l.capitalAfter)}</td><td className="num">{usdt(l.dueAfter)}</td>
                  <td className="f-faint">{l.ref.startsWith('week:') ? `${SETTLEMENT_DAY} run` : shortAddr(l.ref)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {tab === 'payments' && (
          <table className="f-table">
            <thead><tr><th>Time (IST)</th><th>Status</th><th>Network</th><th className="num">Amount</th><th>From</th><th>Tx hash</th><th>Detail</th></tr></thead>
            <tbody>
              {d.payments.length === 0 && <tr><td colSpan={7} className="f-faint">No payments yet.</td></tr>}
              {d.payments.map(x => (
                <tr key={x.id}>
                  <td>{ist(x.at)}</td><td><span className={`f-tag ${TAG[x.status] ?? 'dim'}`}>{x.status}</span></td><td>{x.network}</td>
                  <td className="num">{x.amount ? usdt(x.amount) : '—'}</td><td>{x.from ? shortAddr(x.from) : '—'}</td>
                  <td>{/^[0-9a-f]{64}$/.test(x.txHash)
                    ? <a href={`https://tronscan.org/#/transaction/${x.txHash}`} target="_blank" rel="noreferrer">{shortAddr(x.txHash)}</a>
                    : shortAddr(x.txHash)}</td>
                  <td className="f-faint">{x.reason ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {tab === 'rates' && (
          <table className="f-table">
            <thead><tr><th>Effective from (IST)</th><th className="num">Profit share</th><th>Set by</th></tr></thead>
            <tbody>{d.rates.map((r, i) => <tr key={i}><td>{ist(r.effectiveAt)}</td><td className="num">{r.pct}%</td><td>{r.setBy}</td></tr>)}</tbody>
          </table>
        )}
      </div>
      {tab === 'ledger' && <div className="f-mono f-faint" style={{ fontSize: 10, marginTop: -16, marginBottom: 24 }}>* Equity at a withdrawal is reconstructed from the next wallet read (within 5 minutes).</div>}
    </>
  );
}

const Row = ({ k, v, color }: { k: string; v: string; color?: string }) => (
  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: '6px 0', borderBottom: '1px dashed var(--hairline)' }}>
    <span className="f-faint f-mono" style={{ fontSize: 11 }}>{k}</span><span className="f-mono" style={{ fontSize: 12, color: color ?? 'var(--ivory)' }}>{v}</span>
  </div>
);

// ---------------------------------------------------------------------------
// Owner desk: book + onboarding
// ---------------------------------------------------------------------------

const emptyForm = { name: '', email: '', walletAddress: '', profitSharePct: '10', initialCapital: '', minFee: '10', notes: '' };

function Desk({ book, open, reload }: { book: Book; open: (id: string) => void; reload: () => Promise<void> }) {
  const [form, setForm] = useState(emptyForm);
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ text: string; tone: 'err' | 'ok' | 'warn' } | null>(null);
  const rows = book.customers;
  const live = rows.filter(r => !r.isDemo);
  const tot = live.reduce((a, r) => ({ eq: a.eq + (r.balance ?? 0), due: a.due + r.amountDue, proj: a.proj + (r.projectedFee ?? 0), paid: a.paid + r.feesPaid }),
    { eq: 0, due: 0, proj: 0, paid: 0 });

  const onboard = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy('onboard'); setMsg(null);
    try {
      const j = await call('/api/withdraw', form);
      setForm(emptyForm); setShow(false); await reload(); open(j.customerId);
    } catch (err: any) { setMsg({ tone: 'err', text: err.message }); } finally { setBusy(null); }
  };
  const runWeek = async () => {
    if (!window.confirm(`Run the ${SETTLEMENT_DAY} settlement for every client now? Weeks already settled are not billed again.`)) return;
    setBusy('run'); setMsg(null);
    try {
      const j = await call('/api/cron/weekly-settlement');
      const failed = j.results.filter((r: any) => r.status === 'SYNC_FAILED' || r.status === 'ERROR').length;
      setMsg({ tone: failed ? 'warn' : 'ok', text: `Settlement run: ${j.results.length} clients, ${failed} need attention, ${j.enforcement.length} pause changes.` });
      await reload();
    } catch (err: any) { setMsg({ tone: 'err', text: err.message }); } finally { setBusy(null); }
  };
  const field = (k: keyof typeof emptyForm, label: string, ph: string, extra: Record<string, any> = {}) => (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0 }}>
      <span className="f-kicker">{label}</span>
      <input className="f-input" value={form[k]} placeholder={ph} onChange={e => setForm({ ...form, [k]: e.target.value })} {...extra} />
    </label>
  );
  const sharePreview = useMemo(() => {
    const pct = Number(form.profitSharePct);
    return Number.isFinite(pct) ? `On 1,000 USDT of weekly profit: AlphaEdge ${usdt(pct * 10)}, client keeps ${usdt(1000 - pct * 10)}.` : '';
  }, [form.profitSharePct]);

  return (
    <>
      {!book.treasury && <Msg tone="warn" text="ALPHAEDGE_TREASURY_TRC20 is not set in Vercel. Invoices are still raised, but clients cannot submit USDT TRC20 payments until the treasury address is configured." />}
      {msg && <Msg tone={msg.tone} text={msg.text} />}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10, marginBottom: 14 }}>
        <StatCard label="Clients" value={String(live.length)} sub={`${live.filter(r => r.status === 'active').length} active · ${rows.length - live.length} demo`} />
        <StatCard label="Equity monitored" value={usdt(tot.eq)} sub="live client wallets" />
        <StatCard label="Due to AlphaEdge" value={usdt(tot.due)} tone={tot.due > 0 ? 'gold' : undefined} sub={`${live.filter(r => r.overdue).length} overdue`} />
        <StatCard label="Accruing this week" value={usdt(tot.proj)} tone="pos" sub="if the week closed now" />
        <StatCard label="Collected to date" value={usdt(tot.paid)} tone="violet" sub="USDT received" />
      </div>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 14 }}>
        <button className="f-btn" style={{ padding: '7px 14px', fontSize: 10 }} onClick={() => setShow(v => !v)}>{show ? 'CANCEL' : '+ ONBOARD CLIENT'}</button>
        <button className="f-btn" style={{ padding: '7px 14px', fontSize: 10 }} onClick={runWeek} disabled={!!busy}>{busy === 'run' ? 'RUNNING…' : `RUN ${SETTLEMENT_DAY.toUpperCase()} SETTLEMENT`}</button>
        <span className="f-kicker" style={{ alignSelf: 'center' }}>Grace period {book.graceDays} days · trading pauses when a fee is overdue</span>
      </div>

      {show && (
        <form className="f-panel" style={{ marginBottom: 14, padding: 16 }} onSubmit={onboard}>
          <div className="f-panel-head" style={{ padding: 0, marginBottom: 12 }}><h2 className="f-panel-title"><span className="f-serif-grad">Onboard client</span></h2></div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
            {field('name', 'Name', 'Full name', { required: true })}
            {field('email', 'Login email', 'client@email.com', { required: true, type: 'email' })}
            {field('walletAddress', 'Hyperliquid wallet (trade-only)', '0x…', { required: true, spellCheck: false })}
            {field('profitSharePct', 'Agreed profit share %', 'e.g. 10, 15, 20', { required: true, type: 'number', min: 0, max: 100, step: '0.01' })}
            {field('initialCapital', 'Starting capital (USDT)', 'Blank = current wallet equity', { type: 'number', min: 0, step: '0.01' })}
            {field('minFee', 'Minimum weekly fee (USDT)', '10', { type: 'number', min: 0, step: '0.01' })}
            {field('notes', 'Agreement reference / notes', 'e-sign envelope id, terms')}
          </div>
          <div className="f-mono f-faint" style={{ fontSize: 10, margin: '12px 0' }}>
            The share is per client and fixed at onboarding; changing it later applies forward only. {sharePreview}
          </div>
          <button className="f-btn" type="submit" disabled={busy === 'onboard'} style={{ padding: '8px 16px', fontSize: 10 }}>{busy === 'onboard' ? 'ONBOARDING…' : 'ONBOARD'}</button>
        </form>
      )}

      <div className="f-panel" style={{ overflowX: 'auto', marginBottom: 24 }}>
        <table className="f-table">
          <thead><tr><th>Client</th><th>Status</th><th className="num">Share</th><th className="num">Capital</th><th className="num">Equity</th>
            <th className="num">Profit</th><th className="num">Accruing</th><th className="num">Due</th><th>Last week</th><th>Wallet</th></tr></thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={10} className="f-faint">No clients yet.</td></tr>}
            {rows.map(r => (
              <tr key={r.id} style={{ cursor: 'pointer' }} onClick={() => open(r.id)}>
                <td style={{ color: 'var(--ivory)' }}>{r.name} {r.isDemo && <span className="f-tag violet">DEMO</span>}</td>
                <td><span className={`f-tag ${r.status === 'active' ? 'win' : r.status === 'paused' ? 'loss' : 'dim'}`}>{r.status}</span>{r.overdue && <span className="f-tag loss" style={{ marginLeft: 4 }}>overdue</span>}</td>
                <td className="num">{r.profitSharePct}%</td><td className="num">{usdt(r.capital)}</td><td className="num">{usdt(r.balance)}</td>
                <td className="num" style={{ color: (r.profit ?? 0) > 0 ? 'var(--sage)' : (r.profit ?? 0) < 0 ? 'var(--oxide)' : undefined }}>{signed(r.profit)}</td>
                <td className="num" style={{ color: 'var(--gold)' }}>{usdt(r.projectedFee)}</td>
                <td className="num" style={{ color: r.amountDue > 0 ? (r.overdue ? 'var(--oxide)' : 'var(--gold)') : undefined }}>{r.amountDue ? usdt(r.amountDue) : '—'}</td>
                <td>{r.lastWeek ? <span className={`f-tag ${TAG[r.lastWeek.status] ?? 'dim'}`}>{r.lastWeek.status.replace(/_/g, ' ')}</span> : '—'}</td>
                <td className="f-faint">{shortAddr(r.walletAddress)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------

export default function WithdrawClient() {
  const [role, setRole] = useState<'owner' | 'client' | 'none' | null>(null);
  const [email, setEmail] = useState<string>('');
  const [book, setBook] = useState<Book | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadBook = useCallback(async () => {
    const j = await call('/api/withdraw');
    setRole(j.role);
    if (j.role === 'none') setEmail(j.email ?? '');
    if (j.role === 'owner') setBook(j.book); else setDetail(j.detail);
  }, []);
  const openClient = useCallback(async (id: string) => {
    try { const j = await call(`/api/withdraw?customer=${encodeURIComponent(id)}`); setDetail(j.detail); window.scrollTo({ top: 0 }); }
    catch (e: any) { setError(e.message); }
  }, []);
  useEffect(() => { loadBook().catch(e => setError(e.message)); }, [loadBook]);

  if (error && !role) return (
    <div className="fable"><div className="f-shell"><div className="f-panel" style={{ marginTop: 18 }}>
      <div className="f-empty" style={{ color: 'var(--oxide)' }}>{error}</div>
    </div></div></div>
  );
  if (!role) return <div className="fable"><div className="f-shell"><div className="f-panel" style={{ marginTop: 18 }}><div className="f-empty">Loading…</div></div></div></div>;

  const home = <>
    <Link href="/console" className="f-btn" style={{ padding: '7px 14px', fontSize: 10, textDecoration: 'none' }}>CONSOLE</Link>
    <Link href="/demo" className="f-btn" style={{ padding: '7px 14px', fontSize: 10, textDecoration: 'none' }}>← COCKPIT</Link>
  </>;
  if (role === 'none') return (
    <div className="fable"><div className="f-shell">
      <Header title="Withdrawals" sub="WEEKLY PROFIT SHARE · USDT TRC20" right={home} />
      <div className="f-panel" style={{ padding: 22, maxWidth: 620 }}>
        <div className="f-serif-grad" style={{ fontSize: 20, marginBottom: 10 }}>No managed account yet</div>
        <p className="f-faint" style={{ fontSize: 13, lineHeight: 1.7, margin: 0 }}>
          You are signed in as <b style={{ color: 'var(--azure)' }}>{email}</b>. Your weekly statement, profit share and
          payment history appear here once AlphaEdge onboards a trading account under this email. If you already have one,
          ask us to check that it was set up with this exact address.
        </p>
      </div>
    </div></div>
  );
  return (
    <div className="fable">
      <div className="f-shell">
        {role === 'owner' && detail ? (
          <>
            <Header title={detail.customer.name} sub={`WITHDRAW · ${detail.customer.profitSharePct}% PROFIT SHARE · ${detail.customer.email}`}
              right={<button className="f-btn" style={{ padding: '7px 14px', fontSize: 10 }} onClick={() => { setDetail(null); loadBook(); }}>← ALL CLIENTS</button>} />
            <Statement d={detail} owner onChange={setDetail} />
          </>
        ) : role === 'owner' && book ? (
          <>
            <Header title="Withdraw desk" sub={`WEEKLY PROFIT SHARE · USDT TRC20 · SETTLES ${SETTLEMENT_DAY.toUpperCase()} 00:00 IST`}
              right={<><Link href="/demo" className="f-btn" style={{ padding: '7px 14px', fontSize: 10, textDecoration: 'none' }}>← COCKPIT</Link></>} />
            {error && <Msg tone="err" text={error} />}
            <Desk book={book} open={openClient} reload={loadBook} />
          </>
        ) : detail ? (
          <>
            <Header title="Withdrawals" sub={`${detail.customer.name} · ${detail.customer.profitSharePct}% PROFIT SHARE · ${shortAddr(detail.customer.walletAddress)}`} right={home} />
            <Statement d={detail} owner={false} onChange={setDetail} />
          </>
        ) : null}
      </div>
    </div>
  );
}
