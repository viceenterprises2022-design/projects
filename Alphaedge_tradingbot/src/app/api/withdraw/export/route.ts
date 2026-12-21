import { NextRequest, NextResponse } from 'next/server';
import { requireAccount, resolveAccess } from '@/lib/withdraw/access';
import { withdrawDetail } from '@/lib/withdraw/service';

export const dynamic = 'force-dynamic';

const cell = (v: unknown) => {
  const s = v === null || v === undefined ? '' : String(v);
  const safe = /^[=+\-@]/.test(s) && !/^-?\d/.test(s) ? `'${s}` : s; // no spreadsheet formula injection
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};
const iso = (ms: number | null) => (ms ? new Date(ms).toISOString() : '');

export async function GET(req: NextRequest) {
  const a = await resolveAccess(); if ('error' in a) return a.error;
  const noAccount = requireAccount(a); if (noAccount) return noAccount;
  const id = a.mode === 'client' ? a.customerId : req.nextUrl.searchParams.get('customer');
  if (!id) return NextResponse.json({ error: 'customer is required' }, { status: 400 });
  const d = await withdrawDetail(id);
  if (!d) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const head = ['week_start_utc', 'week_end_utc', 'status', 'profit_share_pct', 'balance_usdt', 'capital_usdt', 'profit_usdt',
    'weekly_fee_usdt', 'withdrawal_fee_usdt', 'carried_usdt', 'invoiced_usdt', 'paid_usdt', 'waived_usdt', 'due_usdt', 'due_by_utc'];
  const lines = [head.join(',')].concat(d.settlements.map(s => [
    iso(s.periodStart), iso(s.periodEnd), s.status, s.pct, s.balance, s.capital, s.profit, s.cutoffFee, s.withdrawalFee,
    s.carried, s.fee, s.paid, s.waived, s.due, iso(s.dueAt),
  ].map(cell).join(',')));
  return new NextResponse(lines.join('\n'), {
    headers: {
      'content-type': 'text/csv; charset=utf-8', 'cache-control': 'no-store',
      'content-disposition': `attachment; filename="alphaedge-withdraw-${d.customer.name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.csv"`,
    },
  });
}
