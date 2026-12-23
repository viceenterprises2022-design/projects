// AI agent telemetry: validation, pricing and storage of agent runs.
// Used by POST /api/agents/runs (agents outside this app) and callable
// directly from server code in this app.

import { db } from '@/db';
import { agentRuns, agents } from '@/db/schema';
import { istDay } from '@/lib/analytics';
import { and, eq, sql } from 'drizzle-orm';

// USD per million tokens, from platform.claude.com/docs pricing (checked
// 2026-12-23). A model not listed here is stored with a null cost and shown as
// "unpriced" rather than guessed; the caller can always send costUsd itself.
type Price = { input: number; output: number; cacheRead: number; cacheWrite: number };
const PRICES: Record<string, Price> = {
  'claude-fable-5-2': { input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10 },
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
};
const HAIKU_SHORT: Price = { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 };
const HAIKU_LONG: Price = { input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite: 0.625 };

// cacheWrite is the 5-minute cache; the 1-hour cache costs twice the input rate.
type Tokens = { input: number; output: number; cacheRead: number; cacheWrite: number; cacheWrite1h: number };

/** Cost in micro-USD, or null when the model has no known price. */
export function costMicro(model: string, t: Tokens): number | null {
  // USD per million tokens is exactly micro-USD per token.
  const p = model === 'claude-haiku-5-5'
    ? (t.input + t.cacheRead + t.cacheWrite + t.cacheWrite1h > 100_000 ? HAIKU_LONG : HAIKU_SHORT)
    : PRICES[model];
  if (!p) return null;
  return Math.round(t.input * p.input + t.output * p.output + t.cacheRead * p.cacheRead + t.cacheWrite * p.cacheWrite + t.cacheWrite1h * p.input * 2);
}

const MAX_TOKENS = 1_000_000_000;
const str = (v: unknown, what: string, max: number): string | null => {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string') throw new Error(`${what} must be a string`);
  return v.trim().slice(0, max) || null;
};
// Identifiers are refused when too long, never cut: two long ids that share a
// prefix would otherwise become one, and the second run would be lost.
const ident = (v: unknown, what: string, max: number): string => {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s) throw new Error(`${what} is required`);
  if (s.length > max) throw new Error(`${what} must be at most ${max} characters`);
  return s;
};
const count = (v: unknown, what: string, max = MAX_TOKENS): number => {
  if (v === undefined || v === null) return 0;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > max) throw new Error(`${what} must be a whole number from 0 to ${max}`);
  return v;
};
const optCount = (v: unknown, what: string): number | null => (v === undefined || v === null ? null : count(v, what));

export type AgentRunInput = {
  runId: string; agentId: string; model: string; status: 'ok' | 'error';
  startedAt?: number; durationMs?: number;
  inputTokens?: number; outputTokens?: number; cacheReadTokens?: number; cacheWriteTokens?: number; cacheWrite1hTokens?: number;
  costUsd?: number; error?: string;
  agent?: { name?: string; purpose?: string; expectedEveryMin?: number; dailyTokenBudget?: number };
};

