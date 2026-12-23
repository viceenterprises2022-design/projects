-- Admin portal (/admin): AI agent telemetry, job heartbeats and
-- a closed-day trade rollup. Additive: no existing table is altered.
CREATE TABLE IF NOT EXISTS `agents` (
  `id` text PRIMARY KEY NOT NULL,
  `name` text NOT NULL,
  `purpose` text,
  `expected_every_min` integer,
  `daily_token_budget` integer,
  `last_run_at` integer,
  `last_status` text,
  `last_error` text,
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `agent_runs` (
  `id` text PRIMARY KEY NOT NULL,
  `agent_id` text NOT NULL,
  `day` text NOT NULL,
  `model` text NOT NULL,
  `status` text NOT NULL CHECK (`status` IN ('ok', 'error')),
  `started_at` integer NOT NULL,
  `duration_ms` integer DEFAULT 0 NOT NULL CHECK (`duration_ms` >= 0),
  `input_tokens` integer DEFAULT 0 NOT NULL CHECK (`input_tokens` >= 0),
  `output_tokens` integer DEFAULT 0 NOT NULL CHECK (`output_tokens` >= 0),
  `cache_read_tokens` integer DEFAULT 0 NOT NULL CHECK (`cache_read_tokens` >= 0),
  `cache_write_tokens` integer DEFAULT 0 NOT NULL CHECK (`cache_write_tokens` >= 0),
  `cost_micro` integer,
  `error` text,
  `created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_agent_runs_started` ON `agent_runs` (`started_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `agent_daily` (
  `day` text NOT NULL,
  `agent_id` text NOT NULL,
  `model` text NOT NULL,
  `runs` integer DEFAULT 0 NOT NULL,
  `errors` integer DEFAULT 0 NOT NULL,
  `duration_ms` integer DEFAULT 0 NOT NULL,
  `max_duration_ms` integer DEFAULT 0 NOT NULL,
  `input_tokens` integer DEFAULT 0 NOT NULL,
  `output_tokens` integer DEFAULT 0 NOT NULL,
  `cache_read_tokens` integer DEFAULT 0 NOT NULL,
  `cache_write_tokens` integer DEFAULT 0 NOT NULL,
  `cost_micro` integer DEFAULT 0 NOT NULL,
  `unpriced_runs` integer DEFAULT 0 NOT NULL,
  PRIMARY KEY (`day`, `agent_id`, `model`)
);
--> statement-breakpoint
-- The rollup is maintained by the database, in the same transaction as the
-- run. A retried report hits ON CONFLICT DO NOTHING on agent_runs, inserts no
-- row, fires no trigger, and so can never count tokens twice.
CREATE TRIGGER IF NOT EXISTS `trg_agent_runs_rollup` AFTER INSERT ON `agent_runs`
BEGIN
  INSERT INTO `agent_daily` (`day`, `agent_id`, `model`, `runs`, `errors`, `duration_ms`, `max_duration_ms`,
    `input_tokens`, `output_tokens`, `cache_read_tokens`, `cache_write_tokens`, `cost_micro`, `unpriced_runs`)
  VALUES (NEW.`day`, NEW.`agent_id`, NEW.`model`, 1, NEW.`status` = 'error', NEW.`duration_ms`, NEW.`duration_ms`,
    NEW.`input_tokens`, NEW.`output_tokens`, NEW.`cache_read_tokens`, NEW.`cache_write_tokens`,
    coalesce(NEW.`cost_micro`, 0), NEW.`cost_micro` IS NULL)
  ON CONFLICT (`day`, `agent_id`, `model`) DO UPDATE SET
    `runs` = `runs` + 1,
    `errors` = `errors` + excluded.`errors`,
    `duration_ms` = `duration_ms` + excluded.`duration_ms`,
    `max_duration_ms` = max(`max_duration_ms`, excluded.`max_duration_ms`),
    `input_tokens` = `input_tokens` + excluded.`input_tokens`,
    `output_tokens` = `output_tokens` + excluded.`output_tokens`,
    `cache_read_tokens` = `cache_read_tokens` + excluded.`cache_read_tokens`,
    `cache_write_tokens` = `cache_write_tokens` + excluded.`cache_write_tokens`,
    `cost_micro` = `cost_micro` + excluded.`cost_micro`,
    `unpriced_runs` = `unpriced_runs` + excluded.`unpriced_runs`;
END;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `job_health` (
  `job` text PRIMARY KEY NOT NULL,
  `last_run_at` integer NOT NULL,
  `last_ok_at` integer,
  `last_error_at` integer,
  `last_error` text,
  `last_duration_ms` integer DEFAULT 0 NOT NULL,
  `last_detail` text,
  `runs` integer DEFAULT 0 NOT NULL,
  `failures` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
-- Closed IST days of simulator_trades. Turso bills rows read, so the portal
-- reads this plus today's trades instead of re-scanning the whole history.
-- `epoch` is demo_account.started_at: a desk reset starts a new epoch.
CREATE TABLE IF NOT EXISTS `trade_daily` (
  `epoch` integer NOT NULL,
  `day` text NOT NULL,
  `level` integer NOT NULL,
  `asset` text NOT NULL,
  `n` integer NOT NULL,
  `wins` integer NOT NULL,
  `gross_win` real NOT NULL,
  `gross_loss` real NOT NULL,
  PRIMARY KEY (`epoch`, `day`, `level`, `asset`)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `trade_daily_state` (
  `epoch` integer PRIMARY KEY NOT NULL,
  `closed_until` integer NOT NULL
);
