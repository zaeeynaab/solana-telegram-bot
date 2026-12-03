"""Repeated co-trading detection from CORESIGHT smart-wallet data.

What CORESIGHT provides: for each smart wallet, the list of CORESIGHT calls it
profited on (source_calls). No buy/sell timestamps are provided.

What can be detected: pairs/groups of wallets that repeatedly profited on the
same tokens ("Repeated co-trading"). What cannot: synchronized entries within a
time window, or similar entry/exit timing. Those need per-wallet trade timestamps.

A co-trading group is reported with its evidence (the shared tokens and each
wallet's realized profit on them). It never claims common ownership.
"""
from __future__ import annotations

from collections import defaultdict
from datetime import timedelta
from itertools import combinations

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..models import SmartWallet, SmartWalletCall, Token

LABEL = "Repeated co-trading"


def co_trading(s: Session, min_shared: int = 2, limit: int = 100) -> list[dict]:
    from ..models import WalletTokenEntry

    by_wallet: dict[str, dict[str, float | None]] = defaultdict(dict)
    for c in s.scalars(select(SmartWalletCall)):
        by_wallet[c.wallet][c.mint] = c.profit_usd
    for e in s.scalars(select(WalletTokenEntry)):  # Solana Tracker: token PnL of profitable wallets
        if (e.token_total or 0) > 0:
            by_wallet[e.address].setdefault(e.mint, e.token_total)
    pairs = []
    for a, b in combinations(sorted(by_wallet), 2):
        shared = set(by_wallet[a]) & set(by_wallet[b])
        if len(shared) >= min_shared:
            pairs.append((a, b, shared))
    # merge pairs into groups (connected components over qualifying pairs)
    parent: dict[str, str] = {}

    def find(x):
        parent.setdefault(x, x)
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    for a, b, _ in pairs:
        parent[find(a)] = find(b)
    groups: dict[str, set[str]] = defaultdict(set)
    for a, b, _ in pairs:
        groups[find(a)].update((a, b))
    from ..models import WalletProfile

    labels = {w.wallet: w for w in s.scalars(select(SmartWallet))}
    profiles = {p.address: p for p in s.scalars(select(WalletProfile))}
    out = []
    for members in groups.values():
        member_pairs = [(a, b, sh) for a, b, sh in pairs if a in members and b in members]
        shared_all = set.union(*(sh for _, _, sh in member_pairs))
        tokens = {t.mint: t for t in s.scalars(select(Token).where(Token.mint.in_(shared_all)))}
        evidence = []
        for mint in sorted(shared_all):
            holders = [w for w in members if mint in by_wallet[w]]
            evidence.append({
                "mint": mint,
                "symbol": tokens[mint].symbol if mint in tokens else None,
                "wallets": [{"wallet": w, "profit_usd": by_wallet[w][mint]} for w in holders],
            })
        out.append({
            "label": LABEL,
            "wallets": [{"wallet": w,
                         "label": labels[w].label if w in labels else (profiles[w].name if w in profiles else None),
                         "total_profit_usd": labels[w].total_profit_usd if w in labels
                         else (profiles[w].realized_pnl if w in profiles else None)} for w in sorted(members)],
            "pair_count": len(member_pairs),
            "max_shared_tokens": max(len(sh) for _, _, sh in member_pairs),
            "shared_tokens": evidence,
            "explanation": (f"{len(members)} profitable wallets each profited on at least {min_shared} of the same "
                            f"tokens (CORESIGHT smart-wallet data and Solana Tracker token PnL). Based on shared profitable "
                            f"tokens, not timing; this does not imply common ownership."),
        })
    out.sort(key=lambda g: (-g["max_shared_tokens"], -len(g["wallets"])))
    return out[:limit]


# ------------------------------------------------------------------ synchronized entries (Solana Tracker + Helius)
WINDOWS = [5, 15, 30, 60, 360, 1440]


