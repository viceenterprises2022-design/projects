# Admin portal

Owner-only operations portal at `www.alphaedgeai.io/admin`. Same deployment, database, login and roles as the main app.
The page and `/api/admin/portal` each check for the `owner` role.
To accept AI agent reports, set `AGENT_INGEST_KEY` (24+ random characters) in the Vercel project and redeploy.

## What the money figures mean

| Figure | Definition |
|---|---|
| AUM | Sum of each open client's last synced wallet balance. Custody stays with the client |
| Client profit | Profit settled so far plus unsettled profit or loss, before fees. Equals balance + withdrawals + fees paid from the wallet - deposits |
| Client payouts | Withdrawals clients made from their own wallets |
| Fees collected | Amount by which payments reduced fees owed. Overpayment is excluded |

The demo account is a separate view and is never added to live figures. Paper trades never count as client profit.

## Reporting an AI agent run

`POST /api/agents/runs` with `Authorization: Bearer $AGENT_INGEST_KEY`.

| Field | Notes |
|---|---|
| `runId`, `agentId`, `model`, `status` | Required. `status` is `ok` or `error`. Reuse `runId` when retrying: repeats are ignored |
| `inputTokens` | Uncached input only, matching `usage.input_tokens` in the Claude API |
| `cacheWriteTokens`, `cacheWrite1hTokens` | Optional. 5-minute and 1-hour cache writes, priced separately |
| `outputTokens`, `cacheReadTokens`, `durationMs`, `startedAt`, `error` | Optional |
| `costUsd` | Optional. Without it, cost comes from the price list in `src/lib/admin/telemetry.ts`. Unlisted models show as not priced |
| `agent.name`, `purpose`, `expectedEveryMin`, `dailyTokenBudget` | Optional. Omitted values keep their last setting |

An agent is late after twice `expectedEveryMin` plus 5 minutes. Server code in this app can call `recordAgentRun()` directly.

## Read cost

Turso bills rows read. The portal reads daily rollups plus today's trades, shares one result for 30 seconds,
and stops refreshing when its browser tab is hidden. `trade_daily` closes each IST day once; `agent_daily` is kept by a trigger.
