import { NextRequest, NextResponse } from 'next/server';
import { fail } from '@/lib/api';
import { resolveAccess } from '@/lib/withdraw/access';
import { recordManualPayment, settleCustomerWeek, waiveFee, withdrawDetail } from '@/lib/withdraw/service';
import { syncCustomer, updateCustomer, withLock, getCustomer } from '@/lib/customers';
import { toMicro } from '@/lib/withdraw/engine';
import { db } from '@/db';
import { customers } from '@/db/schema';
import { eq } from 'drizzle-orm';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Owner actions on one client. Every action is audited by the service layer
// or by updateCustomer's rate-change history.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const a = await resolveAccess(); if ('error' in a) return a.error;
  if (a.mode !== 'owner') return NextResponse.json({ error: 'Owner access required' }, { status: 403 });
  try {
    const { id } = await params;
    const c = await getCustomer(id);
    if (!c) return NextResponse.json({ error: 'Customer not found' }, { status: 404 });
    const b = await req.json();
    const demoBlocked = new Set(['sync', 'settle_now', 'manual_payment', 'waive']);
    if (c.isDemo && demoBlocked.has(b.action)) throw new Error('Demo account: money actions are disabled');
    switch (b.action) {
      case 'set_pct': await updateCustomer(id, { profitSharePct: b.pct }, a.actor); break;
      case 'set_min_fee':
        await db.update(customers).set({ minFeeMicro: toMicro(b.minFee ?? 0) }).where(eq(customers.id, id)); break;
      case 'pause':
        await updateCustomer(id, { status: 'paused' }, a.actor);
        await db.update(customers).set({ pauseReason: `OWNER: ${String(b.note || 'paused by owner').slice(0, 200)}` }).where(eq(customers.id, id));
        break;
      case 'resume':
        await updateCustomer(id, { status: 'active' }, a.actor);
        await db.update(customers).set({ pauseReason: null }).where(eq(customers.id, id));
        break;
      case 'sync': await syncCustomer(id); break;
      case 'settle_now': await settleCustomerWeek(id, Date.now(), { sync: syncCustomer, withLock }); break;
      case 'manual_payment': await recordManualPayment(id, b.amount, b.ref, b.note, a.actor, withLock); break;
      case 'waive': await waiveFee(id, b.amount, b.note, a.actor, withLock); break;
      default: throw new Error('Unknown action');
    }
    return NextResponse.json({ ok: true, detail: await withdrawDetail(id) });
  } catch (e) { return fail(e); }
}
