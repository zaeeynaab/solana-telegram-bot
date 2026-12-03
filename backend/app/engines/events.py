"""Activity events: the single feed that the dashboard and Telegram alerts read from.

Events are idempotent (unique dedupe_key). Events created while back-filling
history carry details.backfill = True and never trigger alerts.
"""
from datetime import datetime

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..models import ActivityEvent

EVENT_TYPES = {
    "new_call": "CORESIGHT published a new call for a token",
    "smart_money_entry": "Several smart-money wallets were in a token when CORESIGHT called it",
    "new_peak": "A called token reached a new peak multiple",
    "outcome_measured": "A call's outcome was measured for the first time",
    "risk_flag": "A call had elevated risk readings (rug ratio, bundler rate or top-10 concentration)",
    "new_reject": "CORESIGHT passed on a token (Pro plan only)",
    "new_smart_wallet": "A new profitable wallet was discovered (CORESIGHT smart wallets or Solana Tracker)",
    "narrative_momentum": "Call activity in a narrative increased versus the previous period",
    "tracked_wallet_buy": "A wallet you follow bought a token (Helius)",
    "tracked_wallet_sell": "A wallet you follow sold a token (Helius)",
    "wallet_cluster": "Several profitable wallets entered the same token within a short window",
}


def emit(
    s: Session,
    *,
    event_type: str,
    dedupe_key: str,
    occurred_at: datetime,
    reason: str,
    mint: str | None = None,
    wallets: list[str] | None = None,
    narrative_id: int | None = None,
    details: dict | None = None,
    backfill: bool = False,
) -> ActivityEvent | None:
    if event_type not in EVENT_TYPES:
        raise ValueError(f"unknown event type {event_type}")
    exists = s.scalar(select(ActivityEvent.id).where(ActivityEvent.dedupe_key == dedupe_key))
    if exists:
        return None
    d = dict(details or {})
    if backfill:
        d["backfill"] = True
    ev = ActivityEvent(
        event_type=event_type,
        dedupe_key=dedupe_key,
        occurred_at=occurred_at,
        reason=reason,
        mint=mint,
        wallets=wallets or [],
        narrative_id=narrative_id,
        details=d,
    )
    s.add(ev)
    s.flush()
    return ev
