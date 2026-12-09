# Narrative Radar

A Solana intelligence dashboard built on the **CORESIGHT API**. It collects CORESIGHT's token calls (signals),
preserves every version of them historically, groups tokens into market narratives, surfaces tokens that
smart-money wallets were already in, detects co-trading among CORESIGHT smart wallets, and sends Telegram alerts.

It is **not** a trading bot. It never asks for, stores or uses seed phrases or private keys, and it executes no trades.

> **Scope note:** the CORESIGHT API provides token-call data, not wallet analytics. Wallet PnL, wallet
> transactions and cluster timing are **not available** from it; see [KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md)
> and [CORESIGHT_API_AUDIT.md](CORESIGHT_API_AUDIT.md).

## Features

| Area | What it does | Data source |
|---|---|---|
| Overview | Counts, 30-day call activity, CORESIGHT performance stats, top narratives, smart-money tokens, recent events and alerts | stored CORESIGHT data |
| Narratives | 11 default narratives plus custom ones; rename, add or remove tokens by mint; keyword *suggestions* confirmed by you; comparison chart; per-narrative timeline, hit rate, smart-money participation | calls + your input |
| Smart Money | CORESIGHT smart wallets ranked by a transparent score; manually tracked wallets with names, labels, notes, follow/unfollow | `/v1/smart-wallets` (coming soon on CORESIGHT) + your input |
| Wallet Clusters | Repeated co-trading groups with evidence; smart-money concentration at call | smart wallets, calls |
| Token Intelligence | Search, sort and filter all called tokens; detail page with readings at call, outcome, outcome history chart, narratives, events | calls, call snapshots |
| Activity Feed | Unified events with reasons; filter by type, narrative, token or wallet; historical vs new | events |
| Alerts | Telegram rules with thresholds, deduplication, retry, history, test message | events |
| Watchlists | Token and wallet watchlists | your input |
| Settings | Data mode (live/historical), plan, quota use, rate limit, job status and manual runs, intervals, thresholds, CSV/JSON export, request log | ops tables |

## Running it

* **24/7 on a cloud server, set up from your phone:** [DEPLOY_FROM_PHONE.md](DEPLOY_FROM_PHONE.md) (one command, with HTTPS and a password)
* **On your own computer:** [RUN_ON_MY_COMPUTER.md](RUN_ON_MY_COMPUTER.md) (`start.bat` / `start.sh`)

## Quick start (developers)

Requirements: Python 3.11+ and Node 18+.

```bash
# backend
python3 -m venv .venv
.venv/bin/pip install -r backend/requirements-dev.txt
cp .env.example backend/.env          # then fill in values (see Configuration)

# frontend (built once; the backend serves it)
cd frontend && npm install && npm run build && cd ..

# run
cd backend && ../.venv/bin/uvicorn app.main:app --host 0.0.0.0 --port 8000
```

Open http://localhost:8000. For frontend development, run `npm run dev` in `frontend/` (port 5173, proxies `/api` to 8000).

On first start the app creates the database, seeds narratives and alert rules, and (if `SCHEDULER_ENABLED=true`)
starts the collectors. The first run detects your CORESIGHT plan and backfills the plan's full history window.

## Configuration

All configuration is via environment variables (or `backend/.env`); see [.env.example](.env.example).

* **`CORESIGHT_API_KEY`**: from https://www.coresightbot.app/api/dashboard (sign in, create a key, copy it once).
  It stays on the server. The browser never sees it, and it is never logged.
  *Alternative:* if your host can inject an `x-api-key` header for `www.coresightbot.app` (for example a network
  secret in a cloud environment), leave this empty.
* **`SOLANATRACKER_API_KEY`** (optional, free plan): wallet PnL/win rate, automatic discovery of profitable wallets from
  strong CORESIGHT calls, and synchronized-entry cluster detection. Get one at https://www.solanatracker.io/account/data-api.
* **`HELIUS_API_KEY`** (optional, free plan): buy/sell tracking and alerts for wallets you follow. Get one at https://www.helius.dev.
  On a server installed with the setup script, run `sudo bash /opt/narrative-radar/deploy/set_keys.sh` to add or change any key.
* **`TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID`**: create a bot with @BotFather, add it to your chat or channel, and
  use that chat's id. Then enable rules on the Alerts page and press **Send test message**.
* **`DATABASE_URL`**: SQLite by default. PostgreSQL works by changing the URL (and installing a driver such as `psycopg`).

## Backups

Every Sunday at 9:00 AM (ALERT_TIMEZONE, default Africa/Lagos) the app sends a gzip-compressed copy of its SQLite
database to the main Telegram chat (never the wallet group). Settings also has "Send backup to Telegram now" and
"Download backup". The backup contains collected data and settings only; API keys and passwords stay in `.env`.

Restore on a server: copy the file over, then
`sudo systemctl stop narrative-radar && gunzip -c FILE.db.gz > /opt/narrative-radar/backend/data/narrative_radar.db && sudo chown narrative:narrative /opt/narrative-radar/backend/data/narrative_radar.db && sudo systemctl start narrative-radar`.

## Tests

```bash
cd backend && ../.venv/bin/python -m pytest -q     # 35 tests: client, ingestion, jobs, alerts, ranking, clusters, API
cd frontend && npm test                             # 5 UI tests
```

Backend tests mock HTTP with response shapes taken from CORESIGHT's documentation; no test data is ever written
to the real database.

## Documentation

* [CORESIGHT_API_AUDIT.md](CORESIGHT_API_AUDIT.md): what the API provides, endpoints, limits, gaps
* [ARCHITECTURE.md](ARCHITECTURE.md): components, data flow, scoring and detection rules
* [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md): tables, keys, history model
* [API_USAGE.md](API_USAGE.md): request budget, caching, retries, how collection uses the quota
* [KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md): what is not possible and why
* [DEVELOPMENT_PROGRESS.md](DEVELOPMENT_PROGRESS.md): status, open items, next tasks
