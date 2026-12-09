"""REST API consumed by the dashboard. Every number returned comes from stored CORESIGHT
records or user input; unavailable data is returned as null with an explanation."""
from __future__ import annotations

import csv
import io
import json
from datetime import timedelta

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import Response
from sqlalchemy import func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from .. import services
from ..alerts.telegram import ALERT_TYPES, UNSUPPORTED_ALERTS, ensure_rules, send_telegram, telegram_configured
from ..collectors.jobs import JOBS
from ..db import get_session
from ..engines.events import EVENT_TYPES
from ..engines.narratives import narrative_stats, narratives_for_mint, suggestions
from ..config import get_settings
from ..engines.ranking import PROFILE_FORMULA, PROFILE_SORTS, SORTS, score_profiles, score_wallets
from ..models import (
    ActivityEvent,
    AlertHistory,
    AlertRule,
    ApiRequestLog,
    Call,
    CallSnapshot,
    CollectionJob,
    Narrative,
    NarrativeSuggestionDismissal,
    NarrativeToken,
    Reject,
    SmartWallet,
    SmartWalletCall,
    StatsSnapshot,
    Token,
    TrackedWallet,
    ClusterParticipant,
    WalletCluster,
    WalletLabel,
    WalletNote,
    WalletProfile,
    WalletProfileSnapshot,
    WalletTokenEntry,
    WalletTrade,
    WebhookDelivery,
    Watchlist,
    WatchlistItem,
    utcnow,
)
from ..util import get_setting, is_solana_address, iso, set_setting
from . import schemas

router = APIRouter(prefix="/api")
S = Depends(get_session)

WALLET_DATA_NOTICE = (
    "Wallet buys and sells need a Helius API key (HELIUS_API_KEY), and wallet PnL needs a Solana Tracker "
    "API key (SOLANATRACKER_API_KEY). Neither is configured on this server yet."
)


# ------------------------------------------------------------------ serializers
def call_dict(c: Call | None) -> dict | None:
    if c is None:
        return None
    return {
        "called_at": iso(c.called_at), "visible_at": iso(c.visible_at), "tier": c.tier,
        "market_cap_at_call": c.market_cap_at_call, "liquidity_at_call": c.liquidity_at_call,
        "holders_at_call": c.holders_at_call, "alpha_score": c.alpha_score, "rug_ratio": c.rug_ratio,
        "bundler_rate": c.bundler_rate, "top10_rate": c.top10_rate, "smart_money_count": c.smart_money_count,
        "outcome": {"status": c.outcome_status, "peak_multiple": c.peak_multiple, "peak_market_cap": c.peak_market_cap,
                    "peak_at": iso(c.peak_at), "current_multiple": c.current_multiple, "measured_at": iso(c.measured_at)},
        "source_updated_at": iso(c.source_updated_at), "first_collected_at": iso(c.first_collected_at),
        "last_collected_at": iso(c.last_collected_at),
    }


def token_row(t: Token, c: Call | None) -> dict:
    return {"mint": t.mint, "symbol": t.symbol, "name": t.name, "source": t.source, "call": call_dict(c)}


def event_dict(e: ActivityEvent, tokens: dict[str, Token] | None = None, nars: dict[int, str] | None = None) -> dict:
    tok = (tokens or {}).get(e.mint) if e.mint else None
    return {
        "id": e.id, "event_type": e.event_type, "mint": e.mint,
        "token": {"symbol": tok.symbol, "name": tok.name} if tok else None,
        "wallets": e.wallets, "narrative_id": e.narrative_id,
        "narrative": (nars or {}).get(e.narrative_id) if e.narrative_id else None,
        "occurred_at": iso(e.occurred_at), "created_at": iso(e.created_at),
        "reason": e.reason, "details": e.details, "historical": bool((e.details or {}).get("backfill")),
    }


def _hydrate(s: Session, events: list[ActivityEvent]) -> list[dict]:
    mints = {e.mint for e in events if e.mint}
    tokens = {t.mint: t for t in s.scalars(select(Token).where(Token.mint.in_(mints)))} if mints else {}
    nars = dict(s.execute(select(Narrative.id, Narrative.name)).all())
    return [event_dict(e, tokens, nars) for e in events]


def _addr_or_400(v: str) -> str:
    if not is_solana_address(v):
        raise HTTPException(400, "not a valid Solana address")
    return v


# ------------------------------------------------------------------ status / overview
@router.get("/health")
def health():
    return {"ok": True}


@router.get("/status")
def status(s: Session = S):
    client = services.get_client()
    last_jobs = {}
    for name in services.ALL_JOBS:
        j = s.scalar(select(CollectionJob).where(CollectionJob.job_name == name).order_by(CollectionJob.id.desc()).limit(1))
        if j:
            last_jobs[name] = {"status": j.status, "started_at": iso(j.started_at), "finished_at": iso(j.finished_at),
                               "message": j.message, "requests": j.requests_made}
    month_start = utcnow().replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    return {
        "data": services.data_mode(),
        "coresight": {
            "plan": get_setting(s, "coresight_plan"),
            "delay_minutes": get_setting(s, "coresight_delay_minutes"),
            "api_version": get_setting(s, "coresight_api_version"),
            "rate_limit": client.state.rate_limit,
            "rate_remaining": client.state.rate_remaining,
            "requests_this_month": s.scalar(select(func.count(ApiRequestLog.id)).where(
                ApiRequestLog.created_at >= month_start, ApiRequestLog.path.like("/v1/%"))),
            "smart_wallets": get_setting(s, "smart_wallets_status"),
            "backfill_completed_at": get_setting(s, "calls_backfill_completed_at"),
        },
        "telegram_configured": telegram_configured(),
        "last_backup": get_setting(s, "last_backup"),
        "providers": services.providers_status(),
        "webhook": {"configured": bool(get_settings().coresight_webhook_secret),
                    "url": (get_settings().public_base_url.rstrip("/") + "/hooks/coresight") if get_settings().public_base_url else None,
                    "last": get_setting(s, "coresight_webhook_last"),
                    "received_total": s.scalar(select(func.count()).select_from(WebhookDelivery))},
        "jobs": last_jobs,
        "intervals_minutes": services.intervals(),
        "scheduler_running": services.scheduler is not None,
    }


