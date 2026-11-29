# CORESIGHT API Audit

Audit date: 2026-11-29
Status: **Verified live with an authenticated key on 2026-11-29 (Starter plan).** See §11 for live findings.

## 1. Sources and method

| Source | What was used | Verified how |
|---|---|---|
| `https://www.coresightbot.app/api` (official API docs page) | Endpoint list, parameters, plans, limits, error codes, response shapes, webhooks | Page is client-rendered and requires login to view; the documentation content ships in the page's public JavaScript bundle (`/_next/static/chunks/9148-*.js`, `9206-*.js`), which was read directly. Nothing below is inferred from names alone. |
| Live API, unauthenticated | Base URL, auth header, error format | One request: `GET /api/v1/stats?window=7d` with no key → `401` (see §8) |
| Site Terms of Use (modal on coresightbot.app) | Usage / retention restrictions | Read in full. It covers only the Telegram "Alpha" alert subscription. |
| `coresightbot.vercel.app/docs` (Telegram bot docs) | Bot commands such as `/cabal` and `/walletpnl` | **Not reachable from this environment.** A search-engine summary says `/cabal` takes 1–5 token mints and returns top traders as CSV via Telegram. That is a **bot feature, not an API endpoint**. |

Total requests made to the CORESIGHT API so far: **4**, all unauthenticated: one redirect, and three `401 invalid_key`, the last made by the application's own collector, confirming its auth-failure handling. No quota consumed.

## 2. Connection basics

| Item | Value |
|---|---|
| Documented base URL | `https://coresightbot.app/api` |
| Effective base URL | `https://www.coresightbot.app/api` (apex returns `307` to `www`; call `www` directly to avoid a redirect per request) |
| API version | `2026-11-01` (returned in `meta.api_version`; "We only add fields, never rename them") |
| Authentication | Header `x-api-key: <key>` on every request. Sandbox keys start `cs_test_`, live keys `cs_live_`. Key shown once; rotate if lost; revoked keys → `401`. |
| Format | JSON. Missing values are `null`, never `0`. Timestamps ISO 8601 UTC. |
| Chain | Solana only (`chain: "solana"`; tokens identified by mint address) |

## 3. Plans, delay, limits

| Plan | Price/mo | Data delay | History window | Calls/month | Rate limit | Page size max | Webhooks | Pro-only endpoints |
|---|---|---|---|---|---|---|---|---|
| Sandbox | $0 | 7 days | 7 days | 1,000 | 10/min | 25 | Preview only | — |
| Starter | $49 | 15 min | 30 days | 10,000 | 30/min | 50 | 2 endpoints | — |
| Pro | $120 | Instant | 60 days | 50,000 | 120/min | 100 | 5 endpoints | Rejects, batch lookup, smart wallets |

**Which plan the activated promo code grants is unknown until an authenticated request is made.** `meta.delay_minutes` in any response reveals it (10080 = Sandbox, 15 = Starter, 0 = Pro).

Rate-limit headers on every response: `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset` (unix seconds), and `Retry-After` on 429.
A `quota.warning` webhook fires at 80% of monthly quota. Calls keep working until 100%, then `429 quota_exceeded`.

## 4. Endpoint table

