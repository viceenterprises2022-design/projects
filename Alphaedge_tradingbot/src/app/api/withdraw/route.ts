import { NextRequest, NextResponse } from 'next/server';
import { fail } from '@/lib/api';
import { resolveAccess, clientSafe } from '@/lib/withdraw/access';
import { withdrawBook, withdrawDetail } from '@/lib/withdraw/service';
import { createCustomer } from '@/lib/customers';

export const dynamic = 'force-dynamic';

// GET  owner: the whole book, or ?customer=<id> for one client's statement.
//      client: their own statement only.
// POST owner: onboard a client with an agreed, per-client profit share.
export async function GET(req: NextRequest) {
  const a = await resolveAccess(); if ('error' in a) return a.error;
  try {
    if (a.mode === 'none') return NextResponse.json({ role: 'none', email: a.actor });
    if (a.mode === 'client') {
      const d = await withdrawDetail(a.customerId);
      return d ? NextResponse.json({ role: 'client', detail: clientSafe(d) }) : NextResponse.json({ error: 'Not found' }, { status: 404 });
    }
    const id = req.nextUrl.searchParams.get('customer');
    if (id) {
      const d = await withdrawDetail(id);
      return d ? NextResponse.json({ role: 'owner', detail: d }) : NextResponse.json({ error: 'Customer not found' }, { status: 404 });
    }
    return NextResponse.json({ role: 'owner', book: await withdrawBook() });
  } catch (e) { return fail(e, 500); }
}

export async function POST(req: NextRequest) {
  const a = await resolveAccess(); if ('error' in a) return a.error;
  if (a.mode !== 'owner') return NextResponse.json({ error: 'Owner access required' }, { status: 403 });
  try {
    const body = await req.json();
    const c = await createCustomer(body, a.actor);
    return NextResponse.json({ customerId: c.id }, { status: 201 });
  } catch (e) { return fail(e); }
}
