"""Wallet intelligence: Helius trade extraction, Solana Tracker discovery, clusters, budgets, API.

Fixtures follow the response shapes in the providers' official docs (Helius parsed-response.md,
Solana Tracker get-token-traders / get-wallet-summary). They are test data only.
"""
from datetime import datetime, timedelta

import httpx
import pytest
import respx
from sqlalchemy import func, select

from app import db
from app.collectors.ingest import upsert_call
from app.collectors.wallets import (
    DISCOVERY_DEFAULTS,
    discover_wallets,
    ingest_token_traders,
    ingest_wallet_summary,
    poll_wallet_trades,
    refresh_wallet_pnl,
    wallets_per_run,
)
from app.engines.clusters import best_group, detect_synchronized
from app.engines.ranking import score_profiles
from app.models import ActivityEvent, TrackedWallet, WalletCluster, WalletProfile, WalletTokenEntry, WalletTrade, utcnow
from app.providers.base import BudgetExceeded
from app.providers.helius import SOL_MINT, HeliusClient, extract_trades
from app.providers.solanatracker import SolanaTrackerClient

from .conftest import M1, W1, call_rec

W2 = "7dHbWXmci3dT8UFYWYZweBLXgycu7Y3iL6trKn1Y7ARj"
W3 = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM"
W4 = "GV6UUmNxz2RpKxmNAPadYKb7uQpszwqQAu3qLJxVdC52"
PUMP = "pumpCmXqMfrsAkQ5r49WcJnRayYRqmXz6ae8H7H9Dfn"
ST = "https://data.solanatracker.io"
HL = "https://mainnet.helius-rpc.com"


def ms(dt):
    return int(dt.timestamp() * 1000)


def helius_swap(wallet, sig, t, *, buy=True, sol=1.5, tokens=1000.0, mint=PUMP):
    """Parsed Events item: wallet swaps SOL->token (buy) or token->SOL (sell), Jupiter-style transfers."""
    pool = "7iWnBRRhBCiNXXPhqiGzvvBkKrvFSWqqmxRyu9VyYBxE"
    tok = {"rawTokenAmount": int(tokens * 1e6), "decimals": 6, "mint": mint, "tokenStandard": "Fungible"}
    wsol = {"rawTokenAmount": int(sol * 1e9), "decimals": 9, "mint": SOL_MINT, "tokenStandard": "Fungible"}
    if buy:
        tts = [{**wsol, "fromUserAccount": wallet, "toUserAccount": pool}, {**tok, "fromUserAccount": pool, "toUserAccount": wallet}]
    else:
        tts = [{**tok, "fromUserAccount": wallet, "toUserAccount": pool}, {**wsol, "fromUserAccount": pool, "toUserAccount": wallet}]
    return {"signature": sig, "parserStatus": "OK", "parsed": {
        "blockTime": int(t.timestamp()), "feePayer": wallet, "transactionStatus": "OK", "error": None,
        "nativeTransfers": [{"fromUserAccount": wallet, "toUserAccount": "Fee1111111111111111111111111111111111111111", "amount": 5000}],
        "tokenTransfers": tts,
        "summary": {"type": "swap", "parsedData": {"protocol": "jupiter"}}}}


def trader(wallet, first_buy, *, realized=20000, tokens_traded=50, token_total=500, itype=None):
    ident = {"type": itype, "tags": [itype]} if itype else {"tags": []}
    return {"wallet": wallet, "pnl": {"token": {"realized": token_total, "unrealized": 0, "total": token_total},
                                      "wallet": {"realized": realized, "unrealized": 100, "total": realized + 100,
                                                 "invested": realized * 2, "totalTrades": 300, "tokensTraded": tokens_traded}},
            "identity": ident, "position": {"balance": 0}, "buyUsd": 100, "sellUsd": 600,
            "counts": {"buys": 1, "sells": 1, "total": 2}, "roi": 500,
            "timing": {"firstTrade": ms(first_buy), "lastTrade": ms(first_buy + timedelta(hours=1)),
                       "firstBuy": ms(first_buy), "lastBuy": ms(first_buy)}}


