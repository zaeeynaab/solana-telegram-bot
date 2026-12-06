from sqlalchemy import func, select

from app.collectors.ingest import upsert_call, upsert_smart_wallet
from app.models import ActivityEvent, Call, CallSnapshot, SmartWallet

from .conftest import M1, M2, call_rec


def types(s):
    return sorted(s.scalars(select(ActivityEvent.event_type)))


def test_new_call_creates_snapshot_and_events(session):
    upsert_call(session, call_rec(M1, "AAA", smc=25), endpoint="/v1/calls", backfill=False)
    session.commit()
    assert session.get(Call, M1).smart_money_count == 25
    assert session.scalar(select(func.count()).select_from(CallSnapshot)) == 1
    assert types(session) == ["new_call", "smart_money_entry"]


def test_history_preserved_and_peak_event(session):
    upsert_call(session, call_rec(M1, "AAA"), endpoint="/v1/calls", backfill=True)
    upsert_call(session, call_rec(M1, "AAA"), endpoint="/v1/calls", backfill=True)  # same version: no new snapshot
    upd = call_rec(M1, "AAA", updated_at="2026-11-28T13:00:00Z", peak=2.5, status="measured")
    upsert_call(session, upd, endpoint="/v1/changes", backfill=False)
    session.commit()
    snaps = session.scalars(select(CallSnapshot).order_by(CallSnapshot.id)).all()
    assert [x.peak_multiple for x in snaps] == [None, 2.5]
    peak = session.scalar(select(ActivityEvent).where(ActivityEvent.event_type == "new_peak"))
    assert peak.details["peak_multiple"] == 2.5 and not peak.details.get("backfill")
    newc = session.scalar(select(ActivityEvent).where(ActivityEvent.event_type == "new_call"))
    assert newc.details["backfill"] is True


def test_risk_flag_thresholds(session):
    upsert_call(session, call_rec(M2, "RSK", rug=25.0, top10=70.0, smc=0), endpoint="/v1/calls", backfill=False)
    session.commit()
    ev = session.scalar(select(ActivityEvent).where(ActivityEvent.event_type == "risk_flag"))
    assert "rug ratio 25.0" in ev.reason and "top-10" in ev.reason


def test_invalid_mint_skipped(session):
    assert upsert_call(session, call_rec("not-a-mint", "X"), endpoint="/v1/calls", backfill=False)["skipped"]


def test_docs_sample_smart_wallet_is_never_stored(session):
    rec = {"wallet": "Hq4vXn9TrLm2WcYd7BsKp3eJ5ZaUf8GoRiN6xVtQwMdE", "chain": "solana", "summary": {}}
    assert upsert_smart_wallet(session, rec, backfill=False)["skipped"]
    assert session.scalar(select(func.count()).select_from(SmartWallet)) == 0


def test_alert_numbers_are_human_readable(session):
    upsert_call(session, call_rec(M2, "RSK", rug=0, top10=51.190000000000005, smc=0, alpha=45.0), endpoint="/v1/calls", backfill=False)
    session.commit()
    reasons = " ".join(session.scalars(select(ActivityEvent.reason)))
    assert "51.2%" in reasons and "alpha score 45)" in reasons and "51.19000" not in reasons
