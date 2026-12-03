# CORESIGHT API usage

## Budget by plan

| Plan | Quota / month | Rate limit | Page size | History | Recommended `sync_changes` interval |
|---|---|---|---|---|---|
| Sandbox | 1,000 | 10/min | 25 | 7 days (7-day delay) | 60 min (≈ 720 req/month) |
| Starter | 10,000 | 30/min | 50 | 30 days | 15 min (≈ 2,900 req/month) |
| Pro | 50,000 | 120/min | 100 | 60 days | 5 min (≈ 8,600 req/month) |

Defaults are conservative (60 min sync, stats every 12h, smart-wallet probe daily) so the Sandbox quota cannot
be exhausted by default. Change intervals on the Settings page; the backend enforces minimums.

## Per-job cost

| Job | Requests per run | Notes |
|---|---|---|
| `detect_plan` | 1 | Only when the plan is unknown |
| `backfill_calls` | ceil(calls in history window / page size) | Runs once (or after a 422 re-baseline) |
| `sync_changes` | usually 1 (one per page of changes) | Uses `since` = newest `updated_at` seen, never re-fetches the full list |
| `collect_stats` | 1 per allowed window (1–3) | |
| `sync_rejects` | 0 unless Pro | Skipped locally on non-Pro plans |
| `probe_smart_wallets` | 1 per page (1 while unavailable) | Daily |

## Efficiency and safety mechanisms

* **Incremental sync** via `/v1/changes` (as CORESIGHT recommends) instead of re-listing calls.
* **Caching**: 60s TTL for single-record GETs. **In-flight deduplication**: concurrent identical requests share one call.
* **Retries**: exponential backoff (1s, 2s, 4s; max 3 retries) for 5xx and network errors. `Retry-After` honored on 429.
  No retry for 401, 403, 404, 422 or `quota_exceeded`.
* **Rate limiting**: tracks `X-RateLimit-Remaining` / `X-RateLimit-Reset` and pauses when the window is exhausted.
* **Request log**: every request (including retries) is stored in `api_request_logs` and shown on Settings
  with a monthly total per endpoint. The API key never appears in logs, the database or the frontend.
* **No duplicate processing**: upserts are keyed by mint or reject id, snapshots are unique per version, and
  events are unique per `dedupe_key`.
* **Batch lookup** (`POST /v1/calls/batch`, Pro; counts as 5 calls) is implemented in the client for watchlists.
  It is not scheduled, because synced calls already cover watchlisted tokens.

## Wallet providers

| Provider | Free plan | Our budget | Used by |
|---|---|---|---|
| Solana Tracker | 2,500 requests/month, 3 req/s | 2,300/month (`SOLANATRACKER_MONTHLY_REQUEST_BUDGET`) | discovery (3 tokens/hour max, only new strong calls), PnL refresh (5 wallets / 6 h) |
| Helius | 1M credits/month; parsed history = 10 credits | 80,000 requests/month (`HELIUS_MONTHLY_REQUEST_BUDGET`) | followed-wallet trades, in rotation |

Both clients count their own requests in `api_request_logs` (paths prefixed `solanatracker:` / `helius:`) and refuse to
send once the month's budget is used; the jobs then stop until the next month. Usage is shown on Settings.

## Preserving data after access ends

Everything is stored locally with collection timestamps and source endpoint. Export any dataset as CSV or JSON
from Settings or `GET /api/export/{dataset}.{csv|json}`; datasets are `calls`, `call_snapshots`, `stats`, `rejects`,
`smart_wallets`, `events`, `narratives` and `alerts`. When syncing stops, the UI switches to "Historical" mode and
keeps working from stored data.

Data-retention terms: CORESIGHT's API docs and Terms of Use say nothing about storing API data, and the docs
encourage keeping "your own copy in sync". Free and Starter integrations should credit Coresight when displaying
verification. Confirm redistribution rights with CORESIGHT before sharing exports publicly.
