// USDT TRC20 payment verification against TronGrid (read-only).
//
// A client pays the weekly fee from any Tron wallet to the AlphaEdge treasury
// and submits the transaction hash. We accept it only if TronGrid shows a
// CONFIRMED Transfer of the official USDT contract, to the treasury, with
// this exact transaction id. The amount credited is what the chain says, not
// what the client typed.

import { isTronAddress } from './engine';

/** Tether's USDT contract on Tron mainnet. */
export const USDT_TRC20_CONTRACT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';

export function treasuryAddress(): string | null {
  const a = process.env.ALPHAEDGE_TREASURY_TRC20?.trim();
  return a && isTronAddress(a) ? a : null;
}

export type TronTransfer = {
  txHash: string;
  from: string;
  to: string;
  amountMicro: number;
  timestamp: number;
};

export type VerifyResult =
  | { ok: true; transfer: TronTransfer }
  | { ok: false; retryable: boolean; reason: string };

const BASE = () => process.env.TRONGRID_BASE_URL || 'https://api.trongrid.io';

/**
 * Look the transaction up in the treasury's confirmed incoming USDT transfers.
 * Searching the treasury's own history (not the bare tx) is deliberate: it
 * proves recipient and token in one query and cannot be fooled by a tx that
 * merely mentions the treasury in calldata.
 */
export async function verifyUsdtTransfer(txHash: string, sinceMs: number): Promise<VerifyResult> {
  const treasury = treasuryAddress();
  if (!treasury) return { ok: false, retryable: true, reason: 'Treasury TRC20 address is not configured' };
  const want = txHash.trim().toLowerCase();
  const headers: Record<string, string> = { accept: 'application/json' };
  if (process.env.TRONGRID_API_KEY) headers['TRON-PRO-API-KEY'] = process.env.TRONGRID_API_KEY;

  let fingerprint: string | undefined;
  for (let page = 0; page < 10; page++) {
    const q = new URLSearchParams({
      only_confirmed: 'true', only_to: 'true', limit: '200',
      contract_address: USDT_TRC20_CONTRACT, min_timestamp: String(Math.max(0, sinceMs)),
    });
    if (fingerprint) q.set('fingerprint', fingerprint);
    let res: Response;
    try {
      res = await fetch(`${BASE()}/v1/accounts/${treasury}/transactions/trc20?${q}`, {
        headers, signal: AbortSignal.timeout(8_000), cache: 'no-store',
      });
    } catch (e: any) {
      return { ok: false, retryable: true, reason: `TronGrid unreachable: ${e?.message || e}` };
    }
    if (!res.ok) return { ok: false, retryable: true, reason: `TronGrid HTTP ${res.status}` };
    const body: any = await res.json().catch(() => null);
    const rows: any[] = Array.isArray(body?.data) ? body.data : [];
    for (const r of rows) {
      if (String(r.transaction_id).toLowerCase() !== want) continue;
      if (r.type !== 'Transfer') return { ok: false, retryable: false, reason: 'Transaction is not a token transfer' };
      if (r.token_info?.address !== USDT_TRC20_CONTRACT) return { ok: false, retryable: false, reason: 'Token is not USDT (TRC20)' };
      if (r.to !== treasury) return { ok: false, retryable: false, reason: 'Recipient is not the AlphaEdge treasury' };
      const decimals = Number(r.token_info?.decimals ?? 6);
      if (decimals !== 6) return { ok: false, retryable: false, reason: `Unexpected token decimals ${decimals}` };
      const amountMicro = Number(r.value);
      if (!Number.isSafeInteger(amountMicro) || amountMicro <= 0) return { ok: false, retryable: false, reason: 'Invalid transfer amount' };
      return { ok: true, transfer: { txHash: want, from: String(r.from), to: String(r.to), amountMicro, timestamp: Number(r.block_timestamp) } };
    }
    fingerprint = body?.meta?.fingerprint;
    if (!fingerprint) break;
  }
  // Not found yet: either unconfirmed (~1 min on Tron) or wrong hash/recipient.
  return { ok: false, retryable: true, reason: 'Not found among confirmed USDT transfers to the treasury yet' };
}
