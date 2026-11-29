from app.collectors.ingest import upsert_smart_wallet
from app.engines.clusters import co_trading

from .conftest import M1, M2, M3, W1

W2 = "7dHbWXmci3dT8UFYWYZweBLXgycu7Y3iL6trKn1Y7ARj"
W3 = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM"


def sw(addr, mints):
    return {"wallet": addr, "chain": "solana", "label": addr[:4], "summary": {"calls_traded": len(mints), "total_profit_usd": 1000},
            "last_checked_at": "2026-11-28T00:00:00Z", "source_calls": [{"mint": m, "symbol": m[:3], "profit_usd": 500} for m in mints]}


def test_co_trading_groups_with_evidence(session):
    upsert_smart_wallet(session, sw(W1, [M1, M2, M3]), backfill=True)
    upsert_smart_wallet(session, sw(W2, [M1, M2]), backfill=True)
    upsert_smart_wallet(session, sw(W3, [M3]), backfill=True)
    session.commit()
    groups = co_trading(session, min_shared=2)
    assert len(groups) == 1
    g = groups[0]
    assert {w["wallet"] for w in g["wallets"]} == {W1, W2}
    assert {t["mint"] for t in g["shared_tokens"]} == {M1, M2}
    assert "does not imply common ownership" in g["explanation"]
    assert co_trading(session, min_shared=3) == []
