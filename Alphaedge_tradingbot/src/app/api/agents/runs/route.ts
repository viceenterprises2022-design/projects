import { createHash, timingSafeEqual } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { initDb } from '@/db/init';
import { recordAgentRun } from '@/lib/admin/telemetry';

export const dynamic = 'force-dynamic';

const sha = (s: string) => createHash('sha256').update(s).digest();

// AI agents report each run here (docs/ADMIN_PORTAL.md). Write-only: the key
// can add runs, it cannot read anything back.
export async function POST(req: NextRequest) {
  const key = process.env.AGENT_INGEST_KEY;
  if (!key || key.length < 24) return NextResponse.json({ error: 'AGENT_INGEST_KEY is not configured (24+ characters)' }, { status: 503 });
  const auth = req.headers.get('authorization') ?? '';
  if (!timingSafeEqual(sha(auth), sha(`Bearer ${key}`))) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const text = await req.text();
  if (text.length > 16_384) return NextResponse.json({ error: 'Body too large' }, { status: 413 });
  let body: unknown;
  try { body = JSON.parse(text); } catch { return NextResponse.json({ error: 'Body must be JSON' }, { status: 400 }); }
  try {
    await initDb();
  } catch {
    return NextResponse.json({ error: 'Database unavailable, retry later' }, { status: 503 });
  }
  try {
    return NextResponse.json({ ok: true, ...(await recordAgentRun(body)) });
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'Invalid run';
    // Drizzle wraps SQL failures as "Failed query: ..."; do not echo those out.
    if (msg.startsWith('Failed query') || msg.includes('SQL')) {
      console.error('Agent run not stored:', e);
      return NextResponse.json({ error: 'Database error, retry later' }, { status: 503 });
    }
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}
