'use client';

import { useEffect, useMemo, useRef, useState } from 'react';

// Daily realised P&L calendar for /console.
//
// One square per IST day, weeks as columns (Mon at top), coloured by the size
// of that day's profit or loss. Shades are quartiles computed separately for
// profit days and loss days inside the visible range, so a quiet week next to
// one huge day still shows contrast. Every filter is applied in the browser
// over pre-aggregated daily rows: switching segment, symbol, side or range
// costs no request.

export type DailyRow = [string, number, string, string, number, number, number, number];
type Levels = Record<string, { label: string; base: number | null }>;

const DAY = 86_400_000;
const IST = 330 * 60_000;
const todayIST = () => new Date(Date.now() + IST).toISOString().slice(0, 10);
const addDays = (d: string, n: number) => new Date(Date.parse(d + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);
const dow = (d: string) => (new Date(d + 'T00:00:00Z').getUTCDay() + 6) % 7; // Mon = 0
const MONTH = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const money = (n: number) => {
  const a = Math.abs(n);
  const s = a >= 1e6 ? `${(a / 1e6).toFixed(2)}M` : a >= 1e4 ? `${(a / 1e3).toFixed(2)}k` : a.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${n > 0 ? '+' : n < 0 ? '−' : ''}${s}`;
};
const exact = (n: number) => `${n < 0 ? '−' : n > 0 ? '+' : ''}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// Desk palette: profit = --sage, loss = --oxide, selection = --azure, the
// same tokens as WIN/LOSS tags and P&L figures across the cockpit. Shades are
// mixed from the token, so the light theme's darker sage/oxide carry over.
const mix = (v: string, pct: number) => (pct >= 100 ? `var(${v})` : `color-mix(in srgb, var(${v}) ${pct}%, transparent)`);
const LOSS = [30, 50, 75, 100].map(p => mix('--oxide', p));
const GAIN = [30, 50, 75, 100].map(p => mix('--sage', p));
const UP = 'var(--sage)', DOWN = 'var(--oxide)', ACCENT = 'var(--azure)';

type Agg = { pnl: number; n: number; wins: number; vol: number };

function quartiles(values: number[]): number[] {
  if (!values.length) return [0, 0, 0];
  const s = [...values].sort((a, b) => a - b);
  const q = (p: number) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  return [q(0.25), q(0.5), q(0.75)];
}
const shade = (v: number, q: number[]) => (v <= q[0] ? 0 : v <= q[1] ? 1 : v <= q[2] ? 2 : 3);

export default function PnlCalendar({ daily, levels }: { daily: DailyRow[]; levels: Levels }) {
  const today = todayIST();
  const firstDay = daily[0]?.[0] ?? addDays(today, -364);
  const [segment, setSegment] = useState('0');
  const [side, setSide] = useState('ALL');
  const [symbol, setSymbol] = useState('ALL');
  const [mode, setMode] = useState<'year' | 'range'>('year');
  const [from, setFrom] = useState(addDays(today, -89));
  const [to, setTo] = useState(today);
  const [hover, setHover] = useState<{ day: string; x: number; y: number } | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(1000);
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const assets = useMemo(() => [...new Set(daily.map(r => r[2]))].sort(), [daily]);
  const sides = useMemo(() => [...new Set(daily.map(r => r[3]))].sort(), [daily]);

  // Filtered per-day aggregate over the full history.
  const byDay = useMemo(() => {
    const m = new Map<string, Agg>();
    for (const [d, lvl, a, sd, pnl, n, wins, vol] of daily) {
      if (segment !== '0' && String(lvl) !== segment) continue;
      if (symbol !== 'ALL' && a !== symbol) continue;
      if (side !== 'ALL' && sd !== side) continue;
      const g = m.get(d) ?? { pnl: 0, n: 0, wins: 0, vol: 0 };
      g.pnl += pnl; g.n += n; g.wins += wins; g.vol += vol;
      m.set(d, g);
    }
    return m;
  }, [daily, segment, symbol, side]);

  const range = useMemo(() => {
    if (mode === 'year') return { start: addDays(today, -364), end: today };
    const a = from <= to ? from : to, b = from <= to ? to : from;
    return { start: a, end: b > today ? today : b };
  }, [mode, from, to, today]);

  // Grid: weeks start Monday; pad the first column back to Monday.
  const grid = useMemo(() => {
    const start = addDays(range.start, -dow(range.start));
    const weeks: { days: (string | null)[]; month: string | null }[] = [];
    let lastMonth = -1;
    for (let w = start; w <= range.end; w = addDays(w, 7)) {
      const days: (string | null)[] = [];
      let month: string | null = null;
      for (let i = 0; i < 7; i++) {
        const d = addDays(w, i);
        const inRange = d >= range.start && d <= range.end;
        days.push(inRange ? d : null);
        const mi = Number(d.slice(5, 7)) - 1;
        if (inRange && mi !== lastMonth && Number(d.slice(8, 10)) <= 7) { month = MONTH[mi]; lastMonth = mi; }
      }
      weeks.push({ days, month });
    }
    return weeks;
  }, [range]);

  // Squares grow to fill the panel (11-22px); below 11px the grid scrolls.
  const cell = Math.max(11, Math.min(22, Math.floor((width - 32 - 22) / Math.max(1, grid.length)) - 3));

  const inRange = useMemo(() => {
    const rows: [string, Agg][] = [];
    for (const [d, g] of byDay) if (d >= range.start && d <= range.end) rows.push([d, g]);
    return rows;
  }, [byDay, range]);

  const scale = useMemo(() => ({
    gain: quartiles(inRange.filter(([, g]) => g.pnl > 0).map(([, g]) => g.pnl)),
    loss: quartiles(inRange.filter(([, g]) => g.pnl < 0).map(([, g]) => -g.pnl)),
  }), [inRange]);

  const summary = useMemo(() => {
    const rows = picked ? inRange.filter(([d]) => d === picked) : inRange;
    let pnl = 0, n = 0, wins = 0, vol = 0, up = 0, down = 0;
    let best: [string, number] | null = null, worst: [string, number] | null = null;
    for (const [d, g] of rows) {
      pnl += g.pnl; n += g.n; wins += g.wins; vol += g.vol;
      if (g.pnl > 0) up++; else if (g.pnl < 0) down++;
      if (!best || g.pnl > best[1]) best = [d, g.pnl];
      if (!worst || g.pnl < worst[1]) worst = [d, g.pnl];
    }
    return { pnl, n, wins, vol, up, down, best, worst, days: rows.length };
  }, [inRange, picked]);

  useEffect(() => { setPicked(null); }, [segment, symbol, side, mode, from, to]);

  const color = (d: string | null) => {
    if (!d) return 'transparent';
    const g = byDay.get(d);
    if (!g || g.n === 0 || g.pnl === 0) return 'var(--hairline)';
    return g.pnl > 0 ? GAIN[shade(g.pnl, scale.gain)] : LOSS[shade(-g.pnl, scale.loss)];
  };

  const segLabel = segment === '0' ? 'All tiers' : levels[segment]?.label ?? `Level ${segment}`;
  const scopeLabel = picked ?? (mode === 'year' ? `${range.start} to ${range.end}` : `${range.start} to ${range.end}`);
  const hoverAgg = hover ? byDay.get(hover.day) : undefined;

  const sel = (label: string, value: string, onChange: (v: string) => void, opts: [string, string][]) => (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0 }}>
      <span className="f-kicker">{label}</span>
      <select className="f-select" value={value} onChange={e => onChange(e.target.value)}>
        {opts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </label>
  );

  return (
    <div className="f-panel" style={{ marginBottom: 16 }}>
      <div className="f-panel-head">
        <h2 className="f-panel-title"><span className="f-serif-grad">P&amp;L</span><span className="f-faint" style={{ fontSize: 11, marginLeft: 10 }}>daily realised, IST days</span></h2>
      </div>

      <div style={{ padding: '0 16px', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 12, alignItems: 'end' }}>
        {sel('Segment', segment, setSegment, [['0', 'All tiers'], ...['4', '1', '2', '3'].filter(k => levels[k]).map(k => [k, levels[k].label] as [string, string])])}
        {sel('P&L', side, setSide, [['ALL', 'Combined'], ...sides.map(s => [s, `${s} side`] as [string, string])])}
        {sel('Symbol', symbol, setSymbol, [['ALL', 'All symbols'], ...assets.map(a => [a, a] as [string, string])])}
        <label style={{ display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0 }}>
          <span className="f-kicker">From</span>
          <input className="f-input" type="date" value={from} min={firstDay} max={today} onChange={e => { setFrom(e.target.value); setMode('range'); }} />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0 }}>
          <span className="f-kicker">To</span>
          <input className="f-input" type="date" value={to} min={firstDay} max={today} onChange={e => { setTo(e.target.value); setMode('range'); }} />
        </label>
      </div>

      <div ref={wrapRef} style={{ position: 'relative', padding: '18px 16px 6px', overflowX: 'auto' }}>
        <div style={{ display: 'inline-flex', gap: 3, minWidth: 'max-content' }}>
          <div style={{ display: 'grid', gridTemplateRows: `16px repeat(7, ${cell}px)`, gap: 3, marginRight: 6 }}>
            {['', 'M', '', 'W', '', 'F', '', ''].map((l, i) => <span key={i} className="f-mono f-faint" style={{ fontSize: 10, lineHeight: `${cell}px` }}>{l}</span>)}
          </div>
          {grid.map((w, wi) => (
            <div key={wi} style={{ display: 'grid', gridTemplateRows: `16px repeat(7, ${cell}px)`, gap: 3 }}>
              <span className="f-mono f-faint" style={{ fontSize: 10, whiteSpace: 'nowrap', width: cell, overflow: 'visible' }}>{w.month ?? ''}</span>
              {w.days.map((d, di) => d ? (
                <button key={di} type="button" aria-label={`${d}: ${byDay.get(d) ? exact(byDay.get(d)!.pnl) : 'no trades'}`}
                  onMouseEnter={e => {
                    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                    const p = wrapRef.current!.getBoundingClientRect();
                    setHover({ day: d, x: r.left - p.left + wrapRef.current!.scrollLeft + cell / 2, y: r.top - p.top });
                  }}
                  onMouseLeave={() => setHover(null)} onFocus={() => setHover(null)}
                  onClick={() => setPicked(p => (p === d ? null : d))}
                  style={{
                    width: cell, height: cell, padding: 0, border: picked === d ? '1.5px solid var(--ivory)' : 0, borderRadius: 3,
                    background: color(d), cursor: 'pointer', outlineOffset: 1,
                  }} />
              ) : <span key={di} style={{ width: cell, height: cell }} />)}
            </div>
          ))}
        </div>
        {hover && (
          <div className="f-mono" style={{
            position: 'absolute', left: hover.x, top: hover.y - 8, transform: 'translate(-50%, -100%)', pointerEvents: 'none',
            background: 'var(--ink-0)', border: '1px solid var(--hairline-strong)', borderRadius: 6, padding: '6px 10px', fontSize: 11, whiteSpace: 'nowrap', zIndex: 5, color: 'var(--ivory)',
          }}>
            Gross realised P&amp;L on {hover.day}: <b style={{ color: !hoverAgg ? 'var(--ivory-faint)' : hoverAgg.pnl >= 0 ? UP : DOWN }}>{hoverAgg ? exact(hoverAgg.pnl) : 'no trades'}</b>
            {hoverAgg && <span style={{ color: 'var(--ivory-faint)' }}> · {hoverAgg.n} trades · {Math.round((hoverAgg.wins / hoverAgg.n) * 100)}% hit</span>}
          </div>
        )}
      </div>

      <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12, padding: '6px 16px 14px', alignItems: 'center' }}>
        <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }} role="radiogroup" aria-label="Range">
          <label className="f-mono" style={{ fontSize: 11, display: 'flex', gap: 6, alignItems: 'center', cursor: 'pointer', color: mode === 'year' ? ACCENT : undefined }}>
            <input type="radio" style={{ accentColor: 'var(--azure)' }} checked={mode === 'year'} onChange={() => setMode('year')} /> Year overview
          </label>
          <label className="f-mono" style={{ fontSize: 11, display: 'flex', gap: 6, alignItems: 'center', cursor: 'pointer', color: mode === 'range' ? ACCENT : undefined }}>
            <input type="radio" style={{ accentColor: 'var(--azure)' }} checked={mode === 'range'} onChange={() => setMode('range')} /> {from} to {to}
          </label>
        </div>
        <div className="f-mono f-faint" style={{ fontSize: 10, display: 'flex', gap: 18, flexWrap: 'wrap', alignItems: 'center' }}>
          <span style={{ display: 'flex', gap: 3, alignItems: 'center' }}>Min. loss {LOSS.map(c => <i key={c} style={{ width: 12, height: 12, borderRadius: 2, background: c, display: 'inline-block' }} />)} Max. loss</span>
          <span style={{ display: 'flex', gap: 3, alignItems: 'center' }}>Min. profit {GAIN.map(c => <i key={c} style={{ width: 12, height: 12, borderRadius: 2, background: c, display: 'inline-block' }} />)} Max. profit</span>
        </div>
      </div>

      <div style={{ display: 'flex', gap: 18, alignItems: 'center', flexWrap: 'wrap', padding: '0 16px 12px' }}>
        <span style={{ fontWeight: 600, fontSize: 13 }}>Gross realised P&amp;L</span>
        <span className="f-faint">|</span>
        <span className="f-mono" style={{ fontSize: 13 }}>{scopeLabel}</span>
        <span className="f-mono" style={{ fontSize: 13, color: ACCENT, borderBottom: `2px solid ${ACCENT}`, paddingBottom: 2 }}>
          {segLabel}{symbol !== 'ALL' ? ` · ${symbol}` : ''}{side !== 'ALL' ? ` · ${side}` : ''}: {exact(summary.pnl)}
        </span>
        {picked && <button className="f-btn" style={{ padding: '4px 10px', fontSize: 9.5 }} onClick={() => setPicked(null)}>CLEAR DAY</button>}
      </div>

      <div style={{ margin: '0 16px 16px', padding: 18, background: 'var(--ink-1)', border: '1px solid var(--hairline)', borderRadius: 8,
        display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 18 }}>
        {[
          { k: 'Realised P&L', v: money(summary.pnl), c: summary.pnl >= 0 ? UP : DOWN, sub: `${summary.n.toLocaleString()} trades · ${summary.n ? Math.round((summary.wins / summary.n) * 100) : 0}% hit` },
          { k: 'Charges & fees', v: '0', sub: 'not modelled on the demo desk' },
          { k: 'Other credits & debits', v: '0', sub: 'none in this range' },
          { k: 'Net realised P&L', v: money(summary.pnl), c: summary.pnl >= 0 ? UP : DOWN, sub: `volume ${money(summary.vol).replace('+', '$')}` },
        ].map(x => (
          <div key={x.k} style={{ minWidth: 0 }}>
            <div className="f-faint" style={{ fontSize: 12, marginBottom: 6 }}>{x.k}</div>
            <div className="f-mono" style={{ fontSize: 28, fontWeight: 600, color: x.c ?? 'var(--ivory)' }}>{x.v}</div>
            <div className="f-mono f-faint" style={{ fontSize: 10, marginTop: 4 }}>{x.sub}</div>
          </div>
        ))}
        {!picked && summary.days > 0 && (
          <div style={{ gridColumn: '1 / -1', display: 'flex', gap: 22, flexWrap: 'wrap', borderTop: '1px solid var(--hairline)', paddingTop: 12 }} className="f-mono">
            <span style={{ fontSize: 11 }}><span className="f-faint">Profit days </span><b style={{ color: UP }}>{summary.up}</b></span>
            <span style={{ fontSize: 11 }}><span className="f-faint">Loss days </span><b style={{ color: DOWN }}>{summary.down}</b></span>
            <span style={{ fontSize: 11 }}><span className="f-faint">Win-day rate </span><b>{summary.up + summary.down ? Math.round((summary.up / (summary.up + summary.down)) * 100) : 0}%</b></span>
            {summary.best && <span style={{ fontSize: 11 }}><span className="f-faint">Best day </span><b style={{ color: UP }}>{exact(summary.best[1])}</b> <span className="f-faint">{summary.best[0]}</span></span>}
            {summary.worst && <span style={{ fontSize: 11 }}><span className="f-faint">Worst day </span><b style={{ color: DOWN }}>{exact(summary.worst[1])}</b> <span className="f-faint">{summary.worst[0]}</span></span>}
          </div>
        )}
      </div>
    </div>
  );
}
