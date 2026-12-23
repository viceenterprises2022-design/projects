// Heartbeats for scheduled jobs. A crashed or unscheduled cron writes no
// errors, it writes nothing, so the portal compares the last run with the
// expected interval instead of waiting for an error to appear.

import { db } from '@/db';
import { jobHealth } from '@/db/schema';
import { sql } from 'drizzle-orm';

export const JOBS = {
  'engine-tick': { label: 'Trading engine tick', everyMin: 1, lateAfterMin: 6 },
  'wallet-sync': { label: 'Client wallet sync', everyMin: 5, lateAfterMin: 16 },
  'withdraw-enforcement': { label: 'Fee payment check and enforcement', everyMin: 60, lateAfterMin: 130 },
  // Lateness is judged against the settlement cutoff in metrics.ts instead.
  'weekly-settlement': { label: 'Weekly settlement', everyMin: 10_080, lateAfterMin: 0 },
} as const;
export type JobId = keyof typeof JOBS;

/** Never throws: monitoring must not be able to break the job it monitors. */
export async function recordJob(job: JobId, startedAt: number, r: { ok: boolean; error?: string | null; detail?: string }) {
  try {
    const now = Date.now();
    const error = r.ok ? null : (r.error || 'Unknown error').slice(0, 500);
    await db.insert(jobHealth).values({
      job, lastRunAt: now, lastOkAt: r.ok ? now : null, lastErrorAt: r.ok ? null : now, lastError: error,
      lastDurationMs: now - startedAt, lastDetail: r.detail?.slice(0, 300) ?? null, runs: 1, failures: r.ok ? 0 : 1,
    }).onConflictDoUpdate({
      target: jobHealth.job,
      set: {
        lastRunAt: now, lastDurationMs: now - startedAt, lastDetail: r.detail?.slice(0, 300) ?? null,
        runs: sql`${jobHealth.runs} + 1`,
        ...(r.ok ? { lastOkAt: now } : { lastErrorAt: now, lastError: error, failures: sql`${jobHealth.failures} + 1` }),
      },
    });
  } catch (e) {
    console.error(`Job heartbeat ${job} not recorded:`, e);
  }
}

// The engine ticks on every viewer poll as well as on the cron. One heartbeat
// a minute per server instance is enough, and a failure is always recorded.
let lastTickBeat = 0;
export async function recordEngineTick(startedAt: number, errors: string[], detail: string) {
  if (!errors.length && Date.now() - lastTickBeat < 55_000) return;
  lastTickBeat = Date.now();
  await recordJob('engine-tick', startedAt, { ok: errors.length === 0, error: errors.join('; '), detail });
}