| Feature | Endpoint | Parameters | Available data | Status |
|---|---|---|---|---|
| List token calls | `GET /v1/calls` | `limit` (≤ plan cap, default 25), `cursor`, `since` (visible after), `order` (`asc`/`desc`) | Calls visible to your plan, newest first, with numbers at call + outcome | Documented, all plans. Untested (no key). |
| Get one token's call | `GET /v1/calls/{mint}` | `mint` path | Single call record; 404 if not called / not yet visible | Documented, all plans. Untested. |
| Incremental sync | `GET /v1/changes` | `since` (required), `limit`, `cursor` | Calls created or changed after `since`, oldest change first. `422` if `since` is older than history window | Documented, all plans. Untested. |
| Rejected tokens | `GET /v1/rejects` | `limit`, `since`, `mint`, `order` | Tokens Coresight passed on, with reason and numbers at reject time | **Pro only** (403 otherwise). Untested. |
| Batch lookup | `POST /v1/calls/batch` | body `{"mints": [...]}` (≤ 50) | Call (or `null`) per mint | **Pro only**. Counts as 5 calls. Untested. |
| Smart wallets | `GET /v1/smart-wallets` | `tag`, `limit` | Wallets that profited on Coresight calls: label, score, tags, flags, `summary.total_profit_usd`, `source_calls[].profit_usd` | **"Coming soon"**, Pro first. Docs say the try-it response is a sample. Not available. |
| Verify a call | `GET /v1/verify` | `mint` | `called` bool, `first_called_at`, `peak_multiple`, `attribution_url` | Documented, all plans. Untested. |
| Aggregate stats | `GET /v1/stats` | `window` (≤ history: 7d/30d/60d) | `calls`, `measured`, `win_rate`, `avg_peak_multiple`, `median_peak_multiple`, `best_multiple` | Documented, all plans. **Live endpoint confirmed** (401 without key). |
| Sandbox replay | `POST /v1/sandbox/replay/...` (`/advance` etc.) | date | Replays a past day of calls for testing | Documented. Testing aid only. |
| Webhooks | Your URL (configured in dashboard) | — | `call.created`, `call.updated`, `quota.warning`; HMAC-SHA256 signed (`X-Coresight-Signature: t=…,v1=…`) | Starter/Pro only. Needs a public HTTPS endpoint. |
| MCP server | — | — | Wraps REST | "Ships after the REST API launches". Not available. |

### Pagination
Cursor-based. `meta` = `{limit, cursor, has_more, generated_at, delay_minutes, api_version}`. Pass `meta.cursor` as `cursor`. `null` means no more pages.

### Errors
`{"error": {"code", "message", "docs_url"}}`. Codes: `401` missing/revoked/unknown key (`invalid_key`), `403` `plan_required`, `404` `not_found`, `422` parameter out of range, `429` `rate_limited` / `quota_exceeded`, `500` server-side (retry after a moment).

## 5. Response shapes (from official docs samples)

These are **CORESIGHT's documentation examples**, reproduced to define field names. They are **not** live data from our key.

Call record (`/v1/calls`, `/v1/calls/{mint}`):
```json
{
  "mint": "<solana mint>", "symbol": "…", "name": "…",
  "called_at": "ISO8601", "visible_at": "ISO8601", "tier": 1,
  "market_cap_at_call": 1840000, "liquidity_at_call": 210000, "holders_at_call": 4310,
  "alpha_score": 87, "rug_ratio": 3.1, "bundler_rate": 4.4, "top10_rate": 18.2,
  "smart_money_count": 3,
  "outcome": {
    "status": "measuring | measured | null_measurement",
    "peak_multiple": 2.41, "peak_market_cap": 4430000, "peak_at": "ISO8601",
    "current_multiple": 1.12, "measured_at": "ISO8601"
  },
  "updated_at": "ISO8601"
}
```
Reject record: `id, type:"reject", mint, symbol, rejected_at, visible_at, reason (e.g. alert_weak_confirm), market_cap_at_reject, liquidity_at_reject, holders_at_reject, alpha_score, rug_ratio, top10_rate, outcome|null`.

Smart wallet (coming soon): `wallet, chain, label, score (relative only, "do not compare scores across dates"), tags[], flags[], added_at, last_checked_at, summary{calls_traded,total_profit_usd}, source_calls[{mint,symbol,profit_usd,call_url}]`. The docs state explicitly: **"No win rate and no live PnL. We do not compute…"**

Stats: `window, calls, measured, win_rate, avg_peak_multiple, median_peak_multiple, best_multiple, measured_at`.

## 6. Requested capabilities: what exists

