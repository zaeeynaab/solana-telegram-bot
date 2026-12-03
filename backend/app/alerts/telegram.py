"""Telegram alerts driven by activity events.

* Rules are stored in alert_rules (enabled flag + thresholds), all disabled by default.
* Each event is alerted at most once (alert_history.dedupe_key is unique); failed sends
  are retried up to MAX_ATTEMPTS on later runs.
* Events created during back-fill, or older than MAX_EVENT_AGE, are never alerted.
* The bot token is read from the environment and never logged or returned by the API.
"""
from __future__ import annotations

import html
import logging
from datetime import timedelta

import httpx
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import get_settings
from ..models import ActivityEvent, AlertHistory, AlertRule, Narrative, Token, utcnow

log = logging.getLogger("narrative_radar.alerts")
MAX_ATTEMPTS = 3
MAX_EVENT_AGE = timedelta(hours=24)
MAX_PER_RUN = 20

# alert_type -> (event_type, default params, description)
ALERT_TYPES: dict[str, dict] = {
    "new_call": {"event": "new_call", "params": {"max_tier": None, "min_alpha_score": 0},
                 "description": "New CORESIGHT call"},
    "smart_money_entry": {"event": "smart_money_entry", "params": {"min_smart_money": 20},
                          "description": "Multiple smart-money wallets in a token at call time"},
    "new_peak": {"event": "new_peak", "params": {"min_multiple": 3.0},
                 "description": "Called token reaches a new peak multiple"},
    "narrative_momentum": {"event": "narrative_momentum", "params": {"min_calls_24h": 3, "min_ratio": 2.0},
                           "description": "Increased call activity in a narrative"},
    "risk_flag": {"event": "risk_flag", "params": {}, "description": "Unusual risk readings on a new call"},
    "new_reject": {"event": "new_reject", "params": {}, "description": "CORESIGHT passed on a token (Pro)"},
    "new_smart_wallet": {"event": "new_smart_wallet", "params": {"min_total_profit_usd": 50000},
                         "description": "Newly discovered profitable wallet"},
    "tracked_wallet_buy": {"event": "tracked_wallet_buy", "params": {"min_quote_amount": 0},
                           "description": "A wallet you follow bought a token"},
    "tracked_wallet_sell": {"event": "tracked_wallet_sell", "params": {"min_quote_amount": 0},
                            "description": "A wallet you follow sold a token"},
    "wallet_cluster": {"event": "wallet_cluster", "params": {"min_wallets": 3},
                       "description": "Several profitable wallets bought the same token within a short window"},
}

# Enabled on a fresh install (owner's choice, 2026-11-29). Others start disabled.
DEFAULT_ENABLED = {"smart_money_entry", "new_peak", "narrative_momentum", "risk_flag", "new_smart_wallet",
                   "tracked_wallet_buy", "tracked_wallet_sell", "wallet_cluster"}

UNSUPPORTED_ALERTS: dict[str, str] = {}

# Rule defaults are migrated forward once per version so existing installs pick up new alert types.
RULES_VERSION = 2


def ensure_rules(s: Session) -> None:
    from ..util import get_setting, set_setting

    for t, spec in ALERT_TYPES.items():
        if s.get(AlertRule, t) is None:
            s.add(AlertRule(alert_type=t, enabled=t in DEFAULT_ENABLED, params=dict(spec["params"])))
    s.flush()
    if (get_setting(s, "alert_rules_version", 1) or 1) < RULES_VERSION:
        # v2: wallet discovery can find many wallets a day; raise the old $0 default to $50k
        r = s.get(AlertRule, "new_smart_wallet")
        if r is not None and float((r.params or {}).get("min_total_profit_usd", 0) or 0) == 0:
            r.params = {**(r.params or {}), "min_total_profit_usd": 50000}
        set_setting(s, "alert_rules_version", RULES_VERSION)
        s.flush()


def passes(rule: AlertRule, ev: ActivityEvent) -> bool:
    p = {**ALERT_TYPES[rule.alert_type]["params"], **(rule.params or {})}
    d = ev.details or {}
    t = rule.alert_type
    if t == "new_call":
        if p.get("max_tier") is not None and d.get("tier") is not None and d["tier"] > int(p["max_tier"]):
            return False
        return (d.get("alpha_score") or 0) >= float(p.get("min_alpha_score") or 0)
    if t == "smart_money_entry":
        return (d.get("smart_money_count") or 0) >= int(p.get("min_smart_money", 20))
    if t == "new_peak":
        return (d.get("peak_multiple") or 0) >= float(p.get("min_multiple", 3.0))
    if t == "new_smart_wallet":
        return (d.get("total_profit_usd") or 0) >= float(p.get("min_total_profit_usd") or 0)
    if t in ("tracked_wallet_buy", "tracked_wallet_sell"):
        return (d.get("quote_amount") or 0) >= float(p.get("min_quote_amount") or 0)
    if t == "wallet_cluster":
        return (d.get("wallet_count") or 0) >= int(p.get("min_wallets") or 0)
    return True


