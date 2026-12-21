import { NextResponse } from 'next/server';
import { initDb } from '@/db/init';
import { getSessionInfo } from '@/lib/authz';
import { customerForLogin } from './service';

// Who is asking.
//   owner  -> every client (desk view).
//   client -> exactly ONE client record: the one linked to this login. A
//             client can never pass another customer id; it is ignored.
//   none   -> signed in, but no managed account exists for this login yet.
// Blocked accounts are refused outright.
export type Access =
  | { mode: 'owner'; actor: string }
  | { mode: 'client'; actor: string; customerId: string }
  | { mode: 'none'; actor: string };

export async function resolveAccess(): Promise<Access | { error: NextResponse }> {
  const { user, isOwner, role } = await getSessionInfo();
  const email = user?.email?.toLowerCase();
  if (!user || !email) return { error: NextResponse.json({ error: 'Authentication required' }, { status: 401 }) };
  if (role === 'blocked') return { error: NextResponse.json({ error: 'Access declined by the desk operator' }, { status: 403 }) };
  await initDb();
  if (isOwner) return { mode: 'owner', actor: email };
  const customerId = await customerForLogin(email);
  return customerId ? { mode: 'client', actor: email, customerId } : { mode: 'none', actor: email };
}

/** For routes that need a client account: turns 'none' into a 404. */
export function requireAccount(a: Access): NextResponse | null {
  return a.mode === 'none'
    ? NextResponse.json({ error: 'No managed account is linked to this login yet' }, { status: 404 })
    : null;
}

/** Strip owner-only fields from a client's own view. */
export function clientSafe<T extends { customer: any; position: any }>(d: T): T {
  return {
    ...d,
    customer: { ...d.customer, notes: undefined, pauseReason: d.customer.pauseReason?.startsWith('ENFORCEMENT:') ? 'Weekly fee overdue' : d.customer.pauseReason ? 'Paused by AlphaEdge' : null },
    position: { ...d.position, lastError: undefined },
  };
}