export function parseRun(raw: unknown, now: number) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Body must be a JSON object');
  const r = raw as Record<string, unknown>;
  const agentId = ident(r.agentId, 'agentId', 64);
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(agentId)) throw new Error('agentId may use letters, digits, dot, dash and underscore only');
  const model = ident(r.model, 'model', 80);
  const id = ident(r.runId, 'runId', 128);
  if (r.status !== 'ok' && r.status !== 'error') throw new Error("status must be 'ok' or 'error'");
  const startedAt = r.startedAt === undefined ? now : r.startedAt;
  // A wrong clock or a seconds-for-milliseconds mix-up would file the run on
  // the wrong day, where nobody would look for it. Refuse it instead.
  if (typeof startedAt !== 'number' || !Number.isInteger(startedAt) || startedAt > now + 300_000 || startedAt < now - 31 * 86_400_000) {
    throw new Error('startedAt must be epoch milliseconds within the last 31 days');
  }
  const t: Tokens = {
    input: count(r.inputTokens, 'inputTokens'), output: count(r.outputTokens, 'outputTokens'),
    cacheRead: count(r.cacheReadTokens, 'cacheReadTokens'), cacheWrite: count(r.cacheWriteTokens, 'cacheWriteTokens'),
    cacheWrite1h: count(r.cacheWrite1hTokens, 'cacheWrite1hTokens'),
  };
  let cost = costMicro(model, t);
  if (r.costUsd !== undefined && r.costUsd !== null) {
    if (typeof r.costUsd !== 'number' || !Number.isFinite(r.costUsd) || r.costUsd < 0 || r.costUsd > 1_000_000) throw new Error('costUsd must be a non-negative number');
    cost = Math.round(r.costUsd * 1_000_000);
  }
  const a = (r.agent && typeof r.agent === 'object' ? r.agent : {}) as Record<string, unknown>;
  return {
    run: {
      id: `${agentId}:${id}`, agentId, day: istDay(startedAt), model, status: r.status as 'ok' | 'error', startedAt,
      durationMs: count(r.durationMs, 'durationMs', 7 * 86_400_000),
      inputTokens: t.input, outputTokens: t.output, cacheReadTokens: t.cacheRead, cacheWriteTokens: t.cacheWrite + t.cacheWrite1h,
      costMicro: cost, error: r.status === 'error' ? (str(r.error, 'error', 500) ?? 'No reason given') : null, createdAt: now,
    },
    agent: {
      name: str(a.name, 'agent.name', 80), purpose: str(a.purpose, 'agent.purpose', 240),
      expectedEveryMin: optCount(a.expectedEveryMin, 'agent.expectedEveryMin'),
      dailyTokenBudget: optCount(a.dailyTokenBudget, 'agent.dailyTokenBudget'),
    },
  };
}

/** Store one run. Returns duplicate = true when this runId was already recorded. */
export async function recordAgentRun(input: AgentRunInput | unknown, now = Date.now()) {
  const { run, agent } = parseRun(input, now);
  const newer = sql`excluded.last_run_at >= coalesce(${agents.lastRunAt}, 0)`;
  const [inserted] = await db.batch([
    db.insert(agentRuns).values(run).onConflictDoNothing().returning({ id: agentRuns.id }),
    // Only a run stored by THIS call may touch the registry, so a repeated
    // report changes nothing. Same transaction as the insert above.
    db.insert(agents).select(db.select({
      id: agentRuns.agentId, name: sql<string>`${agent.name ?? run.agentId}`.as('name'), purpose: sql<string | null>`${agent.purpose}`.as('purpose'),
      expectedEveryMin: sql<number | null>`${agent.expectedEveryMin}`.as('expected_every_min'),
      dailyTokenBudget: sql<number | null>`${agent.dailyTokenBudget}`.as('daily_token_budget'),
      lastRunAt: agentRuns.startedAt, lastStatus: agentRuns.status, lastError: agentRuns.error,
      createdAt: agentRuns.createdAt, updatedAt: sql<number>`${agentRuns.createdAt}`.as('updated_at'),
    }).from(agentRuns).where(and(eq(agentRuns.id, run.id), eq(agentRuns.createdAt, now)))).onConflictDoUpdate({
      target: agents.id,
      set: {
        // Omitted settings keep their stored value; late reports never roll the
        // "last run" fields backwards.
        name: agent.name ?? sql`${agents.name}`,
        purpose: agent.purpose ?? sql`${agents.purpose}`,
        expectedEveryMin: agent.expectedEveryMin ?? sql`${agents.expectedEveryMin}`,
        dailyTokenBudget: agent.dailyTokenBudget ?? sql`${agents.dailyTokenBudget}`,
        lastStatus: sql`case when ${newer} then excluded.last_status else ${agents.lastStatus} end`,
        lastError: sql`case when ${newer} then excluded.last_error else ${agents.lastError} end`,
        lastRunAt: sql`max(coalesce(${agents.lastRunAt}, 0), excluded.last_run_at)`,
        updatedAt: now,
      },
    }),
  ]);
  return { id: run.id, duplicate: inserted.length === 0, costUsd: run.costMicro === null ? null : run.costMicro / 1_000_000 };
}
