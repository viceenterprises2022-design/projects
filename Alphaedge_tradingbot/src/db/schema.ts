import { sqliteTable, text, integer, real, primaryKey } from 'drizzle-orm/sqlite-core';
import type { AdapterAccountType } from 'next-auth/adapters';

export const users = sqliteTable('users', {
  id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
  name: text('name'),
  email: text('email').notNull().unique(),
  emailVerified: integer('emailVerified', { mode: 'timestamp_ms' }),
  image: text('image'),
  kycStatus: text('kyc_status').default('pending'), // 'pending' | 'verified'
  role: text('role').notNull().default('pending'), // 'owner' | 'viewer' | 'pending' | 'blocked'
  createdAt: integer('created_at').notNull().$defaultFn(() => Date.now())
});

export const accounts = sqliteTable(
  "account",
  {
    userId: text("userId")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    type: text("type").$type<AdapterAccountType>().notNull(),
    provider: text("provider").notNull(),
    providerAccountId: text("providerAccountId").notNull(),
    refresh_token: text("refresh_token"),
    access_token: text("access_token"),
    expires_at: integer("expires_at"),
    token_type: text("token_type"),
    scope: text("scope"),
    id_token: text("id_token"),
    session_state: text("session_state"),
  },
  (account) => ({
    compoundKey: primaryKey({
      columns: [account.provider, account.providerAccountId],
    }),
  })
);

export const sessions = sqliteTable("session", {
  sessionToken: text("sessionToken").primaryKey(),
  userId: text("userId")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  expires: integer("expires", { mode: "timestamp_ms" }).notNull(),
});

export const verificationTokens = sqliteTable(
  "verificationToken",
  {
    identifier: text("identifier").notNull(),
    token: text("token").notNull(),
    expires: integer("expires", { mode: "timestamp_ms" }).notNull(),
  },
  (vt) => ({
    compoundKey: primaryKey({ columns: [vt.identifier, vt.token] }),
  })
);

export const authenticators = sqliteTable(
  "authenticator",
  {
    credentialID: text("credentialID").notNull().unique(),
    userId: text("userId")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    providerAccountId: text("providerAccountId").notNull(),
    credentialPublicKey: text("credentialPublicKey").notNull(),
    counter: integer("counter").notNull(),
    credentialDeviceType: text("credentialDeviceType").notNull(),
    credentialBackedUp: integer("credentialBackedUp", {
      mode: "boolean",
    }).notNull(),
    transports: text("transports"),
  },
  (authenticator) => ({
    compoundKey: primaryKey({
      columns: [authenticator.userId, authenticator.credentialID],
    }),
  })
);

export const exchangeConnections = sqliteTable('exchange_connections', {
  id: text('id').primaryKey(),
  userId: text('user_id').references(() => users.id).notNull(),
  exchange: text('exchange').notNull(), // 'hyperliquid'
  encryptedApiKey: text('encrypted_api_key').notNull(),
  encryptionIv: text('encryption_iv').notNull(),
  encryptionTag: text('encryption_tag').notNull(),
  status: text('status').default('active'), // 'active' | 'revoked'
  lastVerifiedAt: integer('last_verified_at').notNull()
});

export const botTemplates = sqliteTable('bot_templates', {
  id: text('id').primaryKey(),
  code: text('code').notNull(), // e.g. HL-BREAKOUT-BTC, HL-BREAKOUT-ETH
  assetClass: text('asset_class').notNull(), // 'BTC' | 'ETH' | 'XAUUSD'
  status: text('status').default('in_assay'), // 'in_assay' | 'live'
  minWinRate: real('min_win_rate'),
  minExpectancy: real('min_expectancy')
});

export const botInstances = sqliteTable('bot_instances', {
  id: text('id').primaryKey(),
  userId: text('user_id').references(() => users.id).notNull(),
  botTemplateId: text('bot_template_id').references(() => botTemplates.id).notNull(),
  exchangeConnectionId: text('exchange_connection_id').references(() => exchangeConnections.id).notNull(),
  mode: text('mode').default('paper'), // 'paper' | 'live'
  riskCeilingPct: real('risk_ceiling_pct').notNull(),
  maxNotional: real('max_notional').notNull(),
  status: text('status').default('active') // 'active' | 'paused' | 'kill_switched'
});