def entry_points(s: Session, mint: str, min_realized_usd: float | None = None) -> list[dict]:
    """Earliest known entry per wallet into `mint`: Solana Tracker firstBuy and/or Helius buy trades.

    Only profitable wallets (WalletProfile realized >= threshold) and wallets the user follows are included.
    """
    from ..models import TrackedWallet, WalletProfile, WalletTokenEntry, WalletTrade

    if min_realized_usd is None:
        from ..collectors.wallets import DISCOVERY_DEFAULTS
        min_realized_usd = DISCOVERY_DEFAULTS["min_realized_usd"]
    followed = {w.address for w in s.scalars(select(TrackedWallet).where(TrackedWallet.following.is_(True)))}
    entries: dict[str, dict] = {}
    for e in s.scalars(select(WalletTokenEntry).where(WalletTokenEntry.mint == mint, WalletTokenEntry.first_buy_at.is_not(None))):
        entries[e.address] = {"address": e.address, "entry_at": e.first_buy_at, "source": "solanatracker",
                              "token_pnl": e.token_total, "buy_usd": e.buy_usd}
    for t in s.scalars(select(WalletTrade).where(WalletTrade.mint == mint, WalletTrade.side == "buy")
                       .order_by(WalletTrade.block_time)):
        cur = entries.get(t.address)
        if cur is None or t.block_time < cur["entry_at"]:
            entries[t.address] = {"address": t.address, "entry_at": t.block_time, "source": "helius",
                                  "token_pnl": cur["token_pnl"] if cur else None,
                                  "buy_usd": cur["buy_usd"] if cur else None, "signature": t.signature}
    out = []
    for a, e in entries.items():
        prof = s.get(WalletProfile, a)
        good = prof is not None and (prof.realized_pnl or 0) >= min_realized_usd
        if not (good or a in followed):
            continue
        e.update(realized_pnl=prof.realized_pnl if prof else None, win_rate=prof.win_rate if prof else None,
                 label=(prof.name if prof else None), followed=a in followed)
        out.append(e)
    out.sort(key=lambda e: e["entry_at"])
    return out


def best_group(points: list[dict], window_minutes: int) -> list[dict]:
    """Largest set of entries that all fall within `window_minutes` of the first (earliest group on ties)."""
    best: list[dict] = []
    w = timedelta(minutes=window_minutes)
    j = 0
    for i in range(len(points)):
        if j < i:
            j = i
        while j + 1 < len(points) and points[j + 1]["entry_at"] - points[i]["entry_at"] <= w:
            j += 1
        grp = points[i:j + 1]
        if len(grp) > len(best):
            best = grp
    return best


def label_for(n: int, span_minutes: float) -> str:
    if n >= 5 and span_minutes <= 15:
        return "Coordinated activity pattern"
    return "Synchronized token entries"


def detect_synchronized(s: Session, mint: str, window_minutes: int, min_wallets: int, *, persist: bool = True) -> dict | None:
    """Find the largest group of profitable wallets entering `mint` within the window; store + emit if new."""
    import hashlib

    from ..models import ClusterParticipant, WalletCluster
    from .events import emit

    grp = best_group(entry_points(s, mint), window_minutes)
    if len(grp) < min_wallets:
        return None
    first, last = grp[0]["entry_at"], grp[-1]["entry_at"]
    span = (last - first).total_seconds() / 60
    wallets = sorted(g["address"] for g in grp)
    key = hashlib.sha1(",".join(wallets).encode()).hexdigest()
    tok = s.get(Token, mint)
    sym = tok.symbol if tok and tok.symbol else mint[:6]
    label = label_for(len(grp), span)
    explanation = (f"{len(grp)} profitable wallets made their first buy of {sym} within {span:.0f} minutes "
                   f"(window {window_minutes} min). Entry times come from Solana Tracker trade timing and Helius "
                   f"transactions. This shows timing, not common ownership.")
    result = {"mint": mint, "symbol": sym, "window_minutes": window_minutes, "label": label, "wallets_key": key,
              "first_entry_at": first, "last_entry_at": last, "span_minutes": round(span, 1),
              "participants": grp, "explanation": explanation}
    if not persist:
        return result
    exists = s.scalar(select(WalletCluster).where(WalletCluster.mint == mint, WalletCluster.window_minutes == window_minutes,
                                                  WalletCluster.wallets_key == key))
    if exists:
        return result
    cl = WalletCluster(mint=mint, window_minutes=window_minutes, wallets_key=key, wallet_count=len(grp),
                       first_entry_at=first, last_entry_at=last, label=label, explanation=explanation)
    s.add(cl)
    s.flush()
    for g in grp:
        s.add(ClusterParticipant(cluster_id=cl.id, address=g["address"], entry_at=g["entry_at"], entry_source=g["source"],
                                 realized_pnl=g.get("realized_pnl"), win_rate=g.get("win_rate")))
    emit(s, event_type="wallet_cluster", dedupe_key=f"wallet_cluster:{mint}:{window_minutes}:{key}", occurred_at=last,
         mint=mint, wallets=wallets, reason=f"{label}: {explanation}",
         details={"label": label, "wallet_count": len(grp), "window_minutes": window_minutes,
                  "span_minutes": round(span, 1), "first_entry_at": first.isoformat(), "last_entry_at": last.isoformat(),
                  "participants": [{"wallet": g["address"], "entry_at": g["entry_at"].isoformat(), "source": g["source"],
                                    "realized_pnl": g.get("realized_pnl")} for g in grp]})
    s.flush()
    return result
