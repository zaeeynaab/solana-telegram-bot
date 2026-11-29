# Known limitations

## Not provided by the CORESIGHT API (verified against its documentation, version 2026-11-01)

| Requested capability | Status | Why |
|---|---|---|
| Wallet PnL (realized/unrealized), win rate, trade counts, holding duration | **Not available** | No wallet analytics endpoints. The smart-wallets endpoint (coming soon) gives only realized profit per CORESIGHT call; the docs say "no win rate and no live PnL". |
| Wallet transaction history; tracked-wallet buy/sell monitoring and alerts | **Not available** | No transaction endpoints. Tracked wallets can be stored, labelled and annotated, but no activity can be shown. |
| Automatic wallet discovery | **Pending CORESIGHT** | `/v1/smart-wallets` is "coming soon" (Pro first). It is implemented and probed daily, and stored automatically once live. |
| Cabal Finder | **Not available** | Exists only as a Telegram bot command, not in the API. |
| Synchronized entries within 5m–24h windows; similar entry/exit patterns | **Not possible** | Needs per-wallet buy and sell timestamps. |
| Token holder lists | **Not available** | Only `holders_at_call` (a count). |
| Live prices / market data for arbitrary tokens | **Not available** | CORESIGHT: "We do not sell live prices." Data exists only for tokens CORESIGHT called. |
| Verified narrative/category metadata | **Not available** | Only name and symbol. Classification is manual or user-confirmed (see ARCHITECTURE.md). |
| Rejects, batch lookup | Pro only | Skipped automatically on other plans. |
| Historical data beyond the plan window | Limited | 7 / 30 / 60 days by plan, collected from the first successful run onward. |

What is implemented in their place: smart-money concentration at call (`smart_money_count`), repeated co-trading
among CORESIGHT smart wallets (once that data exists), and narrative momentum from call activity.

## Current operational status

* CORESIGHT is live on the **Starter** plan: 15-minute data delay, 30-day history, 10,000 requests/month. Rejects and batch lookup need Pro.
* Telegram delivery is waiting for the owner to press **Start** on the bot (Telegram returns "chat not found" until then).
* `/v1/stats` returns its request time as `measured_at`, so every stats request stores a new snapshot (by design: one per collection run).

## Other notes

* SQLite suits a single instance. For multiple processes, use PostgreSQL; jobs already guard against overlap across processes.
* No user authentication: the dashboard is intended for private, single-user deployment. Put it behind a reverse
  proxy with auth before exposing it publicly.
* The frontend bundle is about 620 kB (Recharts); code splitting is a possible future optimisation.
