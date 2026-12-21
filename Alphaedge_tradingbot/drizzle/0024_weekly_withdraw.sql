-- Weekly withdraw system: replaces the float fee model (customer_state,
-- fee_events) with integer micro-USDT accounting, a weekly settlement per
-- client, USDT TRC20 fee payments and an append-only ledger.
-- Additive: legacy tables stay readable for audit; nothing is dropped.
ALTER TABLE `customers` ADD `is_demo` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `customers` ADD `pause_reason` text;
--> statement-breakpoint
ALTER TABLE `customers` ADD `min_fee_micro` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `withdraw_accounts` (
  `customer_id` text PRIMARY KEY NOT NULL,
  `capital_micro` integer NOT NULL,
  `outstanding_micro` integer DEFAULT 0 NOT NULL CHECK (`outstanding_micro` >= 0),
  `version` integer DEFAULT 0 NOT NULL,
  `updated_at` integer NOT NULL
);
--> statement-breakpoint
-- Carry every existing client over exactly: capital basis and unpaid fee.
INSERT OR IGNORE INTO `withdraw_accounts` (`customer_id`, `capital_micro`, `outstanding_micro`, `version`, `updated_at`)
SELECT `customer_id`,
       CAST(ROUND(`capital_basis` * 1000000) AS INTEGER),
       MAX(0, CAST(ROUND(`outstanding_fee` * 1000000) AS INTEGER)),
       0,
       CAST(strftime('%s','now') AS INTEGER) * 1000
FROM `customer_state`;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `weekly_settlements` (
  `id` text PRIMARY KEY NOT NULL,
  `customer_id` text NOT NULL,
  `period_start` integer NOT NULL,
  `period_end` integer NOT NULL,
  `status` text NOT NULL,
  `pct_bps` integer NOT NULL,
  `balance_micro` integer,
  `capital_before_micro` integer NOT NULL,
  `outstanding_before_micro` integer NOT NULL,
  `profit_micro` integer DEFAULT 0 NOT NULL,
  `cutoff_fee_micro` integer DEFAULT 0 NOT NULL,
  `withdrawal_fee_micro` integer DEFAULT 0 NOT NULL,
  `carried_micro` integer DEFAULT 0 NOT NULL,
  `fee_micro` integer DEFAULT 0 NOT NULL,
  `paid_micro` integer DEFAULT 0 NOT NULL,
  `waived_micro` integer DEFAULT 0 NOT NULL,
  `due_at` integer NOT NULL,
  `closed_at` integer,
  `note` text,
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL,
  CHECK (`fee_micro` = `cutoff_fee_micro` + `withdrawal_fee_micro` + `carried_micro`),
  CHECK (`paid_micro` + `waived_micro` <= `fee_micro`)
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `ux_weekly_settlement_period` ON `weekly_settlements` (`customer_id`, `period_start`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_weekly_settlement_status` ON `weekly_settlements` (`status`, `due_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `withdraw_ledger` (
  `id` text PRIMARY KEY NOT NULL,
  `customer_id` text NOT NULL,
  `kind` text NOT NULL,
  `ref` text NOT NULL,
  `settlement_id` text,
  `amount_micro` integer DEFAULT 0 NOT NULL,
  `balance_micro` integer,
  `profit_micro` integer,
  `fee_micro` integer DEFAULT 0 NOT NULL,
  `pct_bps` integer,
  `capital_before_micro` integer NOT NULL,
  `outstanding_before_micro` integer NOT NULL,
  `capital_after_micro` integer NOT NULL,
  `outstanding_after_micro` integer NOT NULL,
  `estimated` integer DEFAULT 0 NOT NULL,
  `note` text,
  `occurred_at` integer NOT NULL,
  `created_by` text NOT NULL,
  `created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `ux_withdraw_ledger_ref` ON `withdraw_ledger` (`customer_id`, `kind`, `ref`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_withdraw_ledger_customer` ON `withdraw_ledger` (`customer_id`, `occurred_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `fee_payments` (
  `id` text PRIMARY KEY NOT NULL,
  `customer_id` text NOT NULL,
  `network` text DEFAULT 'TRC20' NOT NULL,
  `tx_hash` text NOT NULL,
  `amount_micro` integer DEFAULT 0 NOT NULL,
  `from_address` text,
  `to_address` text,
  `status` text NOT NULL,
  `reason` text,
  `submitted_by` text NOT NULL,
  `verified_at` integer,
  `created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `ux_fee_payments_tx` ON `fee_payments` (`tx_hash`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `withdraw_audit` (
  `id` text PRIMARY KEY NOT NULL,
  `actor` text NOT NULL,
  `action` text NOT NULL,
  `customer_id` text,
  `payload` text,
  `at` integer NOT NULL
);
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `trg_withdraw_ledger_no_update` BEFORE UPDATE ON `withdraw_ledger`
BEGIN SELECT RAISE(ABORT, 'withdraw_ledger is append-only'); END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `trg_withdraw_ledger_no_delete` BEFORE DELETE ON `withdraw_ledger`
BEGIN SELECT RAISE(ABORT, 'withdraw_ledger is append-only'); END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `trg_withdraw_audit_no_update` BEFORE UPDATE ON `withdraw_audit`
BEGIN SELECT RAISE(ABORT, 'withdraw_audit is append-only'); END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `trg_withdraw_audit_no_delete` BEFORE DELETE ON `withdraw_audit`
BEGIN SELECT RAISE(ABORT, 'withdraw_audit is append-only'); END;
