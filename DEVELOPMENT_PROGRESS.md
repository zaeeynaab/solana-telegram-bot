# Development progress

_Last updated: 2026-11-29_

## Completed

| Feature | Backend | DB | Frontend | Tests | Live-verified |
|---|---|---|---|---|---|
| CORESIGHT API audit | ✓ | n/a | n/a | n/a | Docs read in full; live endpoint answers 401 without a key |
| CORESIGHT client (cache, dedupe, retry, 429, rate window, pagination, request log) | ✓ | ✓ | n/a | 8 tests | 401 path verified live |
| Collectors: plan detection, backfill, incremental changes, stats, rejects (Pro), smart-wallet probe | ✓ | ✓ | Settings → Run now | 6 tests | Waiting for key |
| History preservation (append-only snapshots) | ✓ | ✓ | Token outcome history chart | ✓ | Waiting for key |
| Activity events + feed with filters | ✓ | ✓ | ✓ | ✓ | |
| Narratives: seed, create, rename, delete, add/remove tokens, suggestions, compare, timeline, momentum | ✓ | ✓ | ✓ | ✓ + browser flow | |
| Token intelligence: search, sort, filter, pagination, detail page | ✓ | ✓ | ✓ | ✓ | |
| Smart money: ranking engine, wallet profile, tracked wallets (names, labels, notes, follow) | ✓ | ✓ | ✓ | ✓ + browser flow | Smart-wallets endpoint not live at CORESIGHT |
| Wallet clusters: co-trading groups with evidence, smart-money concentration | ✓ | n/a | ✓ | ✓ | |
| Telegram alerts: 7 rule types, thresholds, dedupe, retry, history, test | ✓ | ✓ | ✓ | 3 tests (mocked Telegram) | Waiting for bot token |
| Watchlists | ✓ | ✓ | ✓ | ✓ + browser flow | |
| Settings: status, quota, rate limit, jobs, intervals, thresholds, request log | ✓ | ✓ | ✓ | ✓ | |
| CSV/JSON export of all datasets | ✓ | n/a | ✓ | ✓ | |
| Live / historical data mode banner | ✓ | n/a | ✓ | ✓ | Shows "historical: key rejected" live |
| Responsive dark dashboard | n/a | n/a | ✓ | 5 UI tests; no horizontal scroll at 390px | |

Test status: backend 34/34 passing, frontend 5/5 passing, `tsc` clean, production build OK.

## Blocked / waiting on the owner

1. **CORESIGHT API key**: add it to the environment (`CORESIGHT_API_KEY`, or a network secret for
   `www.coresightbot.app` with header `x-api-key`).
2. **Telegram bot token + chat id**, for alert delivery.
3. **Product decision**: whether to add a second Solana data source for the wallet features CORESIGHT cannot
   supply (wallet PnL, transactions, synchronized-entry clusters).

## Next implementation tasks (in order)

1. With a key: run `detect_plan`, then `backfill_calls`. Inspect real records against the documented shapes,
   save redacted live samples into CORESIGHT_API_AUDIT.md §5, and fix any field differences.
2. Set intervals for the detected plan (Settings).
3. Configure Telegram and send a test alert; enable the chosen rules.
4. Optional: code-split the frontend bundle; add Alembic migrations before moving to PostgreSQL.

## Known errors

None open.
