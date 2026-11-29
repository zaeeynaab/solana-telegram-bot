# Architecture

```
            CORESIGHT REST API (www.coresightbot.app/api/v1)
                         │  x-api-key (server-side only)
                         ▼
┌──────────────── backend (FastAPI, Python) ─────────────────┐
│ coresight/client.py   cache · dedupe · retry · rate limit ·  │
│                       pagination · request-log hook          │
│ collectors/jobs.py    detect_plan · backfill_calls ·         │
│                       sync_changes · collect_stats ·         │
│                       sync_rejects · probe_smart_wallets     │
│ collectors/ingest.py  upsert + append-only snapshots + events│
│ engines/              events · narratives · ranking ·        │
│                       clusters                               │
│ alerts/telegram.py    rules · thresholds · dedupe · retry    │
│ services.py           shared client · APScheduler            │
│ api/routes.py         REST for the dashboard + CSV/JSON export│
└──────────────┬──────────────────────────────┬──────────────┘
               │ SQLAlchemy                   │ HTTPS
               ▼                              ▼
         SQLite / PostgreSQL           Telegram Bot API
               ▲
               │ /api (same origin)
       frontend (React + Vite + TS, Recharts)
```

## Data flow

1. **detect_plan**: `GET /v1/stats?window=7d`. `meta.delay_minutes` gives the plan (10080 = Sandbox, 15 = Starter, 0 = Pro),
   which sets page size, history windows and whether Pro endpoints are attempted.
2. **backfill_calls** (once): pages `GET /v1/calls?order=asc` at the plan's maximum page size across the whole history window.
3. **sync_changes** (scheduled): `GET /v1/changes?since=<newest updated_at seen>`, which is usually one request. A `422`
   (since older than the history window) triggers a re-baseline backfill.
4. **collect_stats**: `GET /v1/stats` for each window the plan allows. Snapshots are unique per (window, measured_at).
5. **sync_rejects**: Pro only; on other plans it is skipped **without making a request**.
6. **probe_smart_wallets**: daily while the endpoint is "coming soon". Errors are recorded; real data is stored when it appears.
   The documentation's sample wallet is filtered out so docs samples can never be stored as real data.

Each record is upserted into a current-state table and, if its `updated_at` version is new, appended to a
snapshot table. Ingestion emits **activity events** idempotently (unique `dedupe_key`).

## Event rules (engines/events.py, collectors/ingest.py)

| Event | Rule | Default threshold (Settings) |
|---|---|---|
| `new_call` | first time a mint is seen | none |
| `smart_money_entry` | `smart_money_count` at call ≥ threshold | `smart_money_min` = 2 |
| `risk_flag` | rug ratio, bundler rate or top-10 share ≥ threshold | 20 / 20 / 50 |
| `new_peak` | `outcome.peak_multiple` increased | none (alert rule: `min_multiple`) |
| `outcome_measured` | status became `measured` / `null_measurement` | none |
| `new_reject` | new reject id (Pro) | none |
| `new_smart_wallet` | wallet first seen in `/v1/smart-wallets` | none |
| `narrative_momentum` | narrative calls in last 24h ≥ `min_calls_24h` and ≥ `min_ratio` × previous 24h; once per narrative per day | 3, 2.0 |

Events created during backfill carry `details.backfill = true`. They show as "historical" in the feed and are
never alerted.

## Narrative classification

CORESIGHT returns only a token's name and symbol, which is not verified category metadata. Therefore:

* Tokens join a narrative only through explicit user action (add by mint, or confirm a suggestion).
* Each narrative has editable keywords. Word-boundary matches on name or symbol are listed as **unverified
  suggestions**, with the exact evidence ("symbol 'AGENT' matches keyword 'agent'"). The user confirms or
  dismisses each one.
* Membership records the method (`manual` / `suggestion_confirmed`) and the evidence.
* Narrative statistics count confirmed members only. **Hit rate** = share of measured calls whose peak multiple ≥ 2.0x.

## Wallet ranking (engines/ranking.py)

Inputs are what `/v1/smart-wallets` provides: realized profit per CORESIGHT call, calls traded, and freshness.
Unrealized PnL is not available and is never scored.

```
score (0–100) = profit (40) + breadth (30) + consistency (20) + recency (10)
profit      = 40 × log10(1 + total_realized_usd) / log10(1 + max total_realized_usd among ranked wallets)
breadth     = 30 × min(calls_traded, 10) / 10
consistency = 20 × profitable calls / calls with a profit value
recency     = 10 if CORESIGHT last checked ≤ 7 days ago, falling linearly to 0 at 60 days
minimum data: calls_traded ≥ 2 and total realized profit present; otherwise "unranked" with the reason
```

Each wallet's factor breakdown is returned by the API and shown in the UI. Sorts: score, realized PnL,
average profit per call, activity (calls traded), recently discovered.

## Cluster detection (engines/clusters.py)

* **Repeated co-trading**: wallet pairs that profited on ≥ N of the same CORESIGHT calls are merged into groups
  (connected components). Each group lists the shared tokens and each wallet's realized profit on them, with an
  explicit statement that this does not imply common ownership.
* **Smart-money concentration at call**: calls whose `smart_money_count` ≥ a threshold.
* Not possible: synchronized entries within time windows, and similar entry/exit timing. There are no per-wallet
  timestamps (see KNOWN_LIMITATIONS.md).

## Alerts (alerts/telegram.py)

Rules are stored in `alert_rules`, all disabled by default. Every 2 minutes the dispatcher sends events that:
are not from backfill; were created within 24h and after the rule was last enabled or changed; pass the thresholds;
and are not already in `alert_history` (unique `dedupe_key`). Failures are recorded and retried up to 3 times.
At most 20 alerts are sent per run.

## Reliability

* Jobs: an in-process lock per job, plus a DB check for a `running` row younger than 30 minutes, so overlapping
  runs are skipped. APScheduler runs with `max_instances=1, coalesce=True`.
* Client: 60s TTL cache for GETs (not for paginated collection), in-flight deduplication, exponential backoff
  on 5xx/network errors, `Retry-After` on 429, no retry on 401/403/404/422/`quota_exceeded`, and a pause when
  `X-RateLimit-Remaining` reaches 0.
* **Live vs historical:** the UI banner shows "live" only when auth is OK and a sync succeeded within 3 sync
  intervals. Otherwise it shows "historical" and the reason. Stored data stays fully usable after access ends.