@router.get("/overview")
def overview(s: Session = S):
    now = utcnow()
    d24 = now - timedelta(hours=24)
    nars = s.scalars(select(Narrative)).all()
    nstats = [narrative_stats(s, n, now) for n in nars]
    smart_tokens = s.execute(
        select(Token, Call).join(Call, Call.mint == Token.mint)
        .where(Call.smart_money_count > 0).order_by(Call.called_at.desc()).limit(10)
    ).all()
    recent_events = s.scalars(select(ActivityEvent).order_by(ActivityEvent.occurred_at.desc()).limit(15)).all()
    latest_stats = s.scalar(select(StatsSnapshot).order_by(StatsSnapshot.collected_at.desc()).limit(1))
    return {
        "counts": {
            "tracked_wallets": s.scalar(select(func.count()).select_from(TrackedWallet)),
            "smart_wallets": s.scalar(select(func.count()).select_from(SmartWallet))
            + s.scalar(select(func.count()).select_from(WalletProfile)),
            "tokens": s.scalar(select(func.count()).select_from(Token)),
            "calls": s.scalar(select(func.count()).select_from(Call)),
            "calls_24h": s.scalar(select(func.count()).select_from(Call).where(Call.called_at >= d24)),
            "calls_with_smart_money": s.scalar(select(func.count()).select_from(Call).where(Call.smart_money_count > 0)),
            "narratives": len(nars),
            "active_narratives": sum(1 for n in nstats if n["calls_7d"] > 0),
            "alerts_sent": s.scalar(select(func.count()).select_from(AlertHistory).where(AlertHistory.status == "sent")),
        },
        "latest_stats": None if not latest_stats else {
            "window": latest_stats.window, "calls": latest_stats.calls, "measured": latest_stats.measured,
            "win_rate": latest_stats.win_rate, "avg_peak_multiple": latest_stats.avg_peak_multiple,
            "median_peak_multiple": latest_stats.median_peak_multiple, "best_multiple": latest_stats.best_multiple,
            "measured_at": iso(latest_stats.measured_at), "collected_at": iso(latest_stats.collected_at)},
        "narratives": sorted(
            [{k: n[k] for k in ("id", "name", "token_count", "calls_24h", "calls_7d", "smart_money_total", "hit_rate")}
             for n in nstats], key=lambda n: (-n["calls_7d"], n["name"])),
        "smart_money_tokens": [token_row(t, c) for t, c in smart_tokens],
        "recent_events": _hydrate(s, list(recent_events)),
        "latest_alerts": [{"id": a.id, "alert_type": a.alert_type, "status": a.status, "sent_at": iso(a.sent_at),
                           "message": a.message} for a in s.scalars(select(AlertHistory).order_by(AlertHistory.id.desc()).limit(5))],
        "calls_timeline": _calls_timeline(s, now, 30),
        "data": services.data_mode(),
    }


def _calls_timeline(s: Session, now, days: int) -> list[dict]:
    start = now - timedelta(days=days)
    rows = s.execute(select(Call.called_at, Call.smart_money_count).where(Call.called_at >= start)).all()
    buckets: dict[str, dict] = {}
    for called_at, smc in rows:
        k = called_at.strftime("%Y-%m-%d")
        b = buckets.setdefault(k, {"date": k, "calls": 0, "smart_money": 0})
        b["calls"] += 1
        b["smart_money"] += smc or 0
    return sorted(buckets.values(), key=lambda b: b["date"])


@router.get("/stats")
def stats_history(window: str | None = None, s: Session = S):
    q = select(StatsSnapshot).order_by(StatsSnapshot.collected_at)
    if window:
        q = q.where(StatsSnapshot.window == window)
    return [{"window": r.window, "calls": r.calls, "measured": r.measured, "win_rate": r.win_rate,
             "avg_peak_multiple": r.avg_peak_multiple, "median_peak_multiple": r.median_peak_multiple,
             "best_multiple": r.best_multiple, "measured_at": iso(r.measured_at), "collected_at": iso(r.collected_at)}
            for r in s.scalars(q)]


# ------------------------------------------------------------------ narratives
def _narr_or_404(s: Session, nid: int) -> Narrative:
    n = s.get(Narrative, nid)
    if not n:
        raise HTTPException(404, "narrative not found")
    return n


@router.get("/narratives")
def list_narratives(s: Session = S):
    now = utcnow()
    return [narrative_stats(s, n, now, timeline_days=14) for n in s.scalars(select(Narrative).order_by(Narrative.name))]


@router.post("/narratives", status_code=201)
def create_narrative(body: schemas.NarrativeCreate, s: Session = S):
    n = Narrative(name=body.name.strip(), description=body.description,
                  keywords=[k.strip().lower() for k in body.keywords if k.strip()], is_custom=True)
    s.add(n)
    try:
        s.commit()
    except IntegrityError:
        s.rollback()
        raise HTTPException(409, "a narrative with this name already exists")
    return narrative_stats(s, n)


@router.patch("/narratives/{nid}")
def update_narrative(nid: int, body: schemas.NarrativeUpdate, s: Session = S):
    n = _narr_or_404(s, nid)
    if body.name is not None:
        n.name = body.name.strip()
    if body.description is not None:
        n.description = body.description
    if body.keywords is not None:
        n.keywords = [k.strip().lower() for k in body.keywords if k.strip()]
    try:
        s.commit()
    except IntegrityError:
        s.rollback()
        raise HTTPException(409, "a narrative with this name already exists")
    return narrative_stats(s, n)


@router.delete("/narratives/{nid}", status_code=204)
def delete_narrative(nid: int, s: Session = S):
    n = _narr_or_404(s, nid)
    s.delete(n)
    s.commit()


@router.get("/narratives/compare")
def compare_narratives(ids: str = Query(..., description="comma-separated narrative ids"), s: Session = S):
    out = []
    for raw in ids.split(","):
        if raw.strip().isdigit():
            n = s.get(Narrative, int(raw))
            if n:
                out.append(narrative_stats(s, n))
    return out


@router.get("/narratives/{nid}")
def narrative_detail(nid: int, s: Session = S):
    n = _narr_or_404(s, nid)
    rows = s.execute(
        select(Token, Call, NarrativeToken).join(NarrativeToken, NarrativeToken.mint == Token.mint)
        .outerjoin(Call, Call.mint == Token.mint).where(NarrativeToken.narrative_id == nid)
    ).all()
    mints = [t.mint for t, _, _ in rows]
    events = s.scalars(
        select(ActivityEvent).where(or_(ActivityEvent.mint.in_(mints), ActivityEvent.narrative_id == nid))
        .order_by(ActivityEvent.occurred_at.desc()).limit(50)
    ).all() if mints else s.scalars(select(ActivityEvent).where(ActivityEvent.narrative_id == nid).limit(50)).all()
    sw = s.execute(
        select(SmartWalletCall.wallet, func.count(), func.sum(SmartWalletCall.profit_usd))
        .where(SmartWalletCall.mint.in_(mints)).group_by(SmartWalletCall.wallet)
    ).all() if mints else []
    return {
        **narrative_stats(s, n),
        "tokens": sorted(
            [{**token_row(t, c), "method": nt.method, "evidence": nt.evidence, "added_at": iso(nt.created_at)}
             for t, c, nt in rows],
            key=lambda r: (r["call"] or {}).get("called_at") or "", reverse=True),
        "events": _hydrate(s, list(events)),
        "smart_wallets": [{"wallet": w, "calls": cnt, "realized_profit_usd": p} for w, cnt, p in sw],
        "wallet_data_notice": "Smart-wallet participation uses CORESIGHT smart_money_count at call time; "
                              "wallet identities appear only when /v1/smart-wallets provides them.",
    }