| Requested capability | In the API? | Notes |
|---|---|---|
| Wallet analytics | **No** | No wallet endpoints are live. |
| Wallet PnL (realized/unrealized) | **No** | The smart-wallets endpoint (coming soon) will give only realized `profit_usd` per Coresight call. Docs: no win rate, no live PnL. |
| Token insights | **Partial** | Only for tokens Coresight called: mcap/liquidity/holders at call, alpha score, rug ratio, bundler rate, top-10 rate, smart-money count, peak and current multiple. No arbitrary-token lookup, no live price. |
| Cabal Finder | **No** | Exists as a Telegram bot command (`/cabal`), not in the API. |
| Wallet discovery | **No (yet)** | `/v1/smart-wallets` is "coming soon", Pro first. |
| Transaction history | **No** | No wallet or token transaction endpoints. |
| Token holder lists | **No** | Only `holders_at_call` (a count). |
| Historical data | **Partial** | History window 7/30/60 days by plan. `/v1/changes` supports incremental sync. |
| Pagination | Yes | Cursor-based. |
| Rate limits | Yes | Documented per plan, with headers. |
| Usage restrictions | Partial | "Free and Starter integrations should credit Coresight" (on `/v1/verify`). Use `/v1/changes` instead of re-fetching lists. |
| Data retention restrictions | **Not documented** | Neither the API docs nor the Terms of Use say anything about storing API data. The docs encourage keeping "your own copy in sync" via `/v1/changes`. **Confirm with CORESIGHT before redistributing stored data.** |

## 7. Implications for Narrative Radar

**Supported by the API**
- A Solana token-signal (call) database keyed by mint, with snapshot-at-call metrics and outcome tracking over time.
- Historical collection: backfill `/v1/calls` across the plan's history window once, then poll `/v1/changes` incrementally. Preserve each outcome update as a snapshot.
- Performance stats per window (`/v1/stats`) and per-token verification.
- Token intelligence pages for called tokens (risk readings, smart-money count at call, outcomes).
- Narrative grouping of called tokens (manual and rule-based; the API returns name and symbol only, so no verified category metadata).
- Activity feed and Telegram alerts for new calls, outcome changes (new peaks), rejects (Pro), and narrative-level call activity.

**Partially supported**
- "Tokens attracting smart money": only via `smart_money_count` at call time, with no wallet identities.
- Rejects and batch lookup: only on Pro.
- Smart Money Tracker: possible once `/v1/smart-wallets` launches (realized profit on Coresight calls only).

**Not supported by the CORESIGHT API**
- Wallet PnL, win rate, trade counts, holding duration, token preferences per wallet.
- Wallet transaction history and purchase/sale monitoring of tracked wallets.
- Cabal Finder, co-trading and synchronized-entry cluster detection (needs per-wallet buy timestamps, which the API does not provide).
- Wallet discovery (until smart-wallets ships).
- Token holder lists.

Sections 6 (Smart Money), 7 (Wallet Ranking), 8 (Cabal/Cluster), and the wallet parts of 9–11 of the product spec **cannot be built from CORESIGHT data**. They would need a second Solana data source that provides wallet swaps and PnL (for example a Solana RPC/indexer or a wallet-PnL API). That is a product decision for the owner.

## 8. Redacted live response

```
GET https://coresightbot.app/api/v1/stats?window=7d        (no key)
→ HTTP 307  location: https://www.coresightbot.app/api/v1/stats?window=7d

GET https://www.coresightbot.app/api/v1/stats?window=7d    (no key)
→ HTTP 401  content-type: application/json
{"error":{"code":"invalid_key","message":"API key not recognised.","docs_url":"https://coresightbot.app/api/docs#authentication"}}
```

## 9. Making the best use of the access

