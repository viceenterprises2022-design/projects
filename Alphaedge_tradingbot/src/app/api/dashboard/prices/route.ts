import { NextResponse } from 'next/server';
import { FEED_COINS, dexOf, parseAssetCtx, type AssetContext } from '@/lib/instruments';

export const dynamic = 'force-dynamic';

// REST snapshot of the same marks the browser streams from Hyperliquid.
// Clients use it only while their WebSocket is down (see use-hyperliquid-feed).

async function fetchDex(dex: string): Promise<Map<string, any>> {
  const res = await fetch('https://api.hyperliquid.xyz/info', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(dex ? { type: 'metaAndAssetCtxs', dex } : { type: 'metaAndAssetCtxs' }),
    cache: 'no-store',
  });
  if (!res.ok) throw new Error(`Hyperliquid API returned status code ${res.status}`);
  const payload = await res.json();
  if (!Array.isArray(payload) || payload.length < 2) {
    throw new Error('Invalid metaAndAssetCtxs response from Hyperliquid');
  }
  const [meta, ctxs] = payload;
  const byCoin = new Map<string, any>();
  (meta?.universe || []).forEach((u: { name: string }, i: number) => byCoin.set(u.name, ctxs[i]));
  return byCoin;
}

export async function GET() {
  // Each dex is independent: an outage on the gold dex must not blank BTC/ETH.
  const dexes = [...new Set(Object.values(FEED_COINS).map(dexOf))];
  const results = await Promise.allSettled(dexes.map(fetchDex));

  const prices: Record<string, number> = {};
  const contexts: Record<string, AssetContext> = {};
  const errors: string[] = [];
  results.forEach((r, i) => {
    if (r.status === 'rejected') errors.push(`${dexes[i] || 'main'} dex: ${r.reason?.message || r.reason}`);
  });

  for (const [label, coin] of Object.entries(FEED_COINS)) {
    const r = results[dexes.indexOf(dexOf(coin))];
    if (r.status !== 'fulfilled') continue;
    const ctx = parseAssetCtx(r.value.get(coin));
    if (!ctx) { errors.push(`No valid mark for ${coin}`); continue; }
    prices[label] = ctx.mark;
    contexts[label] = ctx;
  }

  if (errors.length) console.error('Hyperliquid price snapshot incomplete:', errors.join('; '));
  if (Object.keys(prices).length === 0) {
    return NextResponse.json({ success: false, error: errors[0] || 'Failed to fetch prices from Hyperliquid' }, { status: 500 });
  }
  return NextResponse.json({
    success: true, prices, contexts, errors,
    source: 'hyperliquid:metaAndAssetCtxs',
    ts: Date.now(),
  });
}
