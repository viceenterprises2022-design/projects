// Money and number formatting shared by every dashboard screen.
// Compact notation keeps tiles from overflowing; pages show the exact figure
// on hover via `title`.

export const fmtUsd = (n: number) =>
  `$${Math.abs(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const fmtSigned = (n: number) => `${n >= 0 ? '+' : '−'}${fmtUsd(n)}`;

const compact = (abs: number) => {
  if (abs >= 1e9) return `${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e5) return `${(abs / 1e3).toFixed(1)}K`;
  return abs.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
};
export const fmtUsdC = (n: number) => `$${compact(Math.abs(n))}`;
export const fmtSignedC = (n: number) => `${n >= 0 ? '+' : '−'}${fmtUsdC(n)}`;
export const fmtPctC = (n: number, signed = false) => {
  const a = Math.abs(n);
  const body = a >= 1e4 ? `${compact(a).replace(/\.00(?=[KMB])/, '')}%` : `${a.toFixed(2)}%`;
  return signed ? `${n >= 0 ? '+' : '−'}${body}` : body;
};
export const pct = (n: number) => `${n.toFixed(1)}%`;
export const int = (n: number) => n.toLocaleString();
export const fmtPf = (pf: number | null) => pf === null ? '∞' : pf.toFixed(2);
export const pfOk = (pf: number | null) => pf === null || pf >= 1;

// Every timestamp on the platform is UTC. Use these helpers, never the
// toLocale*String family without a timeZone: that renders in the viewer's own
// zone, so the same trade showed 17:20 on one page and 22:50 on another.
const iso = (ms: number) => Number.isFinite(ms) ? new Date(ms).toISOString().replace('T', ' ') : null;
/** 2026-12-23 17:20:00, for columns whose header already says (UTC). */
export const utcStamp = (ms: number) => iso(ms)?.slice(0, 19) ?? '—';
/** 17:20:00 */
export const utcClock = (ms: number) => iso(ms)?.slice(11, 19) ?? '—';
/** 2026-12-23 */
export const utcDay = (ms: number) => iso(ms)?.slice(0, 10) ?? '—';
/** 2026-12-23 17:20 UTC */
export const fmtTime = (ms: number) => { const s = iso(ms); return s ? `${s.slice(0, 16)} UTC` : '—'; };
export const shortAddr = (a: string) => a ? `${a.slice(0, 6)}…${a.slice(-4)}` : '';
