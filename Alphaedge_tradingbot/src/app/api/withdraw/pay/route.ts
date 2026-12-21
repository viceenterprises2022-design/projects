import { NextRequest, NextResponse } from 'next/server';
import { fail } from '@/lib/api';
import { requireAccount, resolveAccess } from '@/lib/withdraw/access';
import { submitTrc20Payment } from '@/lib/withdraw/service';
import { getCustomer, withLock } from '@/lib/customers';

export const dynamic = 'force-dynamic';

// Submit (or re-check) a USDT TRC20 payment by transaction hash. The amount
// credited is read from TronGrid, never from the request.
export async function POST(req: NextRequest) {
  const a = await resolveAccess(); if ('error' in a) return a.error;
  const noAccount = requireAccount(a); if (noAccount) return noAccount;
  try {
    const b = await req.json();
    const customerId = a.mode === 'client' ? a.customerId : String(b.customerId || '');
    const c = await getCustomer(customerId);
    if (!c) return NextResponse.json({ error: 'Customer not found' }, { status: 404 });
    if (c.isDemo) throw new Error('Demo account: payments are simulated');
    return NextResponse.json(await submitTrc20Payment(customerId, b.txHash, a.actor, withLock));
  } catch (e) { return fail(e); }
}
