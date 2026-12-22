import { NextRequest, NextResponse } from 'next/server';
import { initDb } from '@/db/init';
import { requireOwner } from '@/lib/authz';
import { releaseLevel, RELEASABLE_LEVELS } from '@/lib/engine';

export const dynamic = 'force-dynamic';

// Owner-only: release ONE tier from its loss breaker, profit lock or spent
// quota. Other tiers, open positions and ledger history are untouched. The
// limits stay armed and are measured afresh from the release.
export async function POST(req: NextRequest) {
  try {
    const denied = await requireOwner();
    if (denied) return NextResponse.json({ error: denied }, { status: 403 });

    const { level } = await req.json().catch(() => ({}));
    if (!RELEASABLE_LEVELS.includes(level)) {
      return NextResponse.json({ error: `level must be one of ${RELEASABLE_LEVELS.join(', ')}` }, { status: 400 });
    }
    await initDb();
    const releasedAt = await releaseLevel(level);
    console.log(`Operator released level ${level} at ${new Date(releasedAt).toISOString()}`);
    return NextResponse.json({ success: true, level, releasedAt });
  } catch (error: any) {
    console.error('Level release error:', error);
    return NextResponse.json({ error: error.message || 'Internal server error' }, { status: 500 });
  }
}
