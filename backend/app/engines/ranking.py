"""Transparent wallet ranking for CORESIGHT smart wallets.

Inputs are limited to what /v1/smart-wallets provides: realized profit per
CORESIGHT call (source_calls[].profit_usd), calls traded, and freshness. The
API provides no win rate, no unrealized PnL and no trade history, so those are
not scored. Unrealized gains are never rewarded.

Score (0–100) = profit (40) + breadth (30) + consistency (20) + recency (10)
  profit      = 40 * log10(1 + total_realized_usd) / log10(1 + max_total_realized_usd across ranked wallets)
  breadth     = 30 * min(calls_traded, 10) / 10
  consistency = 20 * (profitable calls / calls with a profit value)
  recency     = 10 if last_checked_at within 7 days, linearly to 0 at 60 days
Minimum data to be ranked: calls_traded >= 2 and a non-null total realized profit.
"""
from __future__ import annotations

import math
from datetime import datetime

from ..models import SmartWallet, SmartWalletCall, utcnow

MIN_CALLS = 2


def score_wallets(wallets: list[SmartWallet], calls_by_wallet: dict[str, list[SmartWalletCall]],
                  now: datetime | None = None) -> list[dict]:
    now = now or utcnow()
    eligible = [w for w in wallets if (w.calls_traded or 0) >= MIN_CALLS and w.total_profit_usd is not None]
    max_profit = max((max(w.total_profit_usd, 0) for w in eligible), default=0)
    out = []
    for w in wallets:
        calls = calls_by_wallet.get(w.wallet, [])
        with_profit = [c for c in calls if c.profit_usd is not None]
        row = {
            "wallet": w.wallet,
            "label": w.label,
            "coresight_score": w.score,
            "calls_traded": w.calls_traded,
            "total_realized_profit_usd": w.total_profit_usd,
            "avg_realized_profit_per_call": (w.total_profit_usd / w.calls_traded)
            if w.total_profit_usd is not None and w.calls_traded else None,
            "tags": w.tags,
            "flags": w.flags,
            "first_collected_at": w.first_collected_at,
            "last_checked_at": w.last_checked_at,
            "ranked": w in eligible,
        }
        if w not in eligible:
            row.update(score=None, factors=None,
                       not_ranked_reason=f"Needs at least {MIN_CALLS} CORESIGHT calls with realized profit data.")
            out.append(row)
            continue
        profit = 40 * (math.log10(1 + max(w.total_profit_usd, 0)) / math.log10(1 + max_profit)) if max_profit > 0 else 0
        breadth = 30 * min(w.calls_traded, 10) / 10
        consistency = 20 * (sum(1 for c in with_profit if c.profit_usd > 0) / len(with_profit)) if with_profit else 0
        if w.last_checked_at is None:
            recency = 0.0
        else:
            age = (now - w.last_checked_at).total_seconds() / 86400
            recency = 10.0 if age <= 7 else max(0.0, 10 * (60 - age) / 53)
        factors = {"profit": round(profit, 2), "breadth": round(breadth, 2),
                   "consistency": round(consistency, 2), "recency": round(recency, 2)}
        row.update(score=round(sum(factors.values()), 2), factors=factors, not_ranked_reason=None)
        out.append(row)
    return out


SORTS = {
    "score": lambda r: (r["score"] is not None, r["score"] or 0),
    "realized_pnl": lambda r: (r["total_realized_profit_usd"] is not None, r["total_realized_profit_usd"] or 0),
    "activity": lambda r: r["calls_traded"] or 0,
    "recent": lambda r: r["first_collected_at"] or datetime.min,
    "avg_profit": lambda r: (r["avg_realized_profit_per_call"] is not None, r["avg_realized_profit_per_call"] or 0),
}


# ------------------------------------------------------------------ Solana Tracker wallet profiles
PROFILE_FORMULA = (
    "score (0-100) = profit 35 + win rate 25 + sample size 15 + ROI 15 + recency 10. "
    "profit = 35 x log10(1+realized USD) / log10(1+max realized among ranked wallets); "
    "win rate = 25 x win%/100 (closed positions; 0 until the full PnL summary is fetched); "
    "sample = 15 x min(closed positions or tokens traded, 50)/50; "
    "ROI = 15 x min(max(realized/invested, 0), 1); "
    "recency = 10 if last trade <= 7 days ago, falling to 0 at 60 days (5 if unknown). "
    "Minimum data: realized PnL known and >= 10 tokens traded. Unrealized PnL is never scored."
)
PROFILE_MIN_TOKENS = 10


def score_profiles(profiles: list, now: datetime | None = None) -> list[dict]:
    now = now or utcnow()
    eligible = [p for p in profiles if p.realized_pnl is not None and (p.tokens_traded or 0) >= PROFILE_MIN_TOKENS]
    max_r = max((max(p.realized_pnl, 0) for p in eligible), default=0)
    out = []
    for p in profiles:
        row = {
            "wallet": p.address, "source": p.source, "label": p.name, "identity_type": p.identity_type, "tags": p.tags or [],
            "realized_pnl": p.realized_pnl, "unrealized_pnl": p.unrealized_pnl, "total_pnl": p.total_pnl,
            "invested": p.invested, "roi": p.roi, "win_rate": p.win_rate, "closed_positions": p.closed_positions,
            "winning_positions": p.winning_positions, "losing_positions": p.losing_positions,
            "tokens_traded": p.tokens_traded, "total_trades": p.total_trades, "avg_hold_secs": p.avg_hold_secs,
            "last_trade_at": p.last_trade_at, "first_collected_at": p.first_discovered_at,
            "last_checked_at": p.last_checked_at, "detail_level": p.detail_level, "discovered_via_mint": p.discovered_via_mint,
            "ranked": p in eligible,
        }
        if p not in eligible:
            row.update(score=None, factors=None,
                       not_ranked_reason=f"Needs realized PnL and at least {PROFILE_MIN_TOKENS} tokens traded.")
            out.append(row)
            continue
        profit = 35 * math.log10(1 + max(p.realized_pnl, 0)) / math.log10(1 + max_r) if max_r > 0 else 0
        win = 25 * (p.win_rate or 0) / 100
        sample = 15 * min(p.closed_positions or p.tokens_traded or 0, 50) / 50
        roi = 15 * min(max((p.realized_pnl / p.invested) if p.invested else 0, 0), 1)
        if p.last_trade_at is None:
            recency = 5.0
        else:
            age = (now - p.last_trade_at).total_seconds() / 86400
            recency = 10.0 if age <= 7 else max(0.0, 10 * (60 - age) / 53)
        factors = {"profit": round(profit, 2), "win_rate": round(win, 2), "sample": round(sample, 2),
                   "roi": round(roi, 2), "recency": round(recency, 2)}
        row.update(score=round(sum(factors.values()), 2), factors=factors,
                   not_ranked_reason=None if p.win_rate is not None else "Win rate pending (full PnL summary not fetched yet).")
        out.append(row)
    return out


PROFILE_SORTS = {
    "score": lambda r: (r["score"] is not None, r["score"] or 0),
    "realized_pnl": lambda r: (r["realized_pnl"] is not None, r["realized_pnl"] or 0),
    "win_rate": lambda r: (r["win_rate"] is not None, r["win_rate"] or 0),
    "roi": lambda r: (r["roi"] is not None, r["roi"] or 0),
    "activity": lambda r: r["total_trades"] or 0,
    "recent": lambda r: r["first_collected_at"] or datetime.min,
    "recent_activity": lambda r: r["last_trade_at"] or datetime.min,
}
