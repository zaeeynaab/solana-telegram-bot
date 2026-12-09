import hashlib
import hmac
import json
import time
from datetime import timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select

from app import db
from app.alerts.format import format_message, risk_level
from app.api.webhooks import verify_signature
from app.collectors.ingest import upsert_call
from app.config import get_settings
from app.models import ActivityEvent, Call, TrackedWallet, WebhookDelivery, utcnow

from .conftest import M1, M2, W1, call_rec

SECRET = "whsec_test_secret"


def sign(body: bytes, ts: int | None = None, secret: str = SECRET) -> str:
    ts = ts or int(time.time())
    return f"t={ts},v1=" + hmac.new(secret.encode(), f"{ts}.".encode() + body, hashlib.sha256).hexdigest()


def test_verify_signature_rules():
    body = b'{"id":"evt_1"}'
    assert verify_signature(body, sign(body), SECRET)
    assert not verify_signature(body + b" ", sign(body), SECRET)                  # body changed
    assert not verify_signature(body, sign(body, secret="other"), SECRET)          # wrong secret
    assert not verify_signature(body, sign(body, ts=int(time.time()) - 600), SECRET)  # replay (>5 min)
    assert not verify_signature(body, None, SECRET) and not verify_signature(body, "garbage", SECRET)


@pytest.fixture
def hook_api(monkeypatch):
    monkeypatch.setenv("CORESIGHT_WEBHOOK_SECRET", SECRET)
    get_settings.cache_clear()
    from app.main import bootstrap, create_app

    bootstrap()
    with TestClient(create_app()) as c:
        yield c


def post(api, payload, **kw):
    body = json.dumps(payload).encode()
    headers = {"X-Coresight-Signature": kw.get("sig") or sign(body), "X-Coresight-Event": payload.get("type", ""),
               "X-Coresight-Delivery": "dlv_1", "Content-Type": "application/json"}
    return api.post("/hooks/coresight", content=body, headers=headers)


def test_webhook_call_created_updated_dedupe(hook_api):
    created = {"id": "evt_A", "type": "call.created", "api_version": "2026-11-01", "delivery_attempt": 1, "test": False,
               "data": call_rec(M1, "HOOK", smc=30)}
    r = post(hook_api, created)
    assert r.status_code == 200 and r.json()["status"] == "processed"
    assert post(hook_api, created).json()["duplicate"] is True  # retry of the same event id
    updated = {"id": "evt_B", "type": "call.updated", "test": False,
               "data": {"mint": M1, "changed_fields": ["outcome"],
                        "call": call_rec(M1, "HOOK", smc=30, updated_at="2026-11-29T02:00:00Z", peak=4.0, status="measured")}}
    assert post(hook_api, updated).json()["status"] == "processed"
    with db.SessionLocal() as s:
        assert s.get(Call, M1).peak_multiple == 4.0
        types = set(s.scalars(select(ActivityEvent.event_type).where(ActivityEvent.mint == M1)))
        assert {"new_call", "smart_money_entry", "new_peak"} <= types
        assert s.scalar(select(func.count()).select_from(WebhookDelivery)) == 2
        ev = s.scalar(select(ActivityEvent).where(ActivityEvent.event_type == "new_call"))
        assert not ev.details.get("backfill")  # live: eligible for alerts


def test_webhook_rejects_and_test_events(hook_api):
    payload = {"id": "evt_X", "type": "call.created", "data": call_rec(M2, "BAD")}
    assert post(hook_api, payload, sig="t=1,v1=00").status_code == 401
    t = {"id": "evt_T", "type": "call.created", "test": True, "data": call_rec(M2, "TEST")}
    assert post(hook_api, t).json()["status"] == "ignored"
    with db.SessionLocal() as s:
        assert s.get(Call, M2) is None  # test payload never stored as a call


def test_webhook_disabled_without_secret(monkeypatch):
    monkeypatch.setenv("CORESIGHT_WEBHOOK_SECRET", "")
    get_settings.cache_clear()
    from app.main import bootstrap, create_app

    bootstrap()
    with TestClient(create_app()) as c:
        assert c.post("/hooks/coresight", content=b"{}").status_code == 404


def test_plain_language_messages(session):
    now = utcnow()
    upsert_call(session, call_rec(M1, "WISH", smc=25, called_at=(now - timedelta(minutes=18)).isoformat() + "Z",
                                  top10=51.190000000000005, bundler=95.0), endpoint="/v1/changes", backfill=False)
    session.add(TrackedWallet(address=W1, name="Whale", following=True))
    session.commit()
    ev = session.scalar(select(ActivityEvent).where(ActivityEvent.event_type == "smart_money_entry"))
    msg = format_message(session, ev, now=now)
    assert msg.startswith("🟢 <b>Strong call: WISH</b>")
    assert "25 smart-money wallets were already in WISH" in msg
    assert "called it 18 min ago" in msg and "WAT" in msg            # Nigeria time
    assert "🔴 High (top 10 holders own 51%)" in msg and "51.19000" not in msg
    assert "dexscreener.com/solana/" + M1 in msg and "tier" not in msg and "alpha" not in msg
    trade = ActivityEvent(event_type="tracked_wallet_buy", mint=M1, wallets=[W1], occurred_at=now - timedelta(minutes=3),
                          reason="", dedupe_key="x", details={"quote_amount": 2.5, "quote_symbol": "SOL",
                                                              "token_amount": 120000, "signature": "SIG"})
    m2 = format_message(session, trade, now=now)
    assert m2.startswith("🟢 <b>Whale bought WISH</b>") and "Spent 2.5 SOL" in m2 and "solscan.io/tx/SIG" in m2


def test_risk_levels():
    assert risk_level(Call(mint=M1, rug_ratio=0, top10_rate=20, bundler_rate=10))[0] == "🟢 Low"
    assert risk_level(Call(mint=M1, rug_ratio=0, top10_rate=35, bundler_rate=10))[0] == "🟡 Medium"
    assert risk_level(Call(mint=M1, rug_ratio=25, top10_rate=20, bundler_rate=10))[0] == "🔴 High"