@router.get("/narratives/{nid}/suggestions")
def narrative_suggestions(nid: int, s: Session = S):
    return {"verified": False,
            "explanation": "Keyword matches on token name/symbol only. Names are not verified metadata; "
                           "confirm or dismiss each suggestion.",
            "suggestions": suggestions(s, _narr_or_404(s, nid))}


@router.post("/narratives/{nid}/tokens", status_code=201)
def add_token_to_narrative(nid: int, body: schemas.MintIn, s: Session = S):
    _narr_or_404(s, nid)
    if s.get(Token, body.mint) is None:
        s.add(Token(mint=body.mint, source="manual"))
        s.flush()
    if s.scalar(select(NarrativeToken).where(NarrativeToken.narrative_id == nid, NarrativeToken.mint == body.mint)):
        raise HTTPException(409, "token already in narrative")
    method = "suggestion_confirmed" if body.evidence else "manual"
    s.add(NarrativeToken(narrative_id=nid, mint=body.mint, method=method, evidence=body.evidence))
    s.commit()
    return {"ok": True, "method": method}


@router.delete("/narratives/{nid}/tokens/{mint}", status_code=204)
def remove_token_from_narrative(nid: int, mint: str, s: Session = S):
    row = s.scalar(select(NarrativeToken).where(NarrativeToken.narrative_id == nid, NarrativeToken.mint == mint))
    if not row:
        raise HTTPException(404, "token not in narrative")
    s.delete(row)
    s.commit()


@router.post("/narratives/{nid}/suggestions/dismiss", status_code=201)
def dismiss_suggestion(nid: int, body: schemas.MintIn, s: Session = S):
    _narr_or_404(s, nid)
    try:
        s.add(NarrativeSuggestionDismissal(narrative_id=nid, mint=body.mint))
        s.commit()
    except IntegrityError:
        s.rollback()
    return {"ok": True}


# ------------------------------------------------------------------ tokens
TOKEN_SORTS = {
    "called_at": Call.called_at.desc(),
    "smart_money": Call.smart_money_count.desc(),
    "peak_multiple": Call.peak_multiple.desc(),
    "alpha_score": Call.alpha_score.desc(),
    "market_cap": Call.market_cap_at_call.desc(),
}


@router.get("/tokens")
def list_tokens(q: str | None = None, sort: str = "called_at", narrative_id: int | None = None,
                min_smart_money: int | None = None, status: str | None = None,
                limit: int = Query(50, le=500), offset: int = 0, s: Session = S):
    stmt = select(Token, Call).outerjoin(Call, Call.mint == Token.mint)
    if q:
        like = f"%{q.strip()}%"
        stmt = stmt.where(or_(Token.symbol.ilike(like), Token.name.ilike(like), Token.mint == q.strip()))
    if narrative_id:
        stmt = stmt.join(NarrativeToken, NarrativeToken.mint == Token.mint).where(NarrativeToken.narrative_id == narrative_id)
    if min_smart_money is not None:
        stmt = stmt.where(Call.smart_money_count >= min_smart_money)
    if status:
        stmt = stmt.where(Call.outcome_status == status)
    total = s.scalar(select(func.count()).select_from(stmt.subquery()))
    order = TOKEN_SORTS.get(sort, TOKEN_SORTS["called_at"])
    rows = s.execute(stmt.order_by(order.nulls_last(), Token.first_seen_at.desc()).limit(limit).offset(offset)).all()
    return {"total": total, "items": [token_row(t, c) for t, c in rows]}


@router.get("/tokens/{mint}")
def token_detail(mint: str, s: Session = S):
    _addr_or_400(mint)
    t = s.get(Token, mint)
    if not t:
        raise HTTPException(404, "token not tracked. CORESIGHT data exists only for tokens it has called.")
    c = s.get(Call, mint)
    snaps = s.scalars(select(CallSnapshot).where(CallSnapshot.mint == mint).order_by(CallSnapshot.collected_at)).all()
    events = s.scalars(select(ActivityEvent).where(ActivityEvent.mint == mint).order_by(ActivityEvent.occurred_at.desc())).all()
    rejects = s.scalars(select(Reject).where(Reject.mint == mint)).all()
    sw = s.execute(select(SmartWalletCall, SmartWallet).join(SmartWallet, SmartWallet.wallet == SmartWalletCall.wallet)
                   .where(SmartWalletCall.mint == mint)).all()
    tracked = {w.address for w in s.scalars(select(TrackedWallet))}
    return {
        **token_row(t, c),
        "narratives": narratives_for_mint(s, mint),
        "history": [{"collected_at": iso(x.collected_at), "source_updated_at": iso(x.source_updated_at),
                     "endpoint": x.source_endpoint, "status": x.outcome_status, "peak_multiple": x.peak_multiple,
                     "current_multiple": x.current_multiple, "peak_market_cap": x.peak_market_cap} for x in snaps],
        "events": _hydrate(s, list(events)),
        "rejects": [{"id": r.id, "reason": r.reason, "rejected_at": iso(r.rejected_at)} for r in rejects],
        "smart_wallets": [{"wallet": w.wallet, "label": w.label, "profit_usd": swc.profit_usd,
                           "tracked": w.wallet in tracked} for swc, w in sw],
        "profitable_wallets": _token_wallets(s, mint),
        "wallet_trades": [{"wallet": tr.address, "side": tr.side, "token_amount": tr.token_amount,
                           "quote_amount": tr.quote_amount, "quote_symbol": tr.quote_symbol,
                           "block_time": iso(tr.block_time), "signature": tr.signature}
                          for tr in s.scalars(select(WalletTrade).where(WalletTrade.mint == mint)
                                              .order_by(WalletTrade.block_time.desc()).limit(100))],
        "wallet_clusters": [_cluster_dict(s, c) for c in s.scalars(
            select(WalletCluster).where(WalletCluster.mint == mint).order_by(WalletCluster.detected_at.desc()))],
        "unavailable": {
            "live_price": "CORESIGHT does not sell live prices.",
            "holders": "Only holders_at_call (a count) is provided.",
        },
    }


