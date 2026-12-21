import { NextResponse } from 'next/server';
import { initDb } from '@/db/init';
import { getSessionInfo } from '@/lib/authz';
import { withdrawCustomerForEmail } from './service';

// Who is asking. Owners see every client; anyone else sees only the client
// record whose email matches their login. A client can never pass another
// customer id: it is ignored for non-owners.
export type Access =
  | { mode: 'owner'; actor: string }
  | { mode: 'client'; actor: string; customerId: string };

export async function resolveAccess(): Promise<Access | { error: NextResponse }> {
  const { user, isOwner } = await getSessionInfo();
  const email = user?.email?.toLowerCase();
  if (!user || !email) return { error: NextResponse.json({ error: 'Authentication required' }, { status: 401 }) };
  await initDb();
  if (isOwner) return { mode: 'owner', actor: email };
  const customerId = await withdrawCustomerForEmail(email);
  if (!customerId) return { error: NextResponse.json({ error: 'No managed account is linked to this login' }, { status: 404 }) };
  return { mode: 'client', actor: email, customerId };
}

/** Strip owner-only fields from a client's own view. */
export function clientSafe<T extends { customer: any; position: any }>(d: T): T {
  return {
    ...d,
    customer: { ...d.customer, notes: undefined, pauseReason: d.customer.pauseReason?.startsWith('ENFORCEMENT:') ? 'Weekly fee overdue' : d.customer.pauseReason ? 'Paused by AlphaEdge' : null },
    position: { ...d.position, lastError: undefined },
  };
}
