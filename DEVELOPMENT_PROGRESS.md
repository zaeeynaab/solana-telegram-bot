# Development progress

_Last updated: 2026-11-29_

## Completed

| Feature | Backend | DB | Frontend | Tests | Live-verified |
|---|---|---|---|---|---|
| CORESIGHT API audit | ✓ | n/a | n/a | n/a | Verified live with key (Starter) |
| CORESIGHT client (cache, dedupe, retry, 429, rate window, pagination, request log) | ✓ | ✓ | n/a | 8 tests | 401 path verified live |
| Collectors: plan detection, backfill, incremental changes, stats, rejects (Pro), smart-wallet probe | ✓ | ✓ | Settings → Run now | 6 tests | ✓ 824 calls, 21 requests |
| History preservation (append-only snapshots) | ✓ | ✓ | Token outcome history chart | ✓ | ✓ |
| Activity events + feed with filters | ✓ | ✓ | ✓ | ✓ | |
| Narratives: seed, create, rename, delete, add/remove tokens, suggestions, compare, timeline, momentum | ✓ | ✓ | ✓ | ✓ + browser flow | |
| Token intelligence: search, sort, filter, pagination, detail page | ✓ | ✓ | ✓ | ✓ | |
| Smart money: ranking engine, wallet profile, tracked wallets (names, labels, notes, follow) | ✓ | ✓ | ✓ | ✓ + browser flow | Smart-wallets endpoint not live at CORESIGHT |
| Wallet clusters: co-trading groups with evidence, smart-money concentration | ✓ | n/a | ✓ | ✓ | |
| Telegram alerts: 7 rule types, thresholds, dedupe, retry, history, test | ✓ | ✓ | ✓ | 3 tests (mocked Telegram) | Bot token valid; waiting for owner to press Start |
| Watchlists | ✓ | ✓ | ✓ | ✓ + browser flow | |
| Settings: status, quota, rate limit, jobs, intervals, thresholds, request log | ✓ | ✓ | ✓ | ✓ | |
| CSV/JSON export of all datasets | ✓ | n/a | ✓ | ✓ | |
| Live / historical data mode banner | ✓ | n/a | ✓ | ✓ | ✓ |
| Responsive dark dashboard | n/a | n/a | ✓ | 5 UI tests; no horizontal scroll at 390px | |

Test status: backend 35/35 passing, frontend 5/5 passing, `tsc` clean, production build OK.

## Wallet intelligence (2026-12-03)

| Feature | Status |
|---|---|
| Solana Tracker client (wallet PnL summary, token traders) + monthly budget guard | ✓ tested (mocked from documented responses); live endpoint confirmed (401 without key) |
| Helius client (parsed transaction history) + trade extraction from token/SOL movements | ✓ tested (mocked from documented responses) |
| Automatic discovery of profitable wallets from strong CORESIGHT calls | ✓ |
| Transparent wallet score (realized PnL, win rate, sample, ROI, recency; unrealized never scored) | ✓ |
| Followed-wallet buy/sell tracking + Telegram alerts | ✓ |
| Synchronized-entry clusters (5m–24h windows) with evidence; repeated co-trading | ✓ |
| Dashboard: Smart Money, wallet profiles, clusters, token profitable wallets, settings, exports | ✓ |
| Server: setup asks for the optional keys; `deploy/set_keys.sh` changes any key or the dashboard password | ✓ |

Waiting on the owner: free Helius and Solana Tracker API keys, entered on the server.

## Blocked / waiting on the owner

1. ~~CORESIGHT API key~~: configured; live on the Starter plan; 824 calls backfilled.
2. **Telegram**: the token is valid (bot @Lamzacoresightbot), but sending returns "chat not found". The owner must open
   the bot in Telegram and press **Start**, then a test message is re-sent.
3. **Product decision**: whether to add a second Solana data source for the wallet features CORESIGHT cannot
   supply (wallet PnL, transactions, synchronized-entry clusters).

## Next implementation tasks (in order)

1. ~~Live verification~~: done (see CORESIGHT_API_AUDIT.md §11). Fixed: `/v1/stats` has no `meta`, so the plan now
   comes from the rate-limit header. Default thresholds recalibrated on real data.
2. ~~Set `sync_changes` to 15 minutes for Starter~~: done.
3. Once the bot has been started: send a test alert, then enable the chosen rules.
4. Optional: code-split the frontend bundle; add Alembic migrations before moving to PostgreSQL.

## Known errors

None open.