def _token_wallets(s: Session, mint: str) -> list[dict]:
    rows = s.execute(select(WalletTokenEntry, WalletProfile).join(WalletProfile, WalletProfile.address == WalletTokenEntry.address)
                     .where(WalletTokenEntry.mint == mint).order_by(WalletTokenEntry.first_buy_at)).all()
    tracked = {w.address for w in s.scalars(select(TrackedWallet))}
    return [{"wallet": e.address, "label": p.name, "realized_pnl": p.realized_pnl, "win_rate": p.win_rate,
             "first_buy_at": iso(e.first_buy_at), "buy_usd": e.buy_usd, "token_total": e.token_total,
             "roi": e.roi, "holding": e.holding, "tracked": e.address in tracked} for e, p in rows]


def _cluster_dict(s: Session, c) -> dict:
    parts = s.scalars(select(ClusterParticipant).where(ClusterParticipant.cluster_id == c.id)
                      .order_by(ClusterParticipant.entry_at)).all()
    tok = s.get(Token, c.mint)
    return {"id": c.id, "mint": c.mint, "symbol": tok.symbol if tok else None, "label": c.label,
            "window_minutes": c.window_minutes, "wallet_count": c.wallet_count,
            "first_entry_at": iso(c.first_entry_at), "last_entry_at": iso(c.last_entry_at),
            "time_difference_minutes": round((c.last_entry_at - c.first_entry_at).total_seconds() / 60, 1),
            "detected_at": iso(c.detected_at), "explanation": c.explanation,
            "narratives": narratives_for_mint(s, c.mint),
            "call": call_dict(s.get(Call, c.mint)),
            "participants": [{"wallet": p.address, "entry_at": iso(p.entry_at), "source": p.entry_source,
                              "realized_pnl": p.realized_pnl, "win_rate": p.win_rate} for p in parts]}


@router.get("/rejects")
def list_rejects(limit: int = Query(100, le=500), s: Session = S):
    return [{"id": r.id, "mint": r.mint, "symbol": r.symbol, "reason": r.reason, "rejected_at": iso(r.rejected_at),
             "alpha_score": r.alpha_score, "rug_ratio": r.rug_ratio, "top10_rate": r.top10_rate,
             "market_cap_at_reject": r.market_cap_at_reject, "outcome": r.outcome}
            for r in s.scalars(select(Reject).order_by(Reject.rejected_at.desc()).limit(limit))]


# ------------------------------------------------------------------ smart money
@router.get("/smart-wallets")
def list_smart_wallets(sort: str = "score", limit: int = Query(200, le=1000), s: Session = S):
    tracked = {w.address for w in s.scalars(select(TrackedWallet))}
    prows = score_profiles(list(s.scalars(select(WalletProfile))))
    prows.sort(key=PROFILE_SORTS.get(sort, PROFILE_SORTS["score"]), reverse=True)
    for r in prows:
        r["tracked"] = r["wallet"] in tracked
        for k in ("last_trade_at", "first_collected_at", "last_checked_at"):
            r[k] = iso(r[k])
    return {"status": get_setting(s, "smart_wallets_status"), "providers": services.providers_status(),
            "sorts": list(PROFILE_SORTS), "formula": PROFILE_FORMULA, "items": prows[:limit],
            "total": len(prows), "coresight": _coresight_smart_wallets(s, sort, tracked),
            "unavailable": [] if prows else ["Configure SOLANATRACKER_API_KEY to discover wallets"]}


def _coresight_smart_wallets(s: Session, sort: str, tracked: set) -> list[dict]:
    wallets = s.scalars(select(SmartWallet)).all()
    calls: dict[str, list] = {}
    for c in s.scalars(select(SmartWalletCall)):
        calls.setdefault(c.wallet, []).append(c)
    rows = score_wallets(wallets, calls)
    rows.sort(key=SORTS.get(sort if sort in SORTS else "score"), reverse=True)
    for r in rows:
        r["tracked"] = r["wallet"] in tracked
        r["first_collected_at"] = iso(r["first_collected_at"])
        r["last_checked_at"] = iso(r["last_checked_at"])
    return rows


def _wallet_intel(s: Session, address: str) -> dict:
    """Profile, token entries, recent trades and clusters for one wallet (all from stored data)."""
    prof = s.get(WalletProfile, address)
    entries = s.execute(select(WalletTokenEntry, Token).outerjoin(Token, Token.mint == WalletTokenEntry.mint)
                        .where(WalletTokenEntry.address == address).order_by(WalletTokenEntry.first_buy_at.desc())).all()
    trades = s.execute(select(WalletTrade, Token).outerjoin(Token, Token.mint == WalletTrade.mint)
                       .where(WalletTrade.address == address).order_by(WalletTrade.block_time.desc()).limit(100)).all()
    cl = s.execute(select(WalletCluster, ClusterParticipant).join(ClusterParticipant, ClusterParticipant.cluster_id == WalletCluster.id)
                   .where(ClusterParticipant.address == address).order_by(WalletCluster.detected_at.desc()).limit(50)).all()
    scored = score_profiles(list(s.scalars(select(WalletProfile))))
    mine = next((r for r in scored if r["wallet"] == address), None)
    if mine:
        for k in ("last_trade_at", "first_collected_at", "last_checked_at"):
            mine[k] = iso(mine[k])
    snaps = s.scalars(select(WalletProfileSnapshot).where(WalletProfileSnapshot.address == address)
                      .order_by(WalletProfileSnapshot.collected_at)).all()
    return {
        "profile": mine,
        "profile_history": [{"collected_at": iso(x.collected_at), "realized_pnl": x.realized_pnl, "win_rate": x.win_rate,
                             "total_pnl": x.total_pnl, "tokens_traded": x.tokens_traded} for x in snaps],
        "token_entries": [{"mint": e.mint, "symbol": t.symbol if t else None, "first_buy_at": iso(e.first_buy_at),
                           "last_trade_at": iso(e.last_trade_at), "buy_usd": e.buy_usd, "sell_usd": e.sell_usd,
                           "token_realized": e.token_realized, "token_unrealized": e.token_unrealized,
                           "token_total": e.token_total, "roi": e.roi, "holding": e.holding,
                           "called_by_coresight": s.get(Call, e.mint) is not None} for e, t in entries],
        "trades": [{"signature": tr.signature, "mint": tr.mint, "symbol": t.symbol if t else None, "side": tr.side,
                    "token_amount": tr.token_amount, "quote_amount": tr.quote_amount, "quote_symbol": tr.quote_symbol,
                    "protocol": tr.protocol, "block_time": iso(tr.block_time)} for tr, t in trades],
        "clusters": [{"id": c.id, "mint": c.mint, "label": c.label, "window_minutes": c.window_minutes,
                      "wallet_count": c.wallet_count, "entry_at": iso(p.entry_at), "detected_at": iso(c.detected_at)}
                     for c, p in cl],
        "narratives": sorted({n["name"] for e, _ in entries for n in narratives_for_mint(s, e.mint)}
                             | {n["name"] for tr, _ in trades for n in narratives_for_mint(s, tr.mint)}),
    }