def format_message(s: Session, ev: ActivityEvent) -> str:
    title = ALERT_TYPES.get(ev.event_type, {}).get("description", ev.event_type)
    lines = [f"<b>{html.escape(title)}</b>", html.escape(ev.reason)]
    if ev.mint:
        tok = s.get(Token, ev.mint)
        name = f"{tok.symbol or ''} {tok.name or ''}".strip() if tok else ""
        lines.append(f"Token: {html.escape(name)} <code>{ev.mint}</code>")
    if ev.narrative_id:
        nar = s.get(Narrative, ev.narrative_id)
        if nar:
            lines.append(f"Narrative: {html.escape(nar.name)}")
    for w in ev.wallets[:5]:
        lines.append(f"Wallet: <code>{w}</code>")
    sig = (ev.details or {}).get("signature")
    if sig:
        lines.append(f'<a href="https://solscan.io/tx/{html.escape(str(sig))}">View transaction</a>')
    src = {"tracked_wallet_buy": "Helius", "tracked_wallet_sell": "Helius",
           "wallet_cluster": "Solana Tracker + Helius"}.get(ev.event_type)
    if ev.event_type == "new_smart_wallet" and (ev.details or {}).get("source") == "solanatracker":
        src = "Solana Tracker"
    lines.append(f"Time: {ev.occurred_at:%Y-%m-%d %H:%M} UTC · Source: {src or 'CORESIGHT'}")
    return "\n".join(lines)


async def send_telegram(text: str, *, transport: httpx.AsyncBaseTransport | None = None) -> None:
    st = get_settings()
    if not st.telegram_bot_token or not st.telegram_chat_id:
        raise RuntimeError("Telegram is not configured (TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID)")
    async with httpx.AsyncClient(timeout=15, transport=transport) as c:
        r = await c.post(
            f"https://api.telegram.org/bot{st.telegram_bot_token}/sendMessage",
            json={"chat_id": st.telegram_chat_id, "text": text, "parse_mode": "HTML",
                  "disable_web_page_preview": True},
        )
        if r.status_code != 200:
            try:
                desc = r.json().get("description", "")
            except ValueError:
                desc = ""
            raise RuntimeError(f"Telegram HTTP {r.status_code}: {desc}"[:300])


def telegram_configured() -> bool:
    st = get_settings()
    return bool(st.telegram_bot_token and st.telegram_chat_id)


async def dispatch(s: Session, *, transport: httpx.AsyncBaseTransport | None = None) -> dict:
    """Send pending alerts. Returns counts."""
    ensure_rules(s)
    if not telegram_configured():
        return {"sent": 0, "failed": 0, "skipped": "telegram not configured"}
    rules = {r.alert_type: r for r in s.scalars(select(AlertRule).where(AlertRule.enabled.is_(True)))}
    if not rules:
        return {"sent": 0, "failed": 0}
    by_event = {ALERT_TYPES[t]["event"]: r for t, r in rules.items()}
    cutoff = utcnow() - MAX_EVENT_AGE
    events = s.scalars(
        select(ActivityEvent)
        .where(ActivityEvent.event_type.in_(list(by_event)), ActivityEvent.created_at >= cutoff)
        .order_by(ActivityEvent.id)
    ).all()
    sent = failed = 0
    for ev in events:
        if sent + failed >= MAX_PER_RUN:
            break
        if (ev.details or {}).get("backfill"):
            continue
        rule = by_event[ev.event_type]
        if rule.updated_at and ev.created_at < rule.updated_at - timedelta(seconds=1) and not rule.params.get("include_before_enable"):
            continue  # don't flood with events that predate enabling the rule
        hist = s.scalar(select(AlertHistory).where(AlertHistory.dedupe_key == ev.dedupe_key))
        if hist and (hist.status == "sent" or hist.attempts >= MAX_ATTEMPTS):
            continue
        if not passes(rule, ev):
            continue
        text = format_message(s, ev)
        try:
            await send_telegram(text, transport=transport)
            status, err = "sent", None
            sent += 1
        except Exception as e:
            status, err = "failed", str(e)[:500]
            failed += 1
            log.warning("telegram send failed: %s", err)
        if hist:
            hist.status, hist.error, hist.attempts, hist.sent_at = status, err, hist.attempts + 1, utcnow()
        else:
            s.add(AlertHistory(alert_type=rule.alert_type, event_id=ev.id, dedupe_key=ev.dedupe_key,
                               message=text, status=status, error=err))
        s.commit()
    return {"sent": sent, "failed": failed}
