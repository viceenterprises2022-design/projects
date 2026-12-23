'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import ThemeToggle from '../ThemeToggle';
import Chart from './Chart';
import type { Scope, Snapshot } from '@/lib/admin/metrics';

const TABS = [['overview', 'Overview'], ['clients', 'Clients and money'], ['agents', 'Agents'], ['tokens', 'Tokens and cost'], ['operations', 'Operations']] as const;
type Tab = typeof TABS[number][0];
const REFRESH_MS = 60_000;

// ---------- formatting ----------
const num = (n: number, dp = 0) => Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });
const minus = (n: number) => (n < 0 ? '−' : '');
const compact = (n: number) => {
  const a = Math.abs(n);
  const [d, u] = a >= 1e9 ? [1e9, 'B'] : a >= 1e6 ? [1e6, 'M'] : a >= 1e4 ? [1e3, 'K'] : [1, ''];
  return `${minus(n)}${(a / Number(d)).toLocaleString('en-US', { maximumFractionDigits: u ? 1 : 2 })}${u}`;
};
const money = (n: number) => `${minus(n)}$${Math.abs(n) >= 1e6 ? compact(Math.abs(n)) : num(n, 2)}`;
const gain = (n: number) => (n > 0 ? '+' : '') + money(n);
const cost = (n: number | null) => (n === null ? 'Not priced' : n > 0 && n < 0.01 ? '<$0.01' : `$${num(n, 2)}`);
// Never let a run without a known price read as free: say so, or mark the sum as a minimum.
const spend = (t: { cost: number; runs: number; unpriced: number }) =>
  t.runs && t.unpriced === t.runs ? 'Not priced' : `${cost(t.cost)}${t.unpriced ? '+' : ''}`;
