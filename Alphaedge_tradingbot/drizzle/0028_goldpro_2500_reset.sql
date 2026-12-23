-- Owner-requested restart (2026-12-23): Gold Pro's base moves from $10,000 to
-- $2,500 (LEVELS in src/lib/engine.ts) and every tier starts again from zero.
-- Trade history is kept; rows before started_at simply stop counting. The
-- marker is rounded UP to the next second so a trade settled in this same
-- second cannot leak into the new window.
UPDATE demo_account SET started_at = (CAST(strftime('%s','now') AS INTEGER) + 1) * 1000 WHERE id = 'demo';
--> statement-breakpoint
-- Void in-flight rounds: they were sized on the old equity.
UPDATE engine_rounds SET status = 'skipped', settled_at = CAST(strftime('%s','now') AS INTEGER) * 1000 WHERE status = 'open';
--> statement-breakpoint
-- Clear locks earned in the old window. Thresholds are unchanged and re-arm now.
UPDATE level_locks SET loss_locked_at = NULL, released_at = NULL, release_equity = NULL, profit_locked_at = NULL;