export const signals = sqliteTable('signals', {
  id: text('id').primaryKey(),
  botTemplateId: text('bot_template_id').references(() => botTemplates.id).notNull(),
  assetClass: text('asset_class').notNull(),
  direction: text('direction').notNull(), // 'LONG' | 'SHORT' | 'EXIT'
  entryPrice: real('entry_price'),
  sl: real('sl'),
  tp: real('tp'),
  timestamp: integer('timestamp').notNull()
});

export const orders = sqliteTable('orders', {
  id: text('id').primaryKey(),
  botInstanceId: text('bot_instance_id').references(() => botInstances.id).notNull(),
  signalId: text('signal_id').references(() => signals.id),
  exchangeOrderId: text('exchange_order_id'),
  side: text('side').notNull(), // 'buy' | 'sell'
  qty: real('qty').notNull(),
  price: real('price').notNull(),
  status: text('status').notNull(), // 'submitted' | 'filled' | 'cancelled' | 'rejected'
  submittedAt: integer('submitted_at').notNull(),
  filledAt: integer('filled_at')
});

export const ledgerEntries = sqliteTable('ledger_entries', {
  id: text('id').primaryKey(),
  prevHash: text('prev_hash').notNull(),
  hash: text('hash').notNull(),
  entityType: text('entity_type').notNull(), // 'signal' | 'fill' | 'risk_event'
  entityId: text('entity_id').notNull(),
  payloadJson: text('payload_json').notNull(),
  timestamp: integer('timestamp').notNull()
});

export const riskEvents = sqliteTable('risk_events', {
  id: text('id').primaryKey(),
  botInstanceId: text('bot_instance_id').references(() => botInstances.id).notNull(),
  type: text('type').notNull(), // 'ceiling_breach' | 'drawdown_halt' | 'kill_switch'
  detail: text('detail').notNull(),
  timestamp: integer('timestamp').notNull()
});

export const earlyAccessLeads = sqliteTable('early_access_leads', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  email: text('email').notNull().unique(),
  role: text('role').notNull().default('capital-builder'),
  capitalBand: text('capital_band').notNull().default('exploring'),
  marketFocus: text('market_focus').notNull().default('multi-asset'),
  createdAt: integer('created_at').notNull()
});

// Shared demo account: single row. Equity = baseUsd + PnL of rounds settled
// at/after startedAt. Resetting the demo = bumping startedAt (non-destructive).
export const demoAccount = sqliteTable('demo_account', {
  id: text('id').primaryKey(), // always 'demo'
  baseUsd: real('base_usd').notNull(),
  startedAt: integer('started_at').notNull(),
  // Operator override: daily counters + circuit breakers count from here when
  // later than the last 13:00 UTC roll. Null = normal daily rhythm.
  dayResetAt: integer('day_reset_at'),
});

// Canonical server-side engine rounds: deterministic 90s epochs per asset.
// The server locks strikes, takes positions, and settles — viewers only read.
export const engineRounds = sqliteTable('engine_rounds', {
  id: text('id').primaryKey(), // `${asset}_${epoch}`
  asset: text('asset').notNull(),
  epoch: integer('epoch').notNull(), // floor(startMs / 90_000)
  startedAt: integer('started_at').notNull(),
  expiresAt: integer('expires_at').notNull(),
  strikePrice: real('strike_price').notNull(),
  feedCoin: text('feed_coin'), // Hyperliquid market the strike came from; null = pre-column (XAU was PAXG)
  status: text('status').notNull().default('open'), // 'open' | 'settled' | 'skipped'
  side: text('side'), // 'BUY' | 'SELL' | null while flat
  size: integer('size'),
  entryPrice: real('entry_price'),
  entryAt: integer('entry_at'),
  entryPYes: real('entry_p_yes'),
  levelSizes: text('level_sizes'), // JSON: {"1": contracts, "2": ..., "3": ...}
  skipReason: text('skip_reason'), // e.g. 'regime:FOMC rate decision' when gated
  settledAt: integer('settled_at'),
});

