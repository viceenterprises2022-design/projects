import { getSessionInfo } from '@/lib/authz';
import { redirect } from 'next/navigation';
import WithdrawClient from './WithdrawClient';
import '../demo/demo.css';

export const dynamic = 'force-dynamic';

// One page, two audiences:
//   owner  -> settlement desk: every client, onboarding with an agreed
//             profit share, invoices, payments, enforcement.
//   client -> their own weekly statement and the USDT TRC20 pay-in form.
export default async function WithdrawPage() {
  const { user } = await getSessionInfo();
  if (!user) redirect('/login');
  return <WithdrawClient />;
}
