import { NextRequest, NextResponse } from 'next/server';
import { initDb } from '@/db/init';
import { getSessionInfo } from '@/lib/authz';
import { runEnforcement, runWeekly } from '@/lib/withdraw/service';
import { syncCustomer, withLock } from '@/lib/customers';
import { recordJob } from '@/lib/admin/jobs';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

// Thursday 19:00 UTC = Friday 00:30 IST (vercel.json). Idempotent per client
// and week: a re-run returns the stored status instead of billing twice.
// Auth: Vercel cron bearer, or a signed-in owner triggering it by hand.
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  let ok = !!secret && req.headers.get('authorization') === `Bearer ${secret}`;
  if (!ok) ok = (await getSessionInfo()).isOwner;
  if (!ok) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const t0 = Date.now();
  try {
    await initDb();
    const now = Date.now();
    const results = await runWeekly(now, { sync: syncCustomer, withLock });
    const enforcement = await runEnforcement(now);
    const failed = results.filter(r => r.status === 'ERROR' || r.status === 'SYNC_FAILED');
    await recordJob('weekly-settlement', t0, {
      ok: !failed.length, error: failed[0]?.error ?? failed[0]?.status, detail: `${results.length} clients, ${failed.length} failed`,
    });
    return NextResponse.json({ ok: true, results, enforcement });
  } catch (e: any) {
    await recordJob('weekly-settlement', t0, { ok: false, error: e.message });
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}