// ---------------------------------------------------------------------------
// Regime Guard — risk-off gating for high-impact events (FOMC, hacks, shocks).
//
// regime_state: single row (id='regime') carrying the manual override and the
// auto shock-detector cooldown. regime_events: pre-scheduled blackout windows
// (buffers already applied to start/end). regime_log: every mode transition,
// for audit and for showing users the engine sat out on purpose.
export const regimeState = sqliteTable('regime_state', {
  id: text('id').primaryKey(), // always 'regime'
  manualMode: text('manual_mode'), // 'caution' | 'lockdown' | null = no override
  manualReason: text('manual_reason'),
  manualUntil: integer('manual_until'), // optional TTL (ms); null = until released
  shockUntil: integer('shock_until'), // auto-lockdown release time (ms)
  shockReason: text('shock_reason'),
  lastMode: text('last_mode').notNull().default('normal'), // for transition logging
  calendarSyncedAt: integer('calendar_synced_at'), // last economic-calendar feed sync attempt
  updatedAt: integer('updated_at').notNull(),
});

export const regimeEvents = sqliteTable('regime_events', {
  id: text('id').primaryKey(),
  label: text('label').notNull(), // e.g. 'FOMC rate decision'
  kind: text('kind').notNull(), // 'fed' | 'cpi' | 'nfp' | 'crypto' | 'other'
  severity: text('severity').notNull().default('lockdown'), // 'caution' | 'lockdown'
  startAt: integer('start_at').notNull(), // blackout window start (ms, buffers included)
  endAt: integer('end_at').notNull(),
  createdAt: integer('created_at').notNull(),
});

export const regimeLog = sqliteTable('regime_log', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  mode: text('mode').notNull(), // 'normal' | 'caution' | 'lockdown'
  reason: text('reason').notNull(),
  source: text('source').notNull(), // 'manual' | 'auto' | 'calendar' | 'system'
  at: integer('at').notNull(),
});

