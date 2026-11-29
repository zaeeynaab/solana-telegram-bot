"""Narrative tracking.

Classification policy (see KNOWN_LIMITATIONS.md): CORESIGHT returns only a token's
name and symbol, which is not verified category metadata. Tokens therefore join a
narrative only by explicit user action. Keyword matches on name/symbol are shown
as *unverified suggestions* with the matched evidence; a user confirms or dismisses
each one. Narrative statistics count confirmed members only.
"""
from __future__ import annotations

import re
from collections import defaultdict
from datetime import datetime, timedelta
from statistics import mean

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..models import Call, Narrative, NarrativeSuggestionDismissal, NarrativeToken, Token, utcnow
from .events import emit

HIT_MULTIPLE = 2.0  # a measured call "hit" if its peak multiple is >= 2x (documented in ARCHITECTURE.md)

DEFAULT_NARRATIVES: list[tuple[str, str, list[str]]] = [
    ("AI Agents", "Autonomous agent tokens and agent frameworks", ["agent", "agents", "ai16z", "eliza", "autonomous"]),
    ("AI Infrastructure", "Compute, inference, model and data networks", ["gpu", "compute", "inference", "neural", "llm", "model"]),
    ("DePIN", "Decentralised physical infrastructure", ["depin", "helium", "hivemapper", "render", "network", "wireless"]),
    ("Real World Assets", "Tokenised real-world assets", ["rwa", "treasury", "estate", "gold", "bond"]),
    ("DeFi", "Lending, DEX, perps and yield", ["swap", "dex", "lend", "yield", "perp", "finance", "fi"]),
    ("Memecoins", "Community and meme tokens", ["meme", "dog", "cat", "inu", "pepe", "wif", "bonk", "frog"]),
    ("Gaming", "Games and metaverse", ["game", "gaming", "play", "quest", "arena"]),
    ("Prediction Markets", "Forecasting and betting markets", ["predict", "bet", "odds", "market"]),
    ("Restaking", "Liquid staking and restaking", ["restake", "restaking", "stake", "lst", "jito", "sol"]),
    ("Solana Ecosystem", "Solana-native infrastructure and community", ["solana", "sol", "saga", "phantom"]),
    ("Political and Social Narratives", "Politics, celebrities and social trends", ["trump", "maga", "vote", "president", "elon"]),
]


def seed_narratives(s: Session) -> int:
    existing = set(s.scalars(select(Narrative.name)))
    n = 0
    for name, desc, kws in DEFAULT_NARRATIVES:
        if name not in existing:
            s.add(Narrative(name=name, description=desc, keywords=kws, is_custom=False))
            n += 1
    s.flush()
    return n


def _match(keyword: str, text: str) -> bool:
    return bool(re.search(rf"(?<![a-z0-9]){re.escape(keyword.lower())}(?![a-z0-9])", text.lower()))


def suggestions(s: Session, narrative: Narrative, limit: int = 50) -> list[dict]:
    """Unverified keyword matches for tokens not yet in (or dismissed from) the narrative."""
    if not narrative.keywords:
        return []
    member = set(s.scalars(select(NarrativeToken.mint).where(NarrativeToken.narrative_id == narrative.id)))
    dismissed = set(
        s.scalars(
            select(NarrativeSuggestionDismissal.mint).where(NarrativeSuggestionDismissal.narrative_id == narrative.id)
        )
    )
    out = []
    for tok in s.scalars(select(Token).order_by(Token.first_seen_at.desc())):
        if tok.mint in member or tok.mint in dismissed:
            continue
        for kw in narrative.keywords:
            for field in ("name", "symbol"):
                val = getattr(tok, field) or ""
                if val and _match(kw, val):
                    out.append({"mint": tok.mint, "symbol": tok.symbol, "name": tok.name,
                                "evidence": f"{field} '{val}' matches keyword '{kw}'", "verified": False})
                    break
            else:
                continue
            break
        if len(out) >= limit:
            break
    return out


def _calls_for(s: Session, narrative_id: int) -> list[tuple[Token, Call | None]]:
    rows = s.execute(
        select(Token, Call)
        .join(NarrativeToken, NarrativeToken.mint == Token.mint)
        .outerjoin(Call, Call.mint == Token.mint)
        .where(NarrativeToken.narrative_id == narrative_id)
    ).all()
    return [(t, c) for t, c in rows]


