# Database schema

SQLAlchemy 2 models in `backend/app/models.py`. Tables are created on startup (`Base.metadata.create_all`).
SQLite by default; the models use only portable types (String, Integer, Float, DateTime, Boolean, JSON), so
PostgreSQL works by changing `DATABASE_URL`. Use Alembic for migrations once the schema needs to evolve in place.

Conventions: tokens are keyed by **Solana mint address**, wallets by **Solana public address**. All timestamps
are **naive UTC**. `raw` columns keep the exact CORESIGHT record. History is never overwritten: current-state
tables are paired with append-only snapshot tables.

## CORESIGHT data

| Table | Key | Purpose | Notable columns / constraints |
|---|---|---|---|
| `tokens` | `mint` | Every token seen (CORESIGHT or user-added) | `symbol`, `name`, `source` (`coresight`/`manual`) |
| `calls` | `mint` → tokens | Current state of a CORESIGHT call (one per token) | readings at call (`tier`, `alpha_score`, `market_cap_at_call`, `liquidity_at_call`, `holders_at_call`, `rug_ratio`, `bundler_rate`, `top10_rate`, `smart_money_count`), outcome (`outcome_status`, `peak_multiple`, `peak_market_cap`, `peak_at`, `current_multiple`, `measured_at`), `source_updated_at`, `first_collected_at`, `last_collected_at`; indexes on `called_at`, `smart_money_count`, `source_updated_at` |
| `call_snapshots` | `id` | **Append-only** version history of each call | unique (`mint`, `source_updated_at`); `collected_at`, `source_endpoint` |
| `rejects` | `id` (CORESIGHT reject id) | Tokens CORESIGHT passed on (Pro) | `reason`, readings at reject, `outcome` JSON |
| `stats_snapshots` | `id` | `/v1/stats` history | unique (`window`, `measured_at`) |
| `smart_wallets` | `wallet` | Current state of CORESIGHT smart wallets | `label`, `score`, `tags`, `flags`, `calls_traded`, `total_profit_usd` (realized) |
| `smart_wallet_snapshots` | `id` | **Append-only** wallet history | unique (`wallet`, `last_checked_at`) |
| `smart_wallet_calls` | `id` | Realized profit per wallet per call | unique (`wallet`, `mint`) |

## User data

| Table | Key | Purpose |
|---|---|---|
| `narratives` | `id` | Narrative name (unique), description, suggestion `keywords`, `is_custom` |
| `narrative_tokens` | `id` | Membership; unique (`narrative_id`, `mint`); `method` (`manual`/`suggestion_confirmed`), `evidence` |
| `narrative_suggestion_dismissals` | `id` | Dismissed suggestions; unique (`narrative_id`, `mint`) |
| `tracked_wallets` | `address` | Manually tracked wallets: `name`, `following` |
| `wallet_labels` | `id` | unique (`address`, `label`) |
| `wallet_notes` | `id` | Free-text notes (seed-phrase-shaped input is rejected) |
| `watchlists` / `watchlist_items` | `id` | Token or wallet watchlists; unique (`watchlist_id`, `ref`) |

## Activity, alerts, operations

| Table | Key | Purpose |
|---|---|---|
| `activity_events` | `id` | Feed events; unique `dedupe_key`; index (`event_type`, `occurred_at`); `details.backfill` marks historical |
| `alert_rules` | `alert_type` | Enabled flag + threshold params |
| `alert_history` | `id` | One row per alerted event; unique `dedupe_key`; `status`, `error`, `attempts` |
| `api_request_logs` | `id` | Every CORESIGHT request: path, params, status, error code, latency, rate-limit headers, plan delay, attempt. The key is never stored |
| `collection_jobs` | `id` | Each job run: status, requests made, records fetched/new, message |
| `system_settings` | `key` | JSON key/value: user settings (intervals, thresholds) and collector state (`changes_since`, `rejects_since`, `coresight_plan`, `coresight_auth`, …) |

## Tables not created

The specification listed wallet clusters, cluster participants, cluster events, wallet transactions, wallet holdings
and token activity tables. CORESIGHT provides no wallet transactions, holdings or per-wallet timing, so there is
nothing to store in them. Co-trading groups are computed on demand from `smart_wallet_calls` and are reproducible
from stored data. Token activity is covered by `calls`, `call_snapshots` and `activity_events`.
