-- Per-tier operator release. Restarts one tier's daily window (loss breaker,
-- profit lock, trade quota) from this moment. Ledger history is untouched.
ALTER TABLE `level_locks` ADD COLUMN `day_reset_at` integer;
--> statement-breakpoint
-- Owner-requested one-off (2026-12-22): release Level 1 and resume trading.
INSERT INTO `level_locks` (`level`, `day_reset_at`, `updated_at`)
VALUES (1, CAST(strftime('%s','now') AS INTEGER) * 1000, CAST(strftime('%s','now') AS INTEGER) * 1000)
ON CONFLICT(`level`) DO UPDATE SET
  `loss_locked_at` = NULL, `released_at` = NULL, `release_equity` = NULL, `profit_locked_at` = NULL,
  `day_reset_at` = excluded.`day_reset_at`, `updated_at` = excluded.`updated_at`;
