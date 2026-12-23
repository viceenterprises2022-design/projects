import { NextRequest, NextResponse } from 'next/server';
import { initDb } from '@/db/init';
import { getSessionInfo } from '@/lib/authz';
import { runEnforcement, runWeekly } from '@/lib/withdraw/service';
import { syncCustomer, withLock } from '@/lib/customers';
import { cutoffJustPassed } from '@/lib/withdraw/engine';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

// Friday 00:30 UTC, plus Thursday 19:00 UTC for the last IST cycle on
// 2026-12-24 (vercel.json, see withdraw/engine.ts). Idempotent per client
// and week: a re-run returns the stored status instead of billing twice.
// Auth: Vercel cron bearer, or a signed-in owner triggering it by hand.
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  const isCron = !!secret && req.headers.get('authorization') === `Bearer ${secret}`;
  let ok = isCron;
  if (!ok) ok = (await getSessionInfo()).isOwner;
  if (!ok) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  try {
    const now = Date.now();
    if (isCron && !cutoffJustPassed(now)) return NextResponse.json({ ok: true, skipped: 'no cutoff in the last 2 hours' });
    await initDb();
    const results = await runWeekly(now, { sync: syncCustomer, withLock });
    const enforcement = await runEnforcement(now);
    return NextResponse.json({ ok: true, results, enforcement });
  } catch (e: any) {
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}
