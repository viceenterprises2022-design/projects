import { NextRequest, NextResponse } from 'next/server';
import { ownerOrError } from '@/lib/api';
import { portalSnapshot, type Scope, type Snapshot } from '@/lib/admin/metrics';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

// Several open tabs or owners share one computation per half minute.
const TTL_MS = 30_000;
const cache = new Map<Scope, { at: number; body: Promise<Snapshot> }>();

export async function GET(req: NextRequest) {
  try {
    const g = await ownerOrError();
    if ('error' in g) return g.error;
    const scope: Scope = req.nextUrl.searchParams.get('scope') === 'demo' ? 'demo' : 'live';
    let hit = cache.get(scope);
    if (!hit || Date.now() - hit.at > TTL_MS) {
      hit = { at: Date.now(), body: portalSnapshot(scope) };
      cache.set(scope, hit);
      hit.body.catch(() => cache.delete(scope)); // never serve a failure from cache
    }
    return NextResponse.json(await hit.body, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (e) {
    console.error('Admin portal error:', e);
    const cause = e instanceof Error && e.cause instanceof Error ? e.cause.message : '';
    const blocked = cause.includes('BLOCKED');
    return NextResponse.json({
      error: blocked ? 'Turso is blocking reads on this database. The plan\'s read quota is probably used up: check Usage in the Turso dashboard.'
        : 'The portal could not load its data. Check the function logs in Vercel.',
    }, { status: 503 });
  }
}