def narrative_stats(s: Session, narrative: Narrative, now: datetime | None = None, timeline_days: int = 30) -> dict:
    now = now or utcnow()
    rows = _calls_for(s, narrative.id)
    calls = [c for _, c in rows if c is not None and c.called_at is not None]
    measured = [c for c in calls if c.outcome_status == "measured" and c.peak_multiple is not None]
    d24, d7 = now - timedelta(hours=24), now - timedelta(days=7)
    smc = [c.smart_money_count for c in calls if c.smart_money_count is not None]
    timeline: dict[str, dict] = defaultdict(lambda: {"calls": 0, "smart_money": 0})
    start = now - timedelta(days=timeline_days)
    for c in calls:
        if c.called_at >= start:
            k = c.called_at.strftime("%Y-%m-%d")
            timeline[k]["calls"] += 1
            timeline[k]["smart_money"] += c.smart_money_count or 0
    return {
        "id": narrative.id,
        "name": narrative.name,
        "description": narrative.description,
        "is_custom": narrative.is_custom,
        "keywords": narrative.keywords,
        "token_count": len(rows),
        "called_token_count": len(calls),
        "calls_24h": sum(1 for c in calls if c.called_at >= d24),
        "calls_7d": sum(1 for c in calls if c.called_at >= d7),
        "measured_calls": len(measured),
        "hit_rate": (sum(1 for c in measured if c.peak_multiple >= HIT_MULTIPLE) / len(measured)) if measured else None,
        "avg_peak_multiple": mean(c.peak_multiple for c in measured) if measured else None,
        "best_peak_multiple": max((c.peak_multiple for c in measured), default=None),
        "smart_money_total": sum(smc) if smc else None,
        "tokens_with_smart_money": sum(1 for v in smc if v > 0),
        "avg_alpha_score": mean(c.alpha_score for c in calls if c.alpha_score is not None)
        if any(c.alpha_score is not None for c in calls) else None,
        "last_call_at": max((c.called_at for c in calls), default=None),
        "timeline": [{"date": k, **v} for k, v in sorted(timeline.items())],
    }


def detect_momentum(s: Session, now: datetime | None = None, *, min_calls: int = 3, min_ratio: float = 2.0) -> int:
    """Emit narrative_momentum when calls in the last 24h >= min_calls and >= min_ratio x the prior 24h."""
    now = now or utcnow()
    d24, d48 = now - timedelta(hours=24), now - timedelta(hours=48)
    emitted = 0
    for nar in s.scalars(select(Narrative)):
        calls = [c for _, c in _calls_for(s, nar.id) if c is not None and c.called_at is not None]
        cur = [c for c in calls if c.called_at >= d24]
        prev = sum(1 for c in calls if d48 <= c.called_at < d24)
        if len(cur) >= min_calls and len(cur) >= min_ratio * max(prev, 1):
            ev = emit(
                s,
                event_type="narrative_momentum",
                dedupe_key=f"narrative_momentum:{nar.id}:{now:%Y-%m-%d}",
                occurred_at=now,
                narrative_id=nar.id,
                reason=(f"{nar.name}: {len(cur)} CORESIGHT calls on its tokens in the last 24h "
                        f"vs {prev} in the previous 24h."),
                details={"narrative": nar.name, "calls_24h": len(cur), "calls_prev_24h": prev,
                         "smart_money_24h": sum(c.smart_money_count or 0 for c in cur),
                         "mints": [c.mint for c in cur], "min_calls": min_calls, "min_ratio": min_ratio},
            )
            emitted += 1 if ev else 0
    return emitted


def narratives_for_mint(s: Session, mint: str) -> list[dict]:
    rows = s.execute(
        select(Narrative.id, Narrative.name, NarrativeToken.method, NarrativeToken.evidence)
        .join(NarrativeToken, NarrativeToken.narrative_id == Narrative.id)
        .where(NarrativeToken.mint == mint)
    ).all()
    return [{"id": i, "name": n, "method": m, "evidence": e} for i, n, m, e in rows]