// Onboarding answers from newly signed-in (pending) users. Keyed by the
// session email so answers always match the Google account being approved.
export const onboardingProfiles = sqliteTable('onboarding_profiles', {
  email: text('email').primaryKey(),
  fullName: text('full_name').notNull(),
  levelInterest: text('level_interest').notNull(), // 'demo' | 'level-1' | 'level-2' | 'level-3' | 'undecided'
  capitalBand: text('capital_band').notNull(),
  experience: text('experience').notNull(),
  note: text('note'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

// Rolling loss-breaker state per tier. The -15% stop releases 24h after the
// trip (not on a calendar boundary), so the trip time must persist.
export const levelLocks = sqliteTable('level_locks', {
  level: integer('level').primaryKey(),
  lossLockedAt: integer('loss_locked_at'), // ms of the -15% trip; null = clear
  releasedAt: integer('released_at'),      // ms the lock expired
  releaseEquity: real('release_equity'),   // equity at release — re-baselines the threshold
  profitLockedAt: integer('profit_locked_at'), // ms the +28% ceiling was booked; sticky for the UTC day
  dayResetAt: integer('day_reset_at'), // operator release: this tier's daily window restarts here
  updatedAt: integer('updated_at').notNull(),
});

// Changelog publication gate: a row means the entry is published to viewers.
// Entry content lives in version control; only the approval lives here.
export const changelogPublications = sqliteTable('changelog_publications', {
  entryId: text('entry_id').primaryKey(),
  publishedAt: integer('published_at').notNull(),
  publishedBy: text('published_by'),
});

// Per-asset kill switches (owner-operated). Missing row = enabled.
export const assetState = sqliteTable('asset_state', {
  asset: text('asset').primaryKey(),
  enabled: integer('enabled').notNull().default(1),
  updatedAt: integer('updated_at').notNull(),
});

export const simulatorTrades = sqliteTable('simulator_trades', {
  id: text('id').primaryKey(),
  level: integer('level').notNull().default(0), // 1|2|3 subscription levels; 0 = legacy
  roundId: integer('round_id').notNull(),
  asset: text('asset').notNull(),
  timestamp: text('timestamp').notNull(),
  strikePrice: real('strike_price').notNull(),
  expiryPrice: real('expiry_price').notNull(),
  side: text('side').notNull(),
  size: integer('size').notNull(),
  entryPrice: real('entry_price').notNull(),
  exitPrice: real('exit_price').notNull(),
  outcome: text('outcome').notNull(),
  pnl: real('pnl').notNull(),
  createdAt: integer('created_at').notNull()
});


// ---------------------------------------------------------------------------
// Customers and profit sharing (see src/lib/profit-share.ts, HLD §4.5).
// Wallets are read-only: we never hold a key that can move customer funds.
// ---------------------------------------------------------------------------

export const customers = sqliteTable('customers', {
  id: text('id').primaryKey(),
  userId: text('user_id'), // linked login, if the customer has one
  name: text('name').notNull(),
  email: text('email').notNull(),
  walletAddress: text('wallet_address').notNull().unique(), // lowercase 0x
  venue: text('venue').notNull().default('hyperliquid'),
  profitSharePct: real('profit_share_pct').notNull(), // 0..100, set by owner
  status: text('status').notNull().default('active'), // 'active' | 'paused' | 'closed'
  initialCapital: real('initial_capital').notNull(),
  syncFrom: integer('sync_from').notNull(), // ledger events before this are ignored
  notes: text('notes'),
  createdBy: text('created_by').notNull(),
  createdAt: integer('created_at').notNull(),
  isDemo: integer('is_demo').notNull().default(0), // 1 = demo record: no sync, no weekly run, no enforcement
  pauseReason: text('pause_reason'), // 'ENFORCEMENT:…' when paused for an overdue fee, else owner note
  minFeeMicro: integer('min_fee_micro').notNull().default(0), // weekly fee below this carries to next week
});

// Rate history. A change applies to events after effectiveAt only.
export const customerRateChanges = sqliteTable('customer_rate_changes', {
  id: text('id').primaryKey(),
  customerId: text('customer_id').notNull(),
  pct: real('pct').notNull(),
  effectiveAt: integer('effective_at').notNull(),
  setBy: text('set_by').notNull(),
});

// Live fee state, one row per customer. Derived from the event history; kept
// materialised so list views cost one read per customer.
export const customerState = sqliteTable('customer_state', {
  customerId: text('customer_id').primaryKey(),
  capitalBasis: real('capital_basis').notNull(),
  outstandingFee: real('outstanding_fee').notNull().default(0),
  lastBalance: real('last_balance'),
  lastSyncedAt: integer('last_synced_at'),
  lastLedgerTime: integer('last_ledger_time'),
  lastError: text('last_error'),
  syncLockUntil: integer('sync_lock_until'),
});

// Every deposit, withdrawal and transfer seen on the customer's wallet.
// id is deterministic (tx hash + kind + amount) so re-syncs are idempotent.
export const walletFlows = sqliteTable('wallet_flows', {
  id: text('id').primaryKey(),
  customerId: text('customer_id').notNull(),
  kind: text('kind').notNull(), // 'deposit' | 'withdrawal' | 'fee_payment' | 'transfer_in' | 'transfer_out' | 'unclassified'
  amount: real('amount').notNull(),
  venueFee: real('venue_fee').notNull().default(0),
  counterparty: text('counterparty'),
  txHash: text('tx_hash'),
  occurredAt: integer('occurred_at').notNull(),
  rawJson: text('raw_json').notNull(),
  // Set atomically with the fee-state update. NULL = not yet applied, so a
  // sync that dies midway resumes exactly where it stopped.
  processedAt: integer('processed_at'),
});

// Append-only fee ledger: every crystallisation, payment and waiver, with the
// inputs needed to re-derive it.
export const feeEvents = sqliteTable('fee_events', {
  id: text('id').primaryKey(),
  customerId: text('customer_id').notNull(),
  flowId: text('flow_id'),
  kind: text('kind').notNull(), // 'crystallisation' | 'payment' | 'manual_payment' | 'waiver'
  balanceBefore: real('balance_before'),
  capitalBefore: real('capital_before').notNull(),
  outstandingBefore: real('outstanding_before').notNull(),
  profit: real('profit'),
  pct: real('pct'),
  fee: real('fee').notNull().default(0),
  amount: real('amount').notNull().default(0),
  capitalAfter: real('capital_after').notNull(),
  outstandingAfter: real('outstanding_after').notNull(),
  estimated: integer('estimated').notNull().default(0), // 1 = balanceBefore reconstructed
  note: text('note'),
  createdBy: text('created_by').notNull(),
  createdAt: integer('created_at').notNull(),
});

// ---------------------------------------------------------------------------
// Weekly withdraw system (migration 0024). Integer micro-USDT throughout.
// ---------------------------------------------------------------------------

export const withdrawAccounts = sqliteTable('withdraw_accounts', {
  customerId: text('customer_id').primaryKey(),
  capitalMicro: integer('capital_micro').notNull(),
  outstandingMicro: integer('outstanding_micro').notNull().default(0),
  version: integer('version').notNull().default(0),
  updatedAt: integer('updated_at').notNull(),
});

export const weeklySettlements = sqliteTable('weekly_settlements', {
  id: text('id').primaryKey(),
  customerId: text('customer_id').notNull(),
  periodStart: integer('period_start').notNull(),
  periodEnd: integer('period_end').notNull(),
  // NO_PROFIT | BELOW_MIN | INVOICED | PARTIAL | PAID | WAIVED | SYNC_FAILED
  status: text('status').notNull(),
  pctBps: integer('pct_bps').notNull(),
  balanceMicro: integer('balance_micro'),
  capitalBeforeMicro: integer('capital_before_micro').notNull(),
  outstandingBeforeMicro: integer('outstanding_before_micro').notNull(),
  profitMicro: integer('profit_micro').notNull().default(0),
  cutoffFeeMicro: integer('cutoff_fee_micro').notNull().default(0),
  withdrawalFeeMicro: integer('withdrawal_fee_micro').notNull().default(0),
  carriedMicro: integer('carried_micro').notNull().default(0),
  feeMicro: integer('fee_micro').notNull().default(0),
  paidMicro: integer('paid_micro').notNull().default(0),
  waivedMicro: integer('waived_micro').notNull().default(0),
  dueAt: integer('due_at').notNull(),
  closedAt: integer('closed_at'),
  note: text('note'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

export const withdrawLedger = sqliteTable('withdraw_ledger', {
  id: text('id').primaryKey(),
  customerId: text('customer_id').notNull(),
  // opening | deposit | withdrawal | weekly | payment_trc20 | payment_venue | waiver
  kind: text('kind').notNull(),
  ref: text('ref').notNull(),
  settlementId: text('settlement_id'),
  amountMicro: integer('amount_micro').notNull().default(0),
  balanceMicro: integer('balance_micro'),
  profitMicro: integer('profit_micro'),
  feeMicro: integer('fee_micro').notNull().default(0),
  pctBps: integer('pct_bps'),
  capitalBeforeMicro: integer('capital_before_micro').notNull(),
  outstandingBeforeMicro: integer('outstanding_before_micro').notNull(),
  capitalAfterMicro: integer('capital_after_micro').notNull(),
  outstandingAfterMicro: integer('outstanding_after_micro').notNull(),
  estimated: integer('estimated').notNull().default(0),
  note: text('note'),
  occurredAt: integer('occurred_at').notNull(),
  createdBy: text('created_by').notNull(),
  createdAt: integer('created_at').notNull(),
});

export const feePayments = sqliteTable('fee_payments', {
  id: text('id').primaryKey(),
  customerId: text('customer_id').notNull(),
  network: text('network').notNull().default('TRC20'),
  txHash: text('tx_hash').notNull(),
  amountMicro: integer('amount_micro').notNull().default(0),
  fromAddress: text('from_address'),
  toAddress: text('to_address'),
  status: text('status').notNull(), // pending | verified | rejected | manual | demo
  reason: text('reason'),
  submittedBy: text('submitted_by').notNull(),
  verifiedAt: integer('verified_at'),
  createdAt: integer('created_at').notNull(),
});

export const withdrawAudit = sqliteTable('withdraw_audit', {
  id: text('id').primaryKey(),
  actor: text('actor').notNull(),
  action: text('action').notNull(),
  customerId: text('customer_id'),
  payload: text('payload'),
  at: integer('at').notNull(),
});

// ---------------------------------------------------------------------------
// Admin portal (migration 0029). See docs/ADMIN_PORTAL.md.
// ---------------------------------------------------------------------------

// Registry of AI agents, created by the first run an agent reports.
export const agents = sqliteTable('agents', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  purpose: text('purpose'),
  expectedEveryMin: integer('expected_every_min'), // null = on demand, never "late"
  dailyTokenBudget: integer('daily_token_budget'),
  lastRunAt: integer('last_run_at'),
  lastStatus: text('last_status'),
  lastError: text('last_error'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

// One row per model call or agent run. The caller supplies the id, so a
// retried report is a no-op.
export const agentRuns = sqliteTable('agent_runs', {
  id: text('id').primaryKey(),
  agentId: text('agent_id').notNull(),
  day: text('day').notNull(), // IST
  model: text('model').notNull(),
  status: text('status').notNull(), // 'ok' | 'error'
  startedAt: integer('started_at').notNull(),
  durationMs: integer('duration_ms').notNull().default(0),
  inputTokens: integer('input_tokens').notNull().default(0), // uncached input only
  outputTokens: integer('output_tokens').notNull().default(0),
  cacheReadTokens: integer('cache_read_tokens').notNull().default(0),
  cacheWriteTokens: integer('cache_write_tokens').notNull().default(0),
  costMicro: integer('cost_micro'), // micro-USD; null = no known price for the model
  error: text('error'),
  createdAt: integer('created_at').notNull(),
});

// Maintained by trigger trg_agent_runs_rollup. Never written by app code.
export const agentDaily = sqliteTable('agent_daily', {
  day: text('day').notNull(),
  agentId: text('agent_id').notNull(),
  model: text('model').notNull(),
  runs: integer('runs').notNull().default(0),
  errors: integer('errors').notNull().default(0),
  durationMs: integer('duration_ms').notNull().default(0),
  maxDurationMs: integer('max_duration_ms').notNull().default(0),
  inputTokens: integer('input_tokens').notNull().default(0),
  outputTokens: integer('output_tokens').notNull().default(0),
  cacheReadTokens: integer('cache_read_tokens').notNull().default(0),
  cacheWriteTokens: integer('cache_write_tokens').notNull().default(0),
  costMicro: integer('cost_micro').notNull().default(0),
  unpricedRuns: integer('unpriced_runs').notNull().default(0),
}, t => ({ pk: primaryKey({ columns: [t.day, t.agentId, t.model] }) }));

export const jobHealth = sqliteTable('job_health', {
  job: text('job').primaryKey(),
  lastRunAt: integer('last_run_at').notNull(),
  lastOkAt: integer('last_ok_at'),
  lastErrorAt: integer('last_error_at'),
  lastError: text('last_error'),
  lastDurationMs: integer('last_duration_ms').notNull().default(0),
  lastDetail: text('last_detail'),
  runs: integer('runs').notNull().default(0),
  failures: integer('failures').notNull().default(0),
});

export const tradeDaily = sqliteTable('trade_daily', {
  epoch: integer('epoch').notNull(),
  day: text('day').notNull(), // IST, closed days only
  level: integer('level').notNull(),
  asset: text('asset').notNull(),
  n: integer('n').notNull(),
  wins: integer('wins').notNull(),
  grossWin: real('gross_win').notNull(),
  grossLoss: real('gross_loss').notNull(),
}, t => ({ pk: primaryKey({ columns: [t.epoch, t.day, t.level, t.asset] }) }));

export const tradeDailyState = sqliteTable('trade_daily_state', {
  epoch: integer('epoch').primaryKey(),
  closedUntil: integer('closed_until').notNull(), // ms; every trade before this is in trade_daily
});
