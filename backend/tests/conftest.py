import os

os.environ.setdefault("SCHEDULER_ENABLED", "false")
os.environ["CORESIGHT_API_KEY"] = "cs_test_dummy_for_tests"
os.environ["TELEGRAM_BOT_TOKEN"] = ""
os.environ["TELEGRAM_CHAT_ID"] = ""

import pytest  # noqa: E402

from app import db  # noqa: E402
from app.config import get_settings  # noqa: E402

BASE = "https://www.coresightbot.app/api"
M1 = "So11111111111111111111111111111111111111112"
M2 = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN"
M3 = "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm"
W1 = "5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1"


def call_rec(mint, symbol, *, called_at="2026-11-28T10:00:00Z", updated_at=None, smc=1, peak=None,
             status="measuring", rug=3.0, bundler=4.0, top10=18.0, tier=1, alpha=80):
    return {
        "mint": mint, "symbol": symbol, "name": symbol.title(), "called_at": called_at,
        "visible_at": called_at, "tier": tier, "market_cap_at_call": 1000000, "liquidity_at_call": 100000,
        "holders_at_call": 1000, "alpha_score": alpha, "rug_ratio": rug, "bundler_rate": bundler,
        "top10_rate": top10, "smart_money_count": smc,
        "outcome": {"status": status, "peak_multiple": peak, "peak_market_cap": None if peak is None else peak * 1e6,
                    "peak_at": None if peak is None else "2026-11-28T12:00:00Z", "current_multiple": None,
                    "measured_at": None if peak is None else "2026-11-28T13:00:00Z"},
        "updated_at": updated_at or called_at,
    }


def meta(delay=15, has_more=False, cursor=None, limit=50):
    return {"limit": limit, "cursor": cursor, "has_more": has_more, "generated_at": "2026-11-29T00:00:00Z",
            "delay_minutes": delay, "api_version": "2026-11-01"}


@pytest.fixture(autouse=True)
def fresh_db(tmp_path, monkeypatch):
    get_settings.cache_clear()
    db.configure(f"sqlite:///{tmp_path}/test.db")
    db.init_db()
    from app.collectors import jobs
    from app import services

    jobs._locks.clear()
    services.set_client(None)
    yield
    get_settings.cache_clear()


@pytest.fixture
def session():
    with db.SessionLocal() as s:
        yield s
