"use client";

import { useEffect, useRef, useState } from 'react';
import { DESK_COINS, FEED_COINS, parseAssetCtx, type AssetContext } from './instruments';

// Live marks straight from Hyperliquid's WebSocket (activeAssetCtx, pushed about
// once a second per coin). No server hop, no cache, no poll interval to lag by.
// If the socket goes quiet the hook falls back to the REST snapshot and keeps
// reconnecting, so a blocked socket degrades to a 2s poll instead of freezing.

const WS_URL = 'wss://api.hyperliquid.xyz/ws';
const FLUSH_MS = 200;         // coalesce the per-coin messages into one render
const QUIET_MS = 5_000;       // no push for this long = treat the stream as down
const FALLBACK_POLL_MS = 2_000;
const PING_MS = 30_000;       // Hyperliquid drops idle connections after 60s
const MAX_BACKOFF_MS = 15_000;

const KEY_BY_COIN: Record<string, string> =
  Object.fromEntries(Object.entries(FEED_COINS).map(([key, coin]) => [coin, key]));

export interface FeedSnapshot {
  prices: Record<string, number>;
  contexts: Record<string, AssetContext>;
  /** When each asset's mark was last received, ms. */
  seenAt: Record<string, number>;
  /** Oldest tape asset, so one stalled market cannot hide behind the others. */
  ts: number;
  streaming: boolean;
  error: string | null;
}

const EMPTY: FeedSnapshot = { prices: {}, contexts: {}, seenAt: {}, ts: 0, streaming: false, error: null };

export function useHyperliquidFeed(onUpdate?: (snap: FeedSnapshot) => void) {
  const [snap, setSnap] = useState<FeedSnapshot>(EMPTY);
  const [tickDir, setTickDir] = useState<Record<string, 'up' | 'down' | null>>({});
  const onUpdateRef = useRef(onUpdate);
  useEffect(() => { onUpdateRef.current = onUpdate; });

  useEffect(() => {
    let disposed = false;
    let ws: WebSocket | null = null;
    let lastPush = 0;
    let openedAt = 0;
    let attempts = 0;
    let polling = false;
    let error: string | null = null;
    let shown: Record<string, number> = {};
    let flushTimer: ReturnType<typeof setTimeout> | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let flashTimer: ReturnType<typeof setTimeout> | null = null;

    const contexts: Record<string, AssetContext> = {};
    const seenAt: Record<string, number> = {};

    const quiet = () => Date.now() - lastPush > QUIET_MS;

    function flush() {
      flushTimer = null;
      if (disposed) return;
      const prices = Object.fromEntries(Object.entries(contexts).map(([k, c]) => [k, c.mark]));
      const dirs: Record<string, 'up' | 'down'> = {};
      for (const [k, p] of Object.entries(prices)) {
        if (shown[k] !== undefined && p !== shown[k]) dirs[k] = p > shown[k] ? 'up' : 'down';
      }
      shown = prices;
      const next: FeedSnapshot = {
        prices,
        contexts: { ...contexts },
        seenAt: { ...seenAt },
        ts: Math.min(...Object.keys(DESK_COINS).map(k => seenAt[k] ?? 0)),
        streaming: !quiet(),
        error,
      };
      setSnap(next);
      onUpdateRef.current?.(next);
      if (Object.keys(dirs).length) {
        setTickDir(dirs);
        if (flashTimer) clearTimeout(flashTimer);
        flashTimer = setTimeout(() => setTickDir({}), 750);
      }
    }
    const scheduleFlush = () => { if (!flushTimer) flushTimer = setTimeout(flush, FLUSH_MS); };

    function scheduleReconnect() {
      if (disposed || retryTimer) return;
      const delay = Math.min(MAX_BACKOFF_MS, 1000 * 2 ** attempts++);
      retryTimer = setTimeout(() => { retryTimer = null; connect(); }, delay);
    }

    function connect() {
      if (disposed) return;
      // Detach before closing: a dead socket can take a minute to fire onclose.
      if (ws) { ws.onopen = ws.onmessage = ws.onclose = null; ws.close(); }
      let sock: WebSocket;
      try { sock = new WebSocket(WS_URL); } catch { scheduleReconnect(); return; }
      ws = sock;
      openedAt = Date.now();
      sock.onopen = () => {
        for (const coin of Object.values(FEED_COINS)) {
          sock.send(JSON.stringify({ method: 'subscribe', subscription: { type: 'activeAssetCtx', coin } }));
        }
      };
      sock.onmessage = (ev) => {
        let msg: any;
        try { msg = JSON.parse(ev.data); } catch { return; }
        if (msg?.channel !== 'activeAssetCtx') return;
        const key = KEY_BY_COIN[msg.data?.coin];
        const ctx = key ? parseAssetCtx(msg.data.ctx) : null;
        if (!ctx) return;
        contexts[key] = ctx;
        seenAt[key] = lastPush = Date.now();
        attempts = 0;
        error = null;
        scheduleFlush();
      };
      sock.onclose = () => { ws = null; scheduleReconnect(); };
    }

    async function pollSnapshot() {
      if (polling) return;
      polling = true;
      const askedAt = Date.now();
      try {
        const res = await fetch('/api/dashboard/prices', { cache: 'no-store', signal: AbortSignal.timeout(8_000) });
        const json = await res.json();
        if (disposed) return;
        if (!json?.success) throw new Error(json?.error || 'Feed returned no prices');
        for (const [k, ctx] of Object.entries(json.contexts as Record<string, AssetContext>)) {
          // Never let a slow snapshot overwrite a newer streamed mark.
          if ((seenAt[k] ?? 0) > askedAt) continue;
          contexts[k] = ctx;
          seenAt[k] = json.ts ? Math.min(json.ts, Date.now()) : askedAt;
        }
        error = null;
      } catch (err: any) {
        if (disposed) return;
        if (quiet()) error = err?.message || 'Hyperliquid feed unreachable';
      } finally {
        polling = false;
      }
      scheduleFlush();
    }

    const watchdog = setInterval(() => {
      if (!quiet()) return;
      pollSnapshot();
      if (ws && Date.now() - openedAt > QUIET_MS * 2) { attempts = Math.min(attempts, 3); connect(); }
    }, FALLBACK_POLL_MS);
    const ping = setInterval(() => {
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ method: 'ping' }));
    }, PING_MS);

    // Laptops wake with a socket that looks open but is dead.
    const onWake = () => {
      if (document.visibilityState !== 'visible' || !quiet()) return;
      pollSnapshot();
      attempts = 0;
      if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
      connect();
    };
    document.addEventListener('visibilitychange', onWake);
    window.addEventListener('online', onWake);

    connect();
    pollSnapshot(); // first paint does not wait for the socket handshake

    return () => {
      disposed = true;
      clearInterval(watchdog);
      clearInterval(ping);
      for (const t of [flushTimer, retryTimer, flashTimer]) if (t) clearTimeout(t);
      document.removeEventListener('visibilitychange', onWake);
      window.removeEventListener('online', onWake);
      if (ws) { ws.onopen = ws.onmessage = ws.onclose = null; ws.close(); }
    };
  }, []);

  return { ...snap, tickDir };
}