@router.get("/smart-wallets/{address}")
def smart_wallet_detail(address: str, s: Session = S):
    _addr_or_400(address)
    w = s.get(SmartWallet, address)
    if not w and s.get(WalletProfile, address):
        intel = _wallet_intel(s, address)
        return {**intel["profile"], **intel, "calls": [], "history": intel["profile_history"],
                "tracked": s.get(TrackedWallet, address) is not None}
    if not w:
        raise HTTPException(404, "wallet not in CORESIGHT smart-wallet data")
    calls = s.scalars(select(SmartWalletCall).where(SmartWalletCall.wallet == address)).all()
    scored = score_wallets([w], {address: list(calls)})[0]
    from ..models import SmartWalletSnapshot

    snaps = s.scalars(select(SmartWalletSnapshot).where(SmartWalletSnapshot.wallet == address)
                      .order_by(SmartWalletSnapshot.collected_at)).all()
    return {**{k: (iso(v) if hasattr(v, "isoformat") else v) for k, v in scored.items()},
            "calls": [{"mint": c.mint, "symbol": c.symbol, "profit_usd": c.profit_usd} for c in calls],
            "history": [{"collected_at": iso(x.collected_at), "score": x.score, "calls_traded": x.calls_traded,
                         "total_profit_usd": x.total_profit_usd} for x in snaps],
            "narratives": sorted({n["name"] for c in calls for n in narratives_for_mint(s, c.mint)})}


# ------------------------------------------------------------------ clusters
CLUSTER_UNSUPPORTED = [
    {"signal": "Similar exit patterns", "reason": "Exit timing is stored per wallet but not yet compared across wallets."},
]


@router.get("/clusters")
def clusters(min_shared: int = Query(2, ge=2, le=20), min_smart_money: int = Query(3, ge=1, le=100),
             window: int = Query(30), min_wallets: int = Query(3, ge=2, le=50), s: Session = S):
    from ..engines.clusters import WINDOWS, co_trading, detect_synchronized

    if window not in WINDOWS:
        raise HTTPException(422, f"window must be one of {WINDOWS} minutes")
    # recompute for the chosen window from stored entries (no API calls), newest tokens first
    mints = list(dict.fromkeys(
        [m for m in s.scalars(select(WalletTokenEntry.mint).order_by(WalletTokenEntry.collected_at.desc()).limit(2000))]
        + [m for m in s.scalars(select(WalletTrade.mint).order_by(WalletTrade.block_time.desc()).limit(2000))]))[:300]
    synced = []
    for m in mints:
        r = detect_synchronized(s, m, window, min_wallets, persist=False)
        if r:
            tok = s.get(Token, m)
            synced.append({"mint": m, "symbol": tok.symbol if tok else r["symbol"], "label": r["label"],
                           "window_minutes": window, "wallet_count": len(r["participants"]),
                           "first_entry_at": iso(r["first_entry_at"]), "last_entry_at": iso(r["last_entry_at"]),
                           "time_difference_minutes": r["span_minutes"], "explanation": r["explanation"],
                           "narratives": narratives_for_mint(s, m), "call": call_dict(s.get(Call, m)),
                           "participants": [{"wallet": p["address"], "entry_at": iso(p["entry_at"]), "source": p["source"],
                                             "realized_pnl": p.get("realized_pnl"), "win_rate": p.get("win_rate"),
                                             "token_pnl": p.get("token_pnl")} for p in r["participants"]]})
    synced.sort(key=lambda c: c["last_entry_at"] or "", reverse=True)

    concentrated = s.execute(
        select(Token, Call).join(Call, Call.mint == Token.mint)
        .where(Call.smart_money_count >= min_smart_money).order_by(Call.called_at.desc()).limit(50)
    ).all()
    return {
        "windows": WINDOWS,
        "synchronized": synced,
        "detected": [_cluster_dict(s, c) for c in s.scalars(select(WalletCluster).order_by(WalletCluster.detected_at.desc()).limit(50))],
        "wallet_data_available": bool(get_settings().solanatracker_api_key or get_settings().helius_api_key),
        "co_trading": co_trading(s, min_shared=min_shared),
        "smart_money_concentration": [
            {**token_row(t, c),
             "explanation": f"{c.smart_money_count} smart-money wallets were in this token when CORESIGHT called it "
                            f"(CORESIGHT smart_money_count, threshold {min_smart_money}). Wallet identities are not provided."}
            for t, c in concentrated],
        "smart_wallets_available": bool((get_setting(s, "smart_wallets_status") or {}).get("available")),
        "unsupported": CLUSTER_UNSUPPORTED,
    }


# ------------------------------------------------------------------ tracked wallets
def _wallet_dict(s: Session, w: TrackedWallet) -> dict:
    sw = s.get(SmartWallet, w.address)
    prof = s.get(WalletProfile, w.address)
    last = s.execute(select(WalletTrade, Token).outerjoin(Token, Token.mint == WalletTrade.mint)
                     .where(WalletTrade.address == w.address).order_by(WalletTrade.block_time.desc()).limit(1)).first()
    return {"address": w.address, "name": w.name, "following": w.following, "created_at": iso(w.created_at),
            "labels": [l.label for l in w.labels],
            "notes": [{"id": n.id, "body": n.body, "created_at": iso(n.created_at)} for n in w.notes],
            "smart_wallet": None if not sw else {"label": sw.label, "total_profit_usd": sw.total_profit_usd,
                                                 "calls_traded": sw.calls_traded, "score": sw.score},
            "profile": None if not prof else {"realized_pnl": prof.realized_pnl, "win_rate": prof.win_rate,
                                              "roi": prof.roi, "tokens_traded": prof.tokens_traded},
            "trades": [] if not last else [{"side": last[0].side, "symbol": last[1].symbol if last[1] else None,
                                            "mint": last[0].mint, "block_time": iso(last[0].block_time)}],
            "activity_available": bool(get_settings().helius_api_key),
            "activity_notice": WALLET_DATA_NOTICE if not get_settings().helius_api_key else
            "Buys and sells are read from Helius in rotation; new trades appear within a few minutes.",
            "pnl_available": bool(get_settings().solanatracker_api_key)}