# ---------------------------------------------------------------- Helius trade extraction
def test_extract_buy_and_sell():
    t = datetime(2026, 12, 1, 12, 0)
    b = extract_trades(helius_swap(W1, "s1", t, buy=True, sol=2, tokens=5000), W1)
    assert len(b) == 1 and b[0]["side"] == "buy" and b[0]["mint"] == PUMP
    assert b[0]["token_amount"] == pytest.approx(5000) and b[0]["quote_symbol"] == "SOL"
    assert b[0]["quote_amount"] == pytest.approx(2.000005, rel=1e-6)  # includes the 5000-lamport fee
    sl = extract_trades(helius_swap(W1, "s2", t, buy=False, sol=3, tokens=5000), W1)
    assert sl[0]["side"] == "sell" and sl[0]["quote_amount"] == pytest.approx(3 - 0.000005, rel=1e-6)


def test_extract_ignores_plain_transfer_and_failed():
    t = datetime(2026, 12, 1)
    item = helius_swap(W1, "s3", t)
    item["parsed"]["tokenTransfers"] = item["parsed"]["tokenTransfers"][1:]  # token received, no SOL leg
    item["parsed"]["nativeTransfers"] = []
    assert extract_trades(item, W1) == []
    bad = helius_swap(W1, "s4", t)
    bad["parserStatus"] = "ERROR"
    assert extract_trades(bad, W1) == []


# ---------------------------------------------------------------- discovery + clusters
def test_ingest_token_traders_filters_and_detects_cluster(session):
    upsert_call(session, call_rec(M1, "AAA", smc=30), endpoint="/v1/calls", backfill=True)
    base = datetime(2026, 12, 1, 10, 0)
    payload = {"meta": {"symbol": "AAA"}, "traders": [
        trader(W1, base), trader(W2, base + timedelta(minutes=4)), trader(W3, base + timedelta(minutes=9)),
        trader(W4, base + timedelta(minutes=8), itype="bot"),              # excluded: bot
        trader("5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j2", base, realized=100),  # excluded: low realized
    ]}
    r = ingest_token_traders(session, M1, payload, DISCOVERY_DEFAULTS)
    assert r["kept"] == 3 and set(r["new_wallets"]) == {W1, W2, W3}
    assert session.scalar(select(func.count()).select_from(WalletTokenEntry)) == 3
    assert session.scalar(select(func.count()).select_from(ActivityEvent).where(ActivityEvent.event_type == "new_smart_wallet")) == 3
    assert detect_synchronized(session, M1, 5, 3) is None           # only 2 within 5 min
    c = detect_synchronized(session, M1, 15, 3)
    assert c and len(c["participants"]) == 3 and c["span_minutes"] == 9.0
    assert "not common ownership" in c["explanation"]
    session.commit()
    assert session.scalar(select(func.count()).select_from(WalletCluster)) == 1
    ev = session.scalar(select(ActivityEvent).where(ActivityEvent.event_type == "wallet_cluster"))
    assert set(ev.wallets) == {W1, W2, W3} and ev.details["window_minutes"] == 15
    assert detect_synchronized(session, M1, 15, 3)  # idempotent: no duplicate cluster/event
    session.commit()
    assert session.scalar(select(func.count()).select_from(WalletCluster)) == 1


def test_best_group_sliding_window():
    t = datetime(2026, 1, 1)
    pts = [{"entry_at": t + timedelta(minutes=m)} for m in (0, 40, 45, 50, 200)]
    assert [p["entry_at"].minute for p in best_group(pts, 15)] == [40, 45, 50]


