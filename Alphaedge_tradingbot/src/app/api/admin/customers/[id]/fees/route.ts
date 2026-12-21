import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

// Retired: the float fee model is replaced by the weekly withdraw system.
// Payments and waivers go through POST /api/withdraw/[id] so they settle
// invoices and land in the append-only ledger.
export async function POST() {
  return NextResponse.json({ error: 'Moved: use /withdraw (POST /api/withdraw/[id])' }, { status: 410 });
}