@router.get("/wallets")
def list_wallets(label: str | None = None, s: Session = S):
    ws = s.scalars(select(TrackedWallet).order_by(TrackedWallet.created_at.desc())).all()
    out = [_wallet_dict(s, w) for w in ws]
    return [w for w in out if not label or label in w["labels"]]


@router.post("/wallets", status_code=201)
def add_wallet(body: schemas.WalletCreate, s: Session = S):
    if s.get(TrackedWallet, body.address):
        raise HTTPException(409, "wallet already tracked")
    w = TrackedWallet(address=body.address, name=body.name)
    s.add(w)
    s.flush()
    for lab in {l.strip() for l in body.labels if l.strip()}:
        s.add(WalletLabel(address=w.address, label=lab[:64]))
    if body.note:
        s.add(WalletNote(address=w.address, body=body.note))
    s.commit()
    s.refresh(w)
    return _wallet_dict(s, w)


def _wallet_or_404(s: Session, address: str) -> TrackedWallet:
    w = s.get(TrackedWallet, address)
    if not w:
        raise HTTPException(404, "wallet not tracked")
    return w


@router.get("/wallets/{address}")
def get_wallet(address: str, s: Session = S):
    return {**_wallet_dict(s, _wallet_or_404(s, address)), **_wallet_intel(s, address)}


@router.patch("/wallets/{address}")
def update_wallet(address: str, body: schemas.WalletUpdate, s: Session = S):
    w = _wallet_or_404(s, address)
    if body.name is not None:
        w.name = body.name
    if body.following is not None:
        w.following = body.following
    if body.labels is not None:
        for l in list(w.labels):
            s.delete(l)
        s.flush()
        for lab in {l.strip() for l in body.labels if l.strip()}:
            s.add(WalletLabel(address=w.address, label=lab[:64]))
    s.commit()
    s.refresh(w)
    return _wallet_dict(s, w)


@router.delete("/wallets/{address}", status_code=204)
def delete_wallet(address: str, s: Session = S):
    s.delete(_wallet_or_404(s, address))
    s.commit()


@router.post("/wallets/{address}/notes", status_code=201)
def add_note(address: str, body: schemas.NoteIn, s: Session = S):
    w = _wallet_or_404(s, address)
    s.add(WalletNote(address=w.address, body=body.body))
    s.commit()
    s.refresh(w)
    return _wallet_dict(s, w)


@router.delete("/wallets/{address}/notes/{note_id}", status_code=204)
def delete_note(address: str, note_id: int, s: Session = S):
    n = s.get(WalletNote, note_id)
    if not n or n.address != address:
        raise HTTPException(404, "note not found")
    s.delete(n)
    s.commit()


# ------------------------------------------------------------------ watchlists
def _wl_dict(s: Session, w: Watchlist) -> dict:
    items = []
    for it in w.items:
        if w.kind == "token":
            t = s.get(Token, it.ref)
            c = s.get(Call, it.ref)
            items.append({"ref": it.ref, "token": token_row(t, c) if t else None})
        else:
            tw = s.get(TrackedWallet, it.ref)
            sw = s.get(SmartWallet, it.ref)
            items.append({"ref": it.ref, "name": tw.name if tw else None,
                          "smart_wallet_label": sw.label if sw else None})
    return {"id": w.id, "name": w.name, "kind": w.kind, "items": items}


@router.get("/watchlists")
def list_watchlists(s: Session = S):
    return [_wl_dict(s, w) for w in s.scalars(select(Watchlist).order_by(Watchlist.name))]


@router.post("/watchlists", status_code=201)
def create_watchlist(body: schemas.WatchlistCreate, s: Session = S):
    w = Watchlist(name=body.name.strip(), kind=body.kind)
    s.add(w)
    try:
        s.commit()
    except IntegrityError:
        s.rollback()
        raise HTTPException(409, "watchlist name already exists")
    return _wl_dict(s, w)


@router.delete("/watchlists/{wid}", status_code=204)
def delete_watchlist(wid: int, s: Session = S):
    w = s.get(Watchlist, wid)
    if not w:
        raise HTTPException(404, "watchlist not found")
    s.delete(w)
    s.commit()


@router.post("/watchlists/{wid}/items", status_code=201)
def add_watch_item(wid: int, body: schemas.WatchlistItemIn, s: Session = S):
    w = s.get(Watchlist, wid)
    if not w:
        raise HTTPException(404, "watchlist not found")
    try:
        s.add(WatchlistItem(watchlist_id=wid, ref=body.ref))
        s.commit()
    except IntegrityError:
        s.rollback()
        raise HTTPException(409, "already in watchlist")
    s.refresh(w)
    return _wl_dict(s, w)


@router.delete("/watchlists/{wid}/items/{ref}", status_code=204)
def remove_watch_item(wid: int, ref: str, s: Session = S):
    it = s.scalar(select(WatchlistItem).where(WatchlistItem.watchlist_id == wid, WatchlistItem.ref == ref))
    if not it:
        raise HTTPException(404, "item not found")
    s.delete(it)
    s.commit()


# ------------------------------------------------------------------ feed
@router.get("/feed")
def feed(event_type: str | None = None, mint: str | None = None, narrative_id: int | None = None,
         wallet: str | None = None, include_historical: bool = True, before_id: int | None = None,
         limit: int = Query(50, le=200), s: Session = S):
    q = select(ActivityEvent)
    if event_type:
        q = q.where(ActivityEvent.event_type.in_(event_type.split(",")))
    if mint:
        q = q.where(ActivityEvent.mint == mint)
    if narrative_id:
        mints = list(s.scalars(select(NarrativeToken.mint).where(NarrativeToken.narrative_id == narrative_id)))
        q = q.where(or_(ActivityEvent.narrative_id == narrative_id, ActivityEvent.mint.in_(mints)))
    if before_id:
        q = q.where(ActivityEvent.id < before_id)
    rows = s.scalars(q.order_by(ActivityEvent.occurred_at.desc(), ActivityEvent.id.desc()).limit(limit * 3 if wallet or not include_historical else limit)).all()
    if wallet:
        rows = [e for e in rows if wallet in (e.wallets or [])]
    if not include_historical:
        rows = [e for e in rows if not (e.details or {}).get("backfill")]
    return {"event_types": EVENT_TYPES, "items": _hydrate(s, rows[:limit])}


