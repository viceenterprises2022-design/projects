// ---------------------------------------------------------------------------
// The single source of truth for which Hyperliquid market each desk symbol is.
//
// This mapping used to be copied into five files. Panel, candles, regime and
// engine must all read the same instrument or strikes stop matching the tape.
//
// XAU is xyz:GOLD, the gold perp on Hyperliquid's `xyz` builder dex. It used to
// be PAXG, a token perp that trades at its own price (about $19 under GOLD when
// this changed) and printed no trades in roughly 45% of minutes.
//
// ORDER ROUTING IS SEPARATE: resolveCoin() in hyperliquid-exchange.ts still
// sends gold orders to PAXG. Anything that prices an order must use
// EXECUTION_GOLD below, never the XAU tape.
// ---------------------------------------------------------------------------

export const DESK_COINS: Record<string, string> = {
  'BTC-PERP': 'BTC',
  'ETH-PERP': 'ETH',
  'XAU': 'xyz:GOLD',
};

/** Feed key for the instrument gold ORDERS route to. Not shown on the tape. */
export const EXECUTION_GOLD = 'PAXG';

export const FEED_COINS: Record<string, string> = {
  ...DESK_COINS,
  [EXECUTION_GOLD]: 'PAXG',
};

/**
 * Instrument a stored round was struck on. Rounds written before the feed_coin
 * column carry null, and at that time XAU meant PAXG. They must settle on PAXG:
 * settling a PAXG strike against GOLD would book the basis as a win or a loss.
 */
export function roundCoin(asset: string, feedCoin: string | null | undefined): string {
  if (feedCoin) return feedCoin;
  return asset === 'XAU' ? 'PAXG' : DESK_COINS[asset];
}

/** Builder-dex coins are "dex:NAME"; the main dex is the empty string. */
export function dexOf(coin: string): string {
  const i = coin.indexOf(':');
  return i === -1 ? '' : coin.slice(0, i);
}

export interface AssetContext {
  mark: number;
  prevDay: number;
  change24hPct: number;
  fundingRate: number;
  openInterest: number;
  dayVolumeUsd: number;
  oracle: number;
}

/** Parses a Hyperliquid asset context (REST and WebSocket share the shape). */
export function parseAssetCtx(ctx: any): AssetContext | null {
  const mark = parseFloat(ctx?.markPx);
  if (!Number.isFinite(mark) || mark <= 0) return null;
  const prevDay = parseFloat(ctx.prevDayPx);
  return {
    mark,
    prevDay,
    change24hPct: Number.isFinite(prevDay) && prevDay > 0 ? ((mark - prevDay) / prevDay) * 100 : 0,
    fundingRate: parseFloat(ctx.funding) || 0,
    openInterest: parseFloat(ctx.openInterest) || 0,
    dayVolumeUsd: parseFloat(ctx.dayNtlVlm) || 0,
    oracle: parseFloat(ctx.oraclePx) || mark,
  };
}