def test_wallet_summary_and_scoring(session):
    data = {"wallet": W1, "identity": {"name": "Whale", "type": "kol", "tags": ["kol"]},
            "summary": {"pnl": {"realized": 40000, "unrealized": 99999, "total": 139999}, "invested": 80000, "roi": 50,
                        "counts": {"buys": 10, "sells": 10, "trades": 400, "tokensTraded": 60},
                        "timing": {"firstTrade": ms(datetime(2026, 1, 1)), "lastTrade": ms(utcnow()), "avgHoldTimeSecs": 3600}},
            "analysis": {"winRate": 62.5, "tokens": {"closed": 40, "winning": 25, "losing": 15}}}
    p = ingest_wallet_summary(session, W1, data)
    assert p.win_rate == 62.5 and p.detail_level == "summary" and p.closed_positions == 40
    low = WalletProfile(address=W2, realized_pnl=10000, tokens_traded=3, first_discovered_at=utcnow(), last_checked_at=utcnow())
    rows = {r["wallet"]: r for r in score_profiles([p, low])}
    assert rows[W2]["score"] is None and "10 tokens" in rows[W2]["not_ranked_reason"]
    f = rows[W1]["factors"]
    assert f["profit"] == 35.0 and f["win_rate"] == 15.62 and f["sample"] == 12.0 and f["roi"] == 7.5 and f["recency"] == 10.0
    # unrealized PnL (99,999) never enters the score
    p.unrealized_pnl = 10**9
    assert {r["wallet"]: r for r in score_profiles([p, low])}[W1]["score"] == rows[W1]["score"]


# ---------------------------------------------------------------- jobs with mocked providers
def nosleep_client(cls, **kw):
    async def nosleep(_):
        pass

    return cls("test-key", sleep=nosleep, **kw)


@respx.mock
async def test_discover_job_scans_recent_strong_calls(session):
    upsert_call(session, call_rec(M1, "AAA", smc=30, called_at=(utcnow() - timedelta(hours=3)).isoformat() + "Z"),
                endpoint="/v1/calls", backfill=True)
    session.commit()
    route = respx.get(f"{ST}/v2/pnl/tokens/{M1}/traders").mock(return_value=httpx.Response(200, json={
        "traders": [trader(W1, utcnow() - timedelta(hours=3)), trader(W2, utcnow() - timedelta(hours=3, minutes=-2)),
                    trader(W3, utcnow() - timedelta(hours=2, minutes=50))]}))
    c = nosleep_client(SolanaTrackerClient)
    r = await discover_wallets(st_client=c)
    assert r.new == 3 and route.calls[0].request.headers["x-api-key"] == "test-key"
    assert route.calls[0].request.url.params["sort"] == "pnl"
    r2 = await discover_wallets(st_client=c)  # already scanned: no new request
    assert route.call_count == 1 and r2.new == 0
    with db.SessionLocal() as s:
        assert s.scalar(select(func.count()).select_from(WalletCluster)) == 1


@respx.mock
async def test_refresh_pnl_prioritises_followed(session):
    session.add(TrackedWallet(address=W2, following=True))
    session.commit()
    route = respx.get(url__regex=rf"{ST}/v2/pnl/wallets/.*").mock(return_value=httpx.Response(200, json={
        "summary": {"pnl": {"realized": 1, "unrealized": 0, "total": 1}, "counts": {}}, "analysis": {"winRate": 50}}))
    r = await refresh_wallet_pnl(st_client=nosleep_client(SolanaTrackerClient))
    assert r.fetched == 1 and route.calls[0].request.url.path.endswith(W2)


