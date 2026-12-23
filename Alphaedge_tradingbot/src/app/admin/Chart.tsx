'use client';

import { useEffect, useRef, useState } from 'react';

// Single-series time chart: a line for a level (AUM), columns for a flow
// (fees, tokens, daily P&L). One axis, zero baseline, hover or arrow keys for
// exact values, and a visually hidden table for screen readers.

/** `text` replaces the formatted value where the number alone would mislead. */
export type Point = { label: string; v: number; text?: string };

function ticks(lo: number, hi: number): number[] {
  const span = hi - lo || 1;
  const mag = 10 ** Math.floor(Math.log10(span / 3));
  const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => span / s <= 4) ?? mag * 10;
  const out: number[] = [];
  for (let i = Math.floor(lo / step); i <= Math.ceil(hi / step); i++) out.push(i * step);
  return out;
}

export default function Chart({ points, kind, name, fmt, axis, color = 'var(--azure)', signed = false, height = 190 }: {
  points: Point[]; kind: 'line' | 'column'; name: string; fmt: (n: number) => string; axis: (n: number) => string;
  color?: string; signed?: boolean; height?: number;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(640);
  const [at, setAt] = useState<number | null>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(240, e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const n = points.length;
  const vals = points.map(p => p.v);
  const tk = ticks(Math.min(0, ...vals), Math.max(0, ...vals) || 1);
  const lo = tk[0], hi = tk[tk.length - 1];
  const L = 54, R = 14, T = 10, B = 24;
  const pw = w - L - R, ph = height - T - B;
  const y = (v: number) => T + ph - ((v - lo) / (hi - lo)) * ph;
  const band = pw / Math.max(1, n);
  const x = (i: number) => (kind === 'column' ? L + band * (i + 0.5) : L + (n > 1 ? (pw * i) / (n - 1) : pw / 2));
  const bw = Math.max(2, Math.min(24, band - 2));
  const every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(pw / 74))));

  const pick = (clientX: number) => {
    const r = box.current!.getBoundingClientRect();
    const px = clientX - r.left - L;
    setAt(Math.max(0, Math.min(n - 1, kind === 'column' ? Math.floor(px / band) : Math.round((px / pw) * (n - 1)))));
  };
  const col = (v: number, i: number) => {
    const a = y(0), b = y(v), h = Math.abs(a - b), r = Math.min(4, bw / 2, h), l = x(i) - bw / 2, s = v >= 0 ? 1 : -1;
    return `M${l},${a}V${b + s * r}Q${l},${b} ${l + r},${b}H${l + bw - r}Q${l + bw},${b} ${l + bw},${b + s * r}V${a}Z`;
  };

  return (
    <div className="ap-chart" ref={box}>
      <svg height={height} viewBox={`0 0 ${w} ${height}`} role="img" tabIndex={0} aria-label={`${name}. Use the arrow keys to read values.`}
        onPointerMove={e => pick(e.clientX)} onPointerDown={e => pick(e.clientX)} onPointerLeave={() => setAt(null)} onBlur={() => setAt(null)}
        onKeyDown={e => {
          const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
          if (d) { e.preventDefault(); setAt(i => Math.max(0, Math.min(n - 1, (i ?? (d > 0 ? -1 : n)) + d))); }
        }}>
        {tk.map(t => (
          <g key={t}>
            <line x1={L} x2={w - R} y1={y(t)} y2={y(t)} stroke={t === 0 ? 'var(--hairline-strong)' : 'var(--hairline)'} />
            <text x={L - 8} y={y(t) + 4} textAnchor="end">{axis(t)}</text>
          </g>
        ))}
        {points.map((p, i) => ((n - 1 - i) % every === 0 && (
          <text key={i} x={x(i)} y={height - 6} textAnchor={kind === 'line' && i === n - 1 && n > 1 ? 'end' : kind === 'line' && i === 0 && n > 1 ? 'start' : 'middle'}>{p.label}</text>
        )))}
        {kind === 'column'
          ? points.map((p, i) => p.v !== 0 && (
            <path key={i} d={col(p.v, i)} fill={signed ? (p.v >= 0 ? 'var(--sage)' : 'var(--oxide)') : color} opacity={at === null || at === i ? 1 : 0.45} />
          ))
          : <>
            {n > 1 && <path d={`M${x(0)},${y(0)}${points.map((p, i) => `L${x(i)},${y(p.v)}`).join('')}L${x(n - 1)},${y(0)}Z`} fill={color} opacity={0.1} />}
            {n > 1 && <path d={points.map((p, i) => `${i ? 'L' : 'M'}${x(i)},${y(p.v)}`).join('')} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />}
            {n > 0 && <circle cx={x(at ?? n - 1)} cy={y(points[at ?? n - 1].v)} r={4.5} fill={color} stroke="var(--ink-0)" strokeWidth={2} />}
          </>}
      </svg>
      {at !== null && points[at] && (
        <div className="ap-tip" style={x(at) > w / 2 ? { right: w - x(at) + 12 } : { left: x(at) + 12 }}>
          <b>{points[at].text ?? fmt(points[at].v)}</b>{points[at].label}
        </div>
      )}
      <table style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clipPath: 'inset(50%)', display: 'block' }}>
        <caption>{name}</caption>
        <tbody>{points.map((p, i) => <tr key={i}><th scope="row">{p.label}</th><td>{p.text ?? fmt(p.v)}</td></tr>)}</tbody>
      </table>
    </div>
  );
}