# ------------------------------------------------------------------ alerts
@router.get("/alerts/rules")
def alert_rules(s: Session = S):
    ensure_rules(s)
    s.commit()
    rules = {r.alert_type: r for r in s.scalars(select(AlertRule))}
    return {
        "telegram_configured": telegram_configured(),
        "wallet_group_configured": bool(get_settings().telegram_wallet_chat_id),
        "rules": [{"alert_type": t, "description": spec["description"], "enabled": rules[t].enabled,
                   "params": {**spec["params"], **(rules[t].params or {})}} for t, spec in ALERT_TYPES.items()],
        "unsupported": [{"alert_type": k, "reason": v} for k, v in UNSUPPORTED_ALERTS.items()],
    }


@router.put("/alerts/rules/{alert_type}")
def update_alert_rule(alert_type: str, body: schemas.AlertRuleUpdate, s: Session = S):
    if alert_type not in ALERT_TYPES:
        raise HTTPException(404, "unknown or unsupported alert type")
    ensure_rules(s)
    r = s.get(AlertRule, alert_type)
    if body.enabled is not None:
        r.enabled = body.enabled
    if body.params is not None:
        allowed = set(ALERT_TYPES[alert_type]["params"])
        bad = set(body.params) - allowed
        if bad:
            raise HTTPException(422, f"unknown parameters: {sorted(bad)}")
        r.params = {**(r.params or {}), **body.params}
    r.updated_at = utcnow()
    s.commit()
    return {"alert_type": alert_type, "enabled": r.enabled, "params": r.params}


@router.get("/alerts/history")
def alert_history(limit: int = Query(100, le=500), s: Session = S):
    return [{"id": a.id, "alert_type": a.alert_type, "status": a.status, "error": a.error, "attempts": a.attempts,
             "sent_at": iso(a.sent_at), "message": a.message, "event_id": a.event_id}
            for a in s.scalars(select(AlertHistory).order_by(AlertHistory.id.desc()).limit(limit))]


@router.post("/alerts/test")
async def alert_test(target: str = Query("main", pattern="^(main|wallet)$")):
    if not telegram_configured():
        raise HTTPException(400, "Telegram is not configured on the server (TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID).")
    chat = None
    if target == "wallet":
        chat = get_settings().telegram_wallet_chat_id
        if not chat:
            raise HTTPException(400, "No wallet alerts group is set (TELEGRAM_WALLET_CHAT_ID). Run set_keys.sh, option 8.")
    try:
        await send_telegram("<b>Narrative Radar</b>\n" + ("👛 Test: wallet buy/sell alerts will arrive in this group."
                            if target == "wallet" else "Test alert: Telegram delivery works."), chat_id=chat)
    except Exception as e:
        raise HTTPException(502, str(e))
    return {"ok": True}


@router.post("/alerts/dispatch")
async def alert_dispatch():
    return await services.run_alerts()


# ------------------------------------------------------------------ collection / ops
@router.post("/backup/run")
async def backup_run():
    r = await services.run_backup()
    if not r.get("ok"):
        raise HTTPException(502, r.get("message") or "backup failed")
    return r


@router.get("/backup/download")
def backup_download():
    import os
    import shutil

    from fastapi.responses import FileResponse
    from starlette.background import BackgroundTask

    from ..backup import download_backup_file

    try:
        path = download_backup_file()
    except RuntimeError as e:
        raise HTTPException(400, str(e))
    return FileResponse(path, media_type="application/gzip", filename=os.path.basename(path),
                        background=BackgroundTask(shutil.rmtree, os.path.dirname(path), True))


@router.get("/jobs")
def jobs(limit: int = Query(50, le=500), s: Session = S):
    return [{"id": j.id, "job_name": j.job_name, "status": j.status, "started_at": iso(j.started_at),
             "finished_at": iso(j.finished_at), "requests": j.requests_made, "fetched": j.records_fetched,
             "new": j.records_new, "message": j.message}
            for j in s.scalars(select(CollectionJob).order_by(CollectionJob.id.desc()).limit(limit))]


@router.post("/jobs/{name}/run")
async def run_job_now(name: str):
    if name not in services.ALL_JOBS:
        raise HTTPException(404, f"unknown job; one of {sorted(services.ALL_JOBS)}")
    return await services.run_named(name)


@router.get("/requests")
def request_log(limit: int = Query(100, le=1000), s: Session = S):
    month_start = utcnow().replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    by_path = s.execute(select(ApiRequestLog.path, func.count()).where(ApiRequestLog.created_at >= month_start)
                        .group_by(ApiRequestLog.path)).all()
    return {
        "month_total": sum(c for _, c in by_path),
        "month_by_path": {p: c for p, c in by_path},
        "recent": [{"method": r.method, "path": r.path, "params": r.params, "status": r.status_code,
                    "error": r.error_code, "ms": r.duration_ms, "rate_remaining": r.rate_remaining,
                    "attempt": r.attempt, "at": iso(r.created_at)}
                   for r in s.scalars(select(ApiRequestLog).order_by(ApiRequestLog.id.desc()).limit(limit))],
    }


@router.get("/settings")
def get_settings_api(s: Session = S):
    from ..collectors.ingest import thresholds

    from ..collectors.wallets import discovery_settings

    return {"intervals_minutes": services.intervals(), "min_intervals_minutes": services.MIN_INTERVALS,
            "event_thresholds": thresholds(s), "wallet_discovery": discovery_settings(s)}


@router.put("/settings")
def put_settings_api(body: schemas.SettingsUpdate, s: Session = S):
    from ..collectors.ingest import DEFAULT_THRESHOLDS, thresholds

    if body.intervals is not None:
        bad = set(body.intervals) - set(services.INTERVAL_KEYS)
        if bad:
            raise HTTPException(422, f"unknown jobs: {sorted(bad)}")
        for k, v in body.intervals.items():
            if v < services.MIN_INTERVALS[k]:
                raise HTTPException(422, f"{k} interval must be >= {services.MIN_INTERVALS[k]} minutes")
        set_setting(s, "intervals", {**(get_setting(s, "intervals", {}) or {}), **body.intervals})
    if body.wallet_discovery is not None:
        from ..collectors.wallets import DISCOVERY_DEFAULTS, discovery_settings
        from ..engines.clusters import WINDOWS

        bad = set(body.wallet_discovery) - set(DISCOVERY_DEFAULTS)
        if bad:
            raise HTTPException(422, f"unknown discovery settings: {sorted(bad)}")
        if "cluster_window_minutes" in body.wallet_discovery and int(body.wallet_discovery["cluster_window_minutes"]) not in WINDOWS:
            raise HTTPException(422, f"cluster_window_minutes must be one of {WINDOWS}")
        if "tokens_per_run" in body.wallet_discovery and not 1 <= body.wallet_discovery["tokens_per_run"] <= 10:
            raise HTTPException(422, "tokens_per_run must be 1-10")
        set_setting(s, "wallet_discovery", {**discovery_settings(s), **body.wallet_discovery})
    if body.event_thresholds is not None:
        bad = set(body.event_thresholds) - set(DEFAULT_THRESHOLDS)
        if bad:
            raise HTTPException(422, f"unknown thresholds: {sorted(bad)}")
        set_setting(s, "event_thresholds", {**thresholds(s), **body.event_thresholds})
    s.commit()
    services.reschedule()
    return get_settings_api(s)