@respx.mock
async def test_poll_trades_baseline_then_alertable_events(session):
    session.add(TrackedWallet(address=W1, name="Whale", following=True))
    session.commit()
    t0 = datetime(2026, 12, 1, 12, 0)
    route = respx.post(f"{HL}/v1/parsed-events/transaction-history").mock(side_effect=[
        httpx.Response(200, json={"data": [helius_swap(W1, "old", t0)]}),
        httpx.Response(200, json={"data": [helius_swap(W1, "new", t0 + timedelta(minutes=5), buy=False, sol=4)]}),
    ])
    c = nosleep_client(HeliusClient)
    r1 = await poll_wallet_trades(helius_client=c)
    body1 = route.calls[0].request.content
    assert b'"address"' in body1 and b'"time"' not in body1 and r1.new == 1
    r2 = await poll_wallet_trades(helius_client=c)
    assert b'"gt": %d' % int(t0.timestamp()) in route.calls[1].request.content.replace(b'"gt":', b'"gt": ').replace(b'  ', b' ')
    assert r2.new == 1
    assert "api-key=test-key" in str(route.calls[0].request.url)
    with db.SessionLocal() as s:
        evs = {e.dedupe_key: e for e in s.scalars(select(ActivityEvent).where(ActivityEvent.event_type.like("tracked_wallet_%")))}
        old, new = evs[f"trade:old:{W1}:{PUMP}"], evs[f"trade:new:{W1}:{PUMP}"]
        assert old.details.get("backfill") is True and not new.details.get("backfill")
        assert new.event_type == "tracked_wallet_sell" and new.reason.startswith("Whale sold 1,000")
        assert s.scalar(select(func.count()).select_from(WalletTrade)) == 2


async def test_jobs_skip_without_keys():
    assert (await discover_wallets()).skipped
    assert (await poll_wallet_trades()).skipped


@respx.mock
async def test_budget_guard_blocks_requests(session):
    route = respx.get(url__regex=rf"{ST}/.*").mock(return_value=httpx.Response(200, json={}))
    c = nosleep_client(SolanaTrackerClient, monthly_budget=2)
    await c.wallet_summary(W1)
    await c.wallet_summary(W1)
    with pytest.raises(BudgetExceeded):
        await c.wallet_summary(W1)
    assert route.call_count == 2


def test_wallets_per_run_budget():
    assert wallets_per_run(80000, 2) == 3     # 21,600 runs/month -> 3 wallets per run = 64,800 requests
    assert wallets_per_run(80000, 10) == 18


# ---------------------------------------------------------------- API
def test_api_wallet_intel(session):
    from fastapi.testclient import TestClient

    from app.main import bootstrap, create_app

    bootstrap()
    with db.SessionLocal() as s:
        upsert_call(s, call_rec(M1, "AAA", smc=30), endpoint="/v1/calls", backfill=True)
        base = datetime(2026, 12, 1, 10, 0)
        ingest_token_traders(s, M1, {"traders": [trader(W1, base), trader(W2, base + timedelta(minutes=2)),
                                                 trader(W3, base + timedelta(minutes=3))]}, DISCOVERY_DEFAULTS)
        detect_synchronized(s, M1, 30, 3)
        s.commit()
    with TestClient(create_app()) as api:
        sw = api.get("/api/smart-wallets?sort=realized_pnl").json()
        assert sw["total"] == 3 and sw["items"][0]["score"] is not None and "Unrealized PnL is never scored" in sw["formula"]
        d = api.get(f"/api/smart-wallets/{W1}").json()
        assert d["token_entries"][0]["mint"] == M1 and d["clusters"][0]["wallet_count"] == 3
        cl = api.get("/api/clusters?window=5&min_wallets=3").json()
        assert len(cl["synchronized"]) == 1 and cl["synchronized"][0]["time_difference_minutes"] == 3.0
        assert api.get("/api/clusters?window=7").status_code == 422
        tok = api.get(f"/api/tokens/{M1}").json()
        assert len(tok["profitable_wallets"]) == 3 and tok["wallet_clusters"][0]["label"] == "Synchronized token entries"
        st = api.get("/api/status").json()
        assert st["providers"]["helius"]["configured"] is False and st["providers"]["solanatracker"]["monthly_budget"] == 2300
        assert api.get("/api/export/wallet_profiles.csv").status_code == 200
        assert api.put("/api/settings", json={"wallet_discovery": {"cluster_window_minutes": 7}}).status_code == 422
        assert api.put("/api/settings", json={"wallet_discovery": {"min_realized_usd": 10000}}).json()["wallet_discovery"]["min_realized_usd"] == 10000