const axisMoney = (n: number) => `${minus(n)}$${n % 1 ? num(n, 2) : compact(Math.abs(n))}`;
const pct = (n: number | null, dp = 1) => (n === null ? '–' : `${minus(n)}${num(n, dp)}%`);
const secs = (ms: number | null) => (ms === null ? '–' : ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);
const IST = { timeZone: 'Asia/Kolkata' } as const;
const date = (ms: number) => new Date(ms).toLocaleDateString('en-IN', { ...IST, day: 'numeric', month: 'short' });
const dayLabel = (d: string) => date(Date.parse(`${d}T06:00:00Z`));
const stamp = (ms: number) => new Date(ms).toLocaleString('en-IN', { ...IST, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
const ago = (ms: number | null, now: number) => {
  if (!ms) return 'Never';
  const m = Math.max(0, Math.floor((now - ms) / 60_000));
  return m < 1 ? 'Just now' : m < 60 ? `${m} min ago` : m < 2880 ? `${Math.floor(m / 60)} h ago` : `${Math.floor(m / 1440)} days ago`;
};
const tone = (n: number) => (n > 0 ? 'var(--sage)' : n < 0 ? 'var(--oxide)' : undefined);
const plural = (n: number, one: string, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;

// ---------- pieces ----------
const Kpi = ({ label, value, sub, color, title }: { label: string; value: string; sub?: ReactNode; color?: string; title?: string }) => (
  <div className="ap-kpi" title={title}><div className="l">{label}</div><div className="v" style={{ color }}>{value}</div>{sub && <div className="s">{sub}</div>}</div>
);
const Card = ({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) => (
  <section className="ap-card"><h2>{title}</h2>{note && <p className="note">{note}</p>}<div className="body">{children}</div></section>
);
const STATE: Record<string, [string, string]> = {
  healthy: ['var(--sage)', 'Healthy'], ok: ['var(--sage)', 'OK'], trading: ['var(--sage)', 'Trading'], active: ['var(--sage)', 'Active'],
  late: ['var(--oxide)', 'Not running'], failing: ['var(--oxide)', 'Failing'], error: ['var(--oxide)', 'Error'], critical: ['var(--oxide)', 'Critical'],
  warning: ['var(--gold)', 'Warning'], paused: ['var(--gold)', 'Paused'], 'loss stop': ['var(--oxide)', 'Loss stop'], 'profit lock': ['var(--gold)', 'Profit lock'],
  waiting: ['var(--ivory-faint)', 'No run yet'], closed: ['var(--ivory-faint)', 'Closed'], off: ['var(--ivory-faint)', 'Switched off'],
};
const State = ({ s, label }: { s: string; label?: string }) => {
  const [c, l] = STATE[s] ?? ['var(--ivory-faint)', s];
  return <span className="ap-state" style={{ ['--c' as string]: c }}><i />{label ?? l}</span>;
};
type Col = [label: string, numeric?: boolean];
const Table = ({ cols, children }: { cols: Col[]; children: ReactNode }) => (
  <div className="ap-scroll"><table className="ap-table"><thead><tr>{cols.map(([l, n]) => <th key={l} className={n ? 'n' : undefined}>{l}</th>)}</tr></thead><tbody>{children}</tbody></table></div>
);
const Empty = ({ children }: { children: ReactNode }) => <p className="ap-empty">{children}</p>;

const DemoNote = ({ scope }: { scope: Scope }) => scope === 'demo'
  ? <div className="f-banner" style={{ borderColor: 'var(--hairline-strong)', color: 'var(--gold)', borderRadius: 12 }}>Sample figures from the AlphaEdge Corporate demo account. No client money is included.</div> : null;

// ---------- tabs ----------
function MoneyKpis({ d }: { d: Snapshot }) {
  const { totals: t, clients: c } = d.money;
  return (
    <div className="ap-kpis">
      <Kpi label="Assets under management" value={money(t.aum)} title={`$${num(t.aum, 2)}`}
        sub={c.withoutBalance ? `${plural(c.withoutBalance, 'wallet')} without a balance yet` : `${money(t.deposited)} deposited in total`} />
      <Kpi label="Clients" value={num(c.total)} sub={`${num(c.active)} active, ${num(c.paused)} paused, ${num(c.newThisMonth)} new this month`} />
      <Kpi label="Client profit" value={gain(t.profit)} color={tone(t.profit)} title={`${minus(t.profit)}$${num(t.profit, 2)}`}
        sub={t.returnPct === null ? 'Before AlphaEdge fees' : `${pct(t.returnPct)} of deposits, before fees`} />
      <Kpi label="Client payouts" value={money(t.payouts)} sub={`${money(t.payoutsMtd)} withdrawn this month`} />
      <Kpi label="Fees collected" value={money(t.feesPaid)} sub={`${money(t.feesPaidMtd)} this month`} />
      <Kpi label="Fees unpaid" value={money(t.due)} color={t.overdue > 0 ? 'var(--oxide)' : undefined} sub={t.overdue > 0 ? `${money(t.overdue)} is overdue` : 'None overdue'} />
      <Kpi label="Next settlement" value={money(t.projectedFees)} sub={`Estimated new fees on ${stamp(d.money.nextCutoff)} IST`} />
      <Kpi label="AI cost this month" value={d.agents.mtd.runs ? spend(d.agents.mtd) : 'No data'}
        sub={d.agents.mtd.runs ? `${compact(d.agents.mtd.tokens)} tokens, ${plural(d.agents.mtd.runs, 'run')}${d.agents.mtd.unpriced ? `, ${num(d.agents.mtd.unpriced)} not priced` : ''}` : 'No agent has reported a run'} />
    </div>
  );
}

const NoClients = ({ scope }: { scope: Scope }) => scope === 'demo' ? <Empty>There is no demo account. It is switched off when WITHDRAW_DEMO is set to off.</Empty> : <Empty>No live clients yet. Figures appear once the first client is onboarded in <Link className="ap-link" href="/withdraw">Withdraw</Link>. Switch to the demo account to see the layout with sample data.</Empty>;

const AumChart = ({ d }: { d: Snapshot }) => (
  <Card title="Assets under management" note="Total client balance at each weekly settlement, and now.">
    {d.money.aumSeries.length ? <Chart kind="line" name="Assets under management" color="var(--gold)" fmt={money} axis={axisMoney}
      points={d.money.aumSeries.map(p => ({ label: date(p.t), v: p.v }))} /> : <NoClients scope={d.money.scope} />}
  </Card>
);
const WeekChart = ({ d, f, title, note, color }: { d: Snapshot; f: 'payouts' | 'profit' | 'fees'; title: string; note: string; color?: string }) => (
  <Card title={title} note={note}>
    {d.money.weeks.length ? <Chart kind="column" name={title} fmt={money} axis={axisMoney} color={color}
      points={d.money.weeks.map(w => ({ label: date(w.t), v: w[f] }))} /> : <NoClients scope={d.money.scope} />}
  </Card>
);
const TokenChart = ({ d }: { d: Snapshot }) => (
  <Card title="Tokens per day" note="All agents, last 30 days. Input, output and cached tokens.">
    {d.agents.last30.runs ? <Chart kind="column" name="Tokens per day" color="var(--violet)" fmt={n => `${num(n)} tokens`} axis={compact}
      points={d.agents.series.map(s => ({ label: dayLabel(s.day), v: s.tokens }))} /> : <Empty>No agent has reported tokens in the last 30 days.</Empty>}
  </Card>
);

function Overview({ d, go }: { d: Snapshot; go: (t: Tab) => void }) {
  return (
    <>
      <MoneyKpis d={d} />
      <Card title="Needs attention">
        {d.alerts.length ? (
          <ul className="ap-alerts">{d.alerts.map((a, i) => (
            <li key={i}><State s={a.level} /><span className="t">{a.text}</span><button className="ap-link" onClick={() => go(a.tab)}>View</button></li>
          ))}</ul>
        ) : <Empty>Nothing needs attention.</Empty>}
      </Card>
      <div className="ap-grid"><AumChart d={d} /><WeekChart d={d} f="fees" title="Fees collected per week" note="Profit share paid to AlphaEdge, by week ending Friday." /></div>
      <div className="ap-grid"><TokenChart d={d} /><PaperChart d={d} /></div>
    </>
  );
}

function Clients({ d }: { d: Snapshot }) {
  const { totals: t, clients: c } = d.money;
  return (
    <>
      <MoneyKpis d={d} />
      <div className="ap-grid">
        <WeekChart d={d} f="profit" title="Settled profit per week" note="Profit locked in at each settlement or withdrawal. Losing weeks show as zero." color="var(--gold)" />
        <WeekChart d={d} f="payouts" title="Client payouts per week" note="Withdrawals clients made from their own wallets." />
      </div>
      <Card title="Client book" note={c.total ? `${num(t.inProfit)} of ${num(c.total)} in profit. The largest client holds ${pct(t.topClientPct, 0)} of assets.` : undefined}>
        {d.money.book.length ? (
          <Table cols={[['Client'], ['Status'], ['Balance', true], ['Deposited', true], ['Profit', true], ['Payouts', true], ['Share', true], ['Fees paid', true], ['Fees unpaid', true], ['Wallet synced', true]]}>
            {d.money.book.map(x => (
              <tr key={x.id}>
                <td className="wrap">{x.name}{x.syncError && <small>{x.syncError}</small>}</td>
                <td><State s={x.status} /></td>
                <td className="n">{x.balance === null ? '–' : money(x.balance)}</td><td className="n">{money(x.deposited)}</td>
                <td className="n" style={{ color: tone(x.profit) }}>{gain(x.profit)}</td><td className="n">{money(x.payouts)}</td>
                <td className="n">{pct(x.pct, x.pct % 1 ? 2 : 0)}</td><td className="n">{money(x.feesPaid)}</td>
                <td className="n" style={{ color: x.overdue > 0 ? 'var(--oxide)' : undefined }}>{money(x.due)}</td>
                <td className="n" style={{ color: x.stale ? 'var(--gold)' : undefined }}>{d.money.scope === 'demo' ? 'Not synced' : ago(x.syncedAt, d.generatedAt)}</td>
              </tr>
            ))}
          </Table>
        ) : <NoClients scope={d.money.scope} />}
      </Card>
      <p className="ap-empty"><Link className="ap-link" href="/withdraw">Open Withdraw</Link> to onboard clients, record payments or waive fees.</p>
    </>
  );
}

const SNIPPET = `curl -X POST https://www.alphaedgeai.io/api/agents/runs \\
  -H "Authorization: Bearer $AGENT_INGEST_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "runId": "unique-id-for-this-run",
    "agentId": "ops-monitor",
    "model": "claude-sonnet-5-5",
    "status": "ok",
    "durationMs": 4200,
    "inputTokens": 1800, "outputTokens": 420, "cacheReadTokens": 9000,
    "agent": { "name": "Ops monitor", "expectedEveryMin": 60, "dailyTokenBudget": 500000 }
  }'`;
const Connect = ({ d }: { d: Snapshot }) => (
  <Card title="Connect an AI agent">
    <Empty>{d.agents.agents.length ? 'Add another agent by reporting its runs:' : 'No AI agent has reported yet. Have each agent send this after every run, and it appears here with its success rate, speed, tokens and cost:'}</Empty>
    <pre className="ap-code">{SNIPPET}</pre>
    {!d.agents.ingestReady && <p className="ap-empty" style={{ marginTop: 12, color: 'var(--gold)' }}>First set AGENT_INGEST_KEY (24 or more characters) in the Vercel project. Reports are refused until then.</p>}
  </Card>
);

const PaperChart = ({ d }: { d: Snapshot }) => (
  <Card title="Paper trading result per day" note="The demo desk, all tiers. Simulated trades, not client money.">
    {d.trading.series.length ? <Chart kind="column" signed name="Paper trading result per day" fmt={gain} axis={axisMoney}
      points={d.trading.series.map(s => ({ label: dayLabel(s.day), v: s.v }))} /> : <Empty>No paper trades since the last desk reset.</Empty>}
  </Card>
);

function Agents({ d }: { d: Snapshot }) {
  const a = d.agents, t = d.trading;
  const trade = (x: typeof t.total) => <>
    <td className="n">{num(x.n)}</td><td className="n">{pct(x.hitPct)}</td><td className="n">{x.pf === null ? '–' : x.pf.toFixed(2)}</td>
    <td className="n" style={{ color: tone(x.net) }}>{gain(x.net)}</td><td className="n" style={{ color: tone(x.todayNet) }}>{gain(x.todayNet)}</td><td className="n">{money(x.maxDailyDd)}</td></>;
  const cols: Col[] = [['Trades', true], ['Win rate', true], ['Profit factor', true], ['Result', true], ['Today', true], ['Worst fall', true]];
  return (
    <>
      <div className="ap-kpis">
        <Kpi label="AI agents" value={num(a.agents.length)} sub={a.agents.length ? `${num(a.agents.filter(x => x.state === 'healthy').length)} healthy` : 'None connected'} />
        <Kpi label="AI success rate, 30 days" value={pct(a.last30.successPct)} sub={`${plural(a.last30.errors, 'failed run')} of ${num(a.last30.runs)}`} />
        <Kpi label="Average AI run" value={secs(a.last30.avgMs)} sub={a.last30.runs ? `Slowest ${secs(a.last30.maxMs)}` : undefined} />
        <Kpi label="Paper desk today" value={gain(t.total.todayNet)} color={tone(t.total.todayNet)} sub={`${plural(t.total.todayN, 'simulated trade')}`} />
      </div>
      {a.agents.length > 0 && <>
        <Card title="AI agents" note="Last 30 days.">
          <Table cols={[['Agent'], ['State'], ['Last run', true], ['Runs', true], ['Success', true], ['Average time', true], ['Tokens', true], ['Cost', true], ['Cost per run', true]]}>
            {a.agents.map(x => (
              <tr key={x.id}>
                <td className="wrap">{x.name}{x.purpose && <small>{x.purpose}</small>}{x.state === 'failing' && x.lastError && <small style={{ color: 'var(--oxide)' }}>{x.lastError}</small>}</td>
                <td><State s={x.state} /></td><td className="n">{ago(x.lastRunAt, d.generatedAt)}</td><td className="n">{num(x.runs)}</td>
                <td className="n">{pct(x.successPct)}</td><td className="n">{secs(x.avgMs)}</td><td className="n">{compact(x.tokens)}</td>
                <td className="n">{spend(x)}</td><td className="n">{x.costPerRun === null ? '–' : `$${x.costPerRun.toFixed(4)}`}</td>
              </tr>
            ))}
          </Table>
        </Card>
        <Card title="Latest AI runs">
          <Table cols={[['Time (IST)'], ['Agent'], ['Model'], ['Outcome'], ['Time taken', true], ['Tokens', true], ['Cost', true]]}>
            {a.recent.map(r => (
              <tr key={r.id}><td>{stamp(r.startedAt)}</td><td>{a.agents.find(x => x.id === r.agentId)?.name ?? r.agentId}</td><td>{r.model}</td>
                <td className="wrap"><State s={r.status} />{r.error && <small>{r.error}</small>}</td><td className="n">{secs(r.durationMs)}</td><td className="n">{num(r.tokens)}</td><td className="n">{cost(r.cost)}</td></tr>
            ))}
          </Table>
        </Card>
      </>}
      <Card title="Trading engine by tier" note={`Rule-based, no AI model and no tokens. Simulated trades since ${stamp(t.startedAt)} IST${t.regime ? `. Risk mode: ${t.regime.mode}` : ''}.`}>
        <Table cols={[['Tier'], ['State'], ['Equity', true], ...cols]}>
          {t.tiers.map(x => <tr key={x.level}><td>{x.label}</td><td><State s={x.state} /></td><td className="n">{money(x.equity)}</td>{trade(x)}</tr>)}
        </Table>
      </Card>
      <Card title="Trading engine by asset">
        <Table cols={[['Asset'], ['State'], ...cols]}>
          {t.assets.map(x => <tr key={x.asset}><td>{x.asset}</td><td><State s={x.enabled ? 'trading' : 'off'} /></td>{trade(x)}</tr>)}
        </Table>
      </Card>
      {a.agents.length === 0 && <Connect d={d} />}
    </>
  );
}

function Tokens({ d }: { d: Snapshot }) {
  const a = d.agents, l = a.last30;
  return (
    <>
      <div className="ap-kpis">
        <Kpi label="Tokens today" value={compact(a.today.tokens)} sub={a.today.runs ? `${spend(a.today)} across ${plural(a.today.runs, 'run')}` : 'No runs today'} />
        <Kpi label="Cost this month" value={spend(a.mtd)} sub={a.projectedMonthCost === null ? (a.mtd.runs ? 'No run has a known price' : 'No runs this month') : `On track for ${cost(a.projectedMonthCost)}${a.mtd.unpriced ? ' or more' : ''}`} />
        <Kpi label="Served from cache, 30 days" value={pct(l.cacheHitPct)} sub="Share of input tokens. Higher is cheaper" />
        <Kpi label="Cost per run, 30 days" value={l.costPerRun === null ? '–' : `$${l.costPerRun.toFixed(4)}`} sub={l.unpriced ? `${plural(l.unpriced, 'run')} left out: no known price` : undefined} />
      </div>
      <div className="ap-grid">
        <TokenChart d={d} />
        <Card title="Cost per day" note={`Last 30 days, at list prices unless the agent sent its own cost.${l.unpriced ? ` Leaves out ${plural(l.unpriced, 'run')} with no known price.` : ''}`}>
          {l.runs > l.unpriced ? <Chart kind="column" name="Cost per day" color="var(--gold)" fmt={n => cost(n)} axis={axisMoney}
            points={a.series.map(s => ({ label: dayLabel(s.day), v: s.cost, text: spend(s) }))} /> : <Empty>No run with a known cost in the last 30 days.</Empty>}
        </Card>
      </div>
      {a.models.length > 0 && <Card title="By model" note="Last 30 days.">
        <Table cols={[['Model'], ['Runs', true], ['Input', true], ['Cached input', true], ['Output', true], ['Total', true], ['Cost', true]]}>
          {a.models.map(m => <tr key={m.model}><td>{m.model}</td><td className="n">{num(m.runs)}</td><td className="n">{compact(m.input + m.cacheWrite)}</td><td className="n">{compact(m.cacheRead)}</td>
            <td className="n">{compact(m.output)}</td><td className="n">{compact(m.tokens)}</td><td className="n">{spend(m)}</td></tr>)}
        </Table>
      </Card>}
      {a.agents.length > 0 && <Card title="Daily budgets">
        <Table cols={[['Agent'], ['Used today'], ['Budget', true], ['Tokens, 30 days', true], ['Cost, 30 days', true]]}>
          {a.agents.map(x => <tr key={x.id}><td>{x.name}</td>
            <td style={{ minWidth: 150, color: x.overBudget ? 'var(--oxide)' : undefined }}>{num(x.todayTokens)}{x.budget ? ` (${pct((x.todayTokens / x.budget) * 100, 0)})` : ''}
              {!!x.budget && <div className="ap-meter"><div style={{ width: `${Math.min(100, (x.todayTokens / x.budget) * 100)}%`, background: x.overBudget ? 'var(--oxide)' : undefined }} /></div>}</td>
            <td className="n">{x.budget ? num(x.budget) : 'None set'}</td><td className="n">{compact(x.tokens)}</td><td className="n">{spend(x)}</td></tr>)}
        </Table>
      </Card>}
      <Connect d={d} />
    </>
  );
}

function Operations({ d }: { d: Snapshot }) {
  const o = d.ops, trades = d.trading.total.n;
  return (
    <>
      <div className="ap-kpis">
        <Kpi label="Scheduled jobs" value={`${o.jobs.filter(j => j.state === 'healthy').length} of ${o.jobs.length} healthy`} sub={o.jobs.some(j => j.state === 'waiting') ? 'Others have not run since tracking began' : undefined} />
        <Kpi label="Database response" value={secs(o.db.ms)} color={o.db.ms > 1000 ? 'var(--oxide)' : undefined} sub="Turso, one small query" />
        <Kpi label="Hyperliquid response" value={o.venue.ok ? secs(o.venue.ms) : 'Down'} color={o.venue.ok ? undefined : 'var(--oxide)'} sub={o.venue.error ?? 'Price and balance source'} />
        <Kpi label="Database rows per tick" value={`${compact(trades)}+`} color={trades > 20_000 ? 'var(--gold)' : undefined}
          sub={`At least ${compact(trades * 1440 * 30)} rows read a month by the engine`} title="The engine re-reads every trade since the last desk reset on each tick, at least once a minute. Turso bills rows read." />
      </div>
      <Card title="Scheduled jobs">
        <Table cols={[['Job'], ['State'], ['Last run', true], ['Took', true], ['Runs', true], ['Failures', true]]}>
          {o.jobs.map(j => (
            <tr key={j.id}>
              <td className="wrap">{j.label}{j.detail && <small>{j.detail}</small>}{j.state === 'failing' && <small style={{ color: 'var(--oxide)' }}>{j.lastError}</small>}
                {j.state !== 'failing' && j.lastErrorAt && <small>Last failure {stamp(j.lastErrorAt)}: {j.lastError}</small>}</td>
              <td><State s={j.state} /></td><td className="n">{ago(j.lastRunAt, d.generatedAt)}</td><td className="n">{secs(j.durationMs)}</td><td className="n">{num(j.runs)}</td><td className="n">{num(j.failures)}</td>
            </tr>
          ))}
        </Table>
      </Card>
      <div className="ap-grid">
        <Card title="Setup">
          <Table cols={[['Setting'], ['State']]}>
            {o.config.map(c => <tr key={c.key}><td className="wrap">{c.key}<small>{c.why}</small></td><td><State s={c.ok ? 'ok' : 'warning'} label={c.ok ? 'Set' : 'Missing or invalid'} /></td></tr>)}
          </Table>
        </Card>
        <Card title="Access">
          <Table cols={[['Accounts'], ['Count', true]]}>
            {([['Owners', o.access.owners], ['Viewers', o.access.viewers], ['Waiting for approval', o.access.pending], ['Blocked', o.access.blocked], ['Early access leads', o.access.waitlist],
              ['Fee payments waiting for confirmation', o.payments.pending], ['Fee payments rejected', o.payments.rejected]] as const).map(([l, n]) => <tr key={l}><td>{l}</td><td className="n">{num(n)}</td></tr>)}
          </Table>
          <p className="ap-empty" style={{ marginTop: 10 }}><Link className="ap-link" href="/admin/users">Manage access</Link></p>
        </Card>
      </div>
      <Card title="Latest money operations" note="From the append-only audit log.">
        {o.audit.length ? <Table cols={[['Time (IST)'], ['Action'], ['By']]}>
          {o.audit.map(a => <tr key={a.id}><td>{stamp(a.at)}</td><td className="wrap">{a.action.replace(/[._]/g, ' ')}</td><td>{a.actor}</td></tr>)}
        </Table> : <Empty>No settlements, payments or waivers recorded yet.</Empty>}
      </Card>
      <p className="ap-empty">Release {o.release.commit ?? 'local build'}{o.release.message ? `: ${o.release.message}` : ''} ({o.release.env}{o.release.region ? `, ${o.release.region}` : ''})</p>
    </>
  );
}

// ---------- shell ----------
export default function AdminPortal({ email, signOut }: { email: string; signOut: () => Promise<void> }) {
  const [tab, setTab] = useState<Tab>('overview');
  const [scope, setScope] = useState<Scope>('live');
  const [d, setD] = useState<Snapshot | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(true);
  const seq = useRef(0);

  const load = useCallback(async (s: Scope) => {
    const me = ++seq.current;
    setBusy(true);
    try {
      const r = await fetch(`/api/admin/portal?scope=${s}`, { cache: 'no-store' });
      const j = await r.json().catch(() => ({}));
      if (r.status === 401) { window.location.reload(); return; }
      if (!r.ok) throw new Error(j.error || `Request failed (HTTP ${r.status})`);
      if (me === seq.current) { setD(j); setErr(''); }
    } catch (e) {
      if (me === seq.current) setErr(e instanceof Error ? e.message : 'Could not load the portal');
    } finally {
      if (me === seq.current) setBusy(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load(scope);
    // A hidden tab does not poll: every refresh is billed as database reads.
    const t = setInterval(() => { if (!document.hidden) void load(scope); }, REFRESH_MS);
    return () => clearInterval(t);
  }, [load, scope]);

  useEffect(() => {
    const read = () => { const h = window.location.hash.slice(1); setTab(TABS.find(([k]) => k === h)?.[0] ?? 'overview'); };
    read();
    window.addEventListener('popstate', read);
    return () => window.removeEventListener('popstate', read);
  }, []);
  const go = (t: Tab) => { window.history.pushState(null, '', `#${t}`); setTab(t); window.scrollTo({ top: 0 }); };

  const shown = d && d.money.scope === scope ? d : null;
  return (
    <div className="fable">
      <div className="f-shell" style={{ maxWidth: 1380 }}>
        <header className="ap-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
            <span className="f-brand-mark" aria-hidden="true">A</span>
            <div style={{ minWidth: 0 }}>
              <h1 className="ap-title">AlphaEdge Admin</h1>
              <div className="ap-sub">{shown ? `Updated ${stamp(shown.generatedAt)} IST` : busy ? 'Loading' : 'Not loaded'}</div>
            </div>
          </div>
          <div className="ap-tools">
            <span className="ap-sub" style={{ margin: 0 }}>{email}</span>
            <button className="f-btn" disabled={busy} onClick={() => load(scope)}>REFRESH</button>
            <form action={signOut}><button type="submit" className="f-btn">SIGN OUT</button></form>
            <ThemeToggle compact />
          </div>
        </header>
        <nav className="ap-pages" aria-label="Other admin pages">
          {([['/withdraw', 'Withdraw desk'], ['/admin/users', 'User access'], ['/admin/ledger', 'Trade ledger'], ['/console', 'Console'], ['/demo', 'Cockpit']] as const)
            .map(([href, l]) => <Link key={href} href={href} className="ap-link">{l}</Link>)}
        </nav>
        <div className="ap-bar">
          <nav className="ap-nav" role="tablist" aria-label="Portal sections">
            {TABS.map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} onClick={() => go(k)}>{l}</button>)}
          </nav>
          {(tab === 'overview' || tab === 'clients') && <div className="ap-scope" role="group" aria-label="Which accounts to show">
            <button aria-pressed={scope === 'live'} onClick={() => setScope('live')}>Live clients</button>
            <button aria-pressed={scope === 'demo'} onClick={() => setScope('demo')}>Demo account</button>
          </div>}
        </div>
        {err && <div className="f-banner err" role="alert">{err}{shown ? ' Showing the last figures that loaded.' : ''}</div>}
        {(tab === 'overview' || tab === 'clients') && <DemoNote scope={scope} />}
        <main role="tabpanel">
          {!shown ? (!err && <Empty>Loading figures…</Empty>)
            : tab === 'overview' ? <Overview d={shown} go={go} /> : tab === 'clients' ? <Clients d={shown} />
              : tab === 'agents' ? <Agents d={shown} /> : tab === 'tokens' ? <Tokens d={shown} /> : <Operations d={shown} />}
        </main>
      </div>
    </div>
  );
}
