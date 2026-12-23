import { NextRequest, NextResponse } from 'next/server';
import { initDb } from '@/db/init';
import { getSessionInfo } from '@/lib/authz';
import { runEnforcement, submitTrc20Payment } from '@/lib/withdraw/service';
import { withLock } from '@/lib/customers';
import { db } from '@/db';
import { feePayments } from '@/db/schema';
import { eq } from 'drizzle-orm';
import { recordJob } from '@/lib/admin/jobs';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

// Hourly: re-check TRC20 payments that were not confirmed yet, then pause
// clients whose weekly fee is past due, and resume those who have paid.
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  let ok = !!secret && req.headers.get('authorization') === `Bearer ${secret}`;
  if (!ok) ok = (await getSessionInfo()).isOwner;
  if (!ok) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const t0 = Date.now();
  try {
    await initDb();
    const pending = await db.select().from(feePayments).where(eq(feePayments.status, 'pending')).limit(50);
    const rechecked = [];
    for (const p of pending) {
      try { rechecked.push({ tx: p.txHash, ...(await submitTrc20Payment(p.customerId, p.txHash, 'cron', withLock)) }); }
      catch (e: any) { rechecked.push({ tx: p.txHash, status: 'error', reason: e.message }); }
    }
    const enforcement = await runEnforcement(Date.now());
    const failed = rechecked.filter(r => r.status === 'error');
    await recordJob('withdraw-enforcement', t0, {
      ok: !failed.length, error: failed[0]?.reason, detail: `${rechecked.length} pending payments checked, ${enforcement.length} clients changed`,
    });
    return NextResponse.json({ ok: true, rechecked, enforcement });
  } catch (e: any) {
    await recordJob('withdraw-enforcement', t0, { ok: false, error: e.message });
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}
