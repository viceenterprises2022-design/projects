import { NextRequest, NextResponse } from 'next/server';
import { initDb } from '@/db/init';
import { getSessionInfo } from '@/lib/authz';
import { runEnforcement, runWeekly } from '@/lib/withdraw/service';
import { syncCustomer, withLock } from '@/lib/customers';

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
  try {
    await initDb();
    const now = Date.now();
    const results = await runWeekly(now, { sync: syncCustomer, withLock });
    const enforcement = await runEnforcement(now);
    return NextResponse.json({ ok: true, results, enforcement });
  } catch (e: any) {
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}
