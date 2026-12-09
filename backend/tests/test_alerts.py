import httpx
import respx
from sqlalchemy import select

from app.alerts.telegram import dispatch, ensure_rules
from app.collectors.ingest import upsert_call
from app.config import get_settings
from app.models import AlertHistory, AlertRule

from .conftest import M1, M2, M3, call_rec


def configure_tg(monkeypatch):
    monkeypatch.setenv("TELEGRAM_BOT_TOKEN", "123:abc")
    monkeypatch.setenv("TELEGRAM_CHAT_ID", "42")
    get_settings.cache_clear()


@respx.mock
async def test_dispatch_threshold_dedupe_and_backfill(session, monkeypatch):
    configure_tg(monkeypatch)
    ensure_rules(session)
    rule = session.get(AlertRule, "smart_money_entry")
    rule.enabled = True
    rule.params = {"min_smart_money": 30}
    session.commit()
    upsert_call(session, call_rec(M1, "AAA", smc=35), endpoint="/v1/changes", backfill=False)
    upsert_call(session, call_rec(M2, "BBB", smc=25), endpoint="/v1/changes", backfill=False)  # below threshold
    upsert_call(session, call_rec(M3, "CCC", smc=90), endpoint="/v1/calls", backfill=True)  # historical
    session.commit()
    tg = respx.post("https://api.telegram.org/bot123:abc/sendMessage").mock(
        return_value=httpx.Response(200, json={"ok": True}))
    r = await dispatch(session)
    assert r["sent"] == 1 and r["failed"] == 0
    assert "AAA" in tg.calls[0].request.content.decode()
    r = await dispatch(session)
    assert r["sent"] == 0  # deduplicated
    assert session.scalar(select(AlertHistory)).status == "sent"


@respx.mock
async def test_failed_send_recorded_and_retried(session, monkeypatch):
    configure_tg(monkeypatch)
    ensure_rules(session)
    session.get(AlertRule, "new_call").enabled = True
    session.commit()
    upsert_call(session, call_rec(M1, "AAA"), endpoint="/v1/changes", backfill=False)
    session.commit()
    respx.post("https://api.telegram.org/bot123:abc/sendMessage").mock(side_effect=[
        httpx.Response(400, json={"description": "chat not found"}), httpx.Response(200, json={"ok": True})])
    assert (await dispatch(session))["failed"] == 1
    h = session.scalar(select(AlertHistory))
    assert h.status == "failed" and "chat not found" in h.error
    assert (await dispatch(session))["sent"] == 1


async def test_dispatch_noop_when_unconfigured(session):
    assert (await dispatch(session))["skipped"] == "telegram not configured"


@respx.mock
async def test_wallet_alerts_routed_and_combined(session, monkeypatch):
    import json
    from datetime import timedelta

    from app.models import ActivityEvent, TrackedWallet, utcnow

    configure_tg(monkeypatch)
    monkeypatch.setenv("TELEGRAM_WALLET_CHAT_ID", "-100777")
    get_settings.cache_clear()
    ensure_rules(session)
    W = "5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1"
    session.add(TrackedWallet(address=W, name="Whale 1", following=True))
    now = utcnow()
    for i, (t, sig) in enumerate([("tracked_wallet_buy", "a"), ("tracked_wallet_buy", "b"), ("tracked_wallet_sell", "c")]):
        session.add(ActivityEvent(event_type=t, mint=M1, wallets=[W], occurred_at=now - timedelta(minutes=3 - i),
                                  reason="", dedupe_key=f"trade:{sig}", details={"quote_amount": 1.5, "quote_symbol": "SOL",
                                                                                "token_amount": 10, "signature": sig}))
    upsert_call(session, call_rec(M2, "CALLX", smc=40), endpoint="/v1/changes", backfill=False)
    session.commit()
    tg = respx.post("https://api.telegram.org/bot123:abc/sendMessage").mock(return_value=httpx.Response(200, json={"ok": True}))
    r = await dispatch(session)
    bodies = [json.loads(c.request.content) for c in tg.calls]
    wallet_msgs = [b for b in bodies if b["chat_id"] == "-100777"]
    main_msgs = [b for b in bodies if b["chat_id"] == "42"]
    assert len(wallet_msgs) == 1                       # 3 trades -> one combined message in the wallet group
    assert "Whale 1: 2 buys and 1 sell" in wallet_msgs[0]["text"]
    assert any("Strong call: CALLX" in b["text"] for b in main_msgs)  # calls stay in the main chat
    assert r["sent"] >= 4 and r["messages"] == len(bodies)
    assert (await dispatch(session))["sent"] == 0      # nothing sent twice