# ------------------------------------------------------------------ exports
def _export_rows(s: Session, dataset: str) -> list[dict]:
    if dataset == "calls":
        return [{"mint": t.mint, "symbol": t.symbol, "name": t.name, **{k: v for k, v in (call_dict(c) or {}).items() if k != "outcome"},
                 **{f"outcome_{k}": v for k, v in ((call_dict(c) or {}).get("outcome") or {}).items()}}
                for t, c in s.execute(select(Token, Call).join(Call, Call.mint == Token.mint).order_by(Call.called_at))]
    if dataset == "call_snapshots":
        return [{"mint": x.mint, "collected_at": iso(x.collected_at), "source_updated_at": iso(x.source_updated_at),
                 "endpoint": x.source_endpoint, "status": x.outcome_status, "peak_multiple": x.peak_multiple,
                 "peak_market_cap": x.peak_market_cap, "current_multiple": x.current_multiple,
                 "measured_at": iso(x.measured_at)} for x in s.scalars(select(CallSnapshot).order_by(CallSnapshot.id))]
    if dataset == "rejects":
        return [
            {"id": r.id, "mint": r.mint, "symbol": r.symbol, "reason": r.reason, "rejected_at": iso(r.rejected_at),
             "alpha_score": r.alpha_score, "rug_ratio": r.rug_ratio, "top10_rate": r.top10_rate,
             "market_cap_at_reject": r.market_cap_at_reject, "collected_at": iso(r.first_collected_at)}
            for r in s.scalars(select(Reject).order_by(Reject.rejected_at))]
    if dataset == "stats":
        return stats_history(None, s)
    if dataset == "smart_wallets":
        return [{"wallet": w.wallet, "label": w.label, "score": w.score, "calls_traded": w.calls_traded,
                 "total_profit_usd": w.total_profit_usd, "tags": ",".join(w.tags or []),
                 "first_collected_at": iso(w.first_collected_at), "last_checked_at": iso(w.last_checked_at)}
                for w in s.scalars(select(SmartWallet))]
    if dataset == "events":
        return [{**{k: v for k, v in event_dict(e).items() if k not in ("details", "token", "wallets")},
                 "wallets": ",".join(e.wallets or []), "details": json.dumps(e.details)}
                for e in s.scalars(select(ActivityEvent).order_by(ActivityEvent.occurred_at))]
    if dataset == "narratives":
        return [{"narrative": n.name, "mint": nt.mint, "method": nt.method, "evidence": nt.evidence,
                 "added_at": iso(nt.created_at)}
                for n, nt in s.execute(select(Narrative, NarrativeToken).join(NarrativeToken, NarrativeToken.narrative_id == Narrative.id))]
    if dataset == "alerts":
        return alert_history(limit=500, s=s)
    if dataset == "wallet_profiles":
        rows = score_profiles(list(s.scalars(select(WalletProfile))))
        return [{**{k: v for k, v in r.items() if k not in ("factors", "tags")}, "tags": ",".join(r["tags"] or []),
                 "factors": json.dumps(r["factors"])} for r in rows]
    if dataset == "wallet_trades":
        return [{"wallet": t.address, "signature": t.signature, "mint": t.mint, "side": t.side,
                 "token_amount": t.token_amount, "quote_amount": t.quote_amount, "quote_symbol": t.quote_symbol,
                 "protocol": t.protocol, "block_time": iso(t.block_time), "source": t.source}
                for t in s.scalars(select(WalletTrade).order_by(WalletTrade.block_time))]
    if dataset == "wallet_token_entries":
        return [{"wallet": e.address, "mint": e.mint, "first_buy_at": iso(e.first_buy_at), "last_trade_at": iso(e.last_trade_at),
                 "buy_usd": e.buy_usd, "sell_usd": e.sell_usd, "token_realized": e.token_realized,
                 "token_unrealized": e.token_unrealized, "roi": e.roi, "collected_at": iso(e.collected_at)}
                for e in s.scalars(select(WalletTokenEntry))]
    if dataset == "wallet_clusters":
        return [{**{k: v for k, v in _cluster_dict(s, c).items() if k not in ("participants", "call", "narratives")},
                 "participants": ",".join(p["wallet"] for p in _cluster_dict(s, c)["participants"])}
                for c in s.scalars(select(WalletCluster).order_by(WalletCluster.detected_at))]
    raise HTTPException(404, "unknown dataset")


EXPORT_DATASETS = ["calls", "call_snapshots", "rejects", "stats", "smart_wallets", "events", "narratives", "alerts",
                   "wallet_profiles", "wallet_trades", "wallet_token_entries", "wallet_clusters"]


@router.get("/export/{dataset}.{fmt}")
def export(dataset: str, fmt: str, s: Session = S):
    if fmt not in ("csv", "json"):
        raise HTTPException(400, "format must be csv or json")
    rows = _export_rows(s, dataset)
    fname = f"narrative_radar_{dataset}_{utcnow():%Y%m%d_%H%M}.{fmt}"
    headers = {"Content-Disposition": f'attachment; filename="{fname}"'}
    if fmt == "json":
        return Response(json.dumps({"dataset": dataset, "exported_at": iso(utcnow()), "source": "CORESIGHT API + user input",
                                    "rows": rows}, default=str, indent=2), media_type="application/json", headers=headers)
    buf = io.StringIO()
    fields = sorted({k for r in rows for k in r}) if rows else ["empty"]
    w = csv.DictWriter(buf, fieldnames=fields)
    w.writeheader()
    for r in rows:
        w.writerow({k: (json.dumps(v) if isinstance(v, (dict, list)) else v) for k, v in r.items()})
    return Response(buf.getvalue(), media_type="text/csv", headers=headers)