1. **First authenticated call:** `GET /v1/stats?window=7d`. It costs 1 request and reveals the plan through `meta.delay_minutes`.
2. **One-time backfill:** page `GET /v1/calls?order=asc&limit=<plan max>` through the whole history window. Roughly ceil(N/limit) requests. Store every raw record with `collected_at` and source.
3. **Incremental sync:** poll `GET /v1/changes?since=<last updated_at>` every 5–15 minutes. That is about 3k–9k requests/month at one page per poll, so on Starter keep it ≥ 5 min; on Sandbox poll hourly (≈ 720/mo of 1,000).
4. **Snapshots, not overwrites:** each outcome change becomes a new row, so peak progression is preserved after access ends.
5. **Pro only:** backfill `/v1/rejects` once, then poll with `since`. Use batch lookup for watchlists (5 calls per 50 mints).
6. **Honour headers:** respect `X-RateLimit-Remaining` and `Retry-After`. Log every request with status and remaining quota.
7. **Smart wallets:** probe `/v1/smart-wallets` at most daily. Collect it if it starts returning live data.

## 10. Open items

- [x] API key configured (server-side `.env`, never committed).
- [x] Plan determined: Starter.
- [x] Live sample and live differences recorded in §11.
- [ ] Confirm data-retention and redistribution terms with CORESIGHT (support: Telegram @coresightbot).
- [ ] Owner decision: second data source for wallet and cluster features, or scope Narrative Radar to CORESIGHT call intelligence.

## 11. Live verification (2026-11-29, authenticated, Starter plan)

| Check | Result |
|---|---|
| Auth | `x-api-key` accepted (200). |
| Plan | Starter: `meta.delay_minutes = 15` on `/v1/calls`, `X-RateLimit-Limit: 30`. |
| `/v1/calls` | Matches the documented call shape exactly. Cursor pagination works (opaque base64 cursor). A full 30-day backfill returned **824 calls** in **17 requests** at `limit=50`. |
| `/v1/stats` | **Differs from the docs:** returns a bare object (`window, calls, measured, win_rate, avg_peak_multiple, median_peak_multiple, best_multiple, measured_at`) with **no `data` / `meta` wrapper**. `measured_at` is the request time, so each request yields a new snapshot. The client now infers the plan from `X-RateLimit-Limit` when no `meta` is present. |
| `/v1/changes` | 200, empty when nothing changed since the last `updated_at`. |
| `/v1/rejects` | Not requested (Pro only); skipped locally. |
| `/v1/smart-wallets` | **404**: still not live, consistent with "coming soon". |
| Rate-limit headers | `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset` present as documented. |

Observed value ranges across 824 calls (30 days): alpha_score 20–120 (median 60); smart_money_count 0–236 (median 5,
p90 38); bundler_rate 0–99.5 (median 28.7, p90 95); rug_ratio mostly 0 (p90 2); top10_rate 3.6–76.7 (median 24.2);
peak_multiple 1.0–70.3 (median 1.6); market cap at call $1.3K–$322K (median $31K); tiers 1, 2, 3 and 5.
Outcome status: 807 measured, 17 measuring. 30-day stats: win_rate 0.525, avg peak 2.64x, best 70.3x.
Default event thresholds were calibrated on this data (smart-money entry ≥ 20 wallets; bundler-rate risk ≥ 90).

Redacted live sample (one call, public token data, no secrets):
```json
{"mint":"J7i3NcNmY43QbtaSJDMGj6eEPpPgcnyUKzX1P6ek9azX","symbol":"opengoat","name":"Open Goat",
 "called_at":"2026-11-29T13:33:04.314Z","visible_at":"2026-11-29T13:48:04.314Z","tier":3,
 "market_cap_at_call":70696,"liquidity_at_call":13729.03,"holders_at_call":161,"alpha_score":90,
 "rug_ratio":0,"bundler_rate":95,"top10_rate":21.69,"smart_money_count":7,
 "outcome":{"status":"measured","peak_multiple":1.0385,"peak_market_cap":72282.1,
            "peak_at":"2026-11-29T14:10:23.513Z","current_multiple":null,"measured_at":"2026-11-29T14:10:23.513Z"},
 "updated_at":"2026-11-29T14:10:23.513Z"}
meta: {"limit":2,"cursor":"<opaque>","has_more":true,"delay_minutes":15,"generated_at":"…","api_version":"2026-11-01"}
```
