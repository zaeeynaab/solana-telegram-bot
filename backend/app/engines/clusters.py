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
from itertools import combinations

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..models import SmartWallet, SmartWalletCall, Token

LABEL = "Repeated co-trading"


def co_trading(s: Session, min_shared: int = 2, limit: int = 100) -> list[dict]:
    by_wallet: dict[str, dict[str, float | None]] = defaultdict(dict)
    for c in s.scalars(select(SmartWalletCall)):
        by_wallet[c.wallet][c.mint] = c.profit_usd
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
    labels = {w.wallet: w for w in s.scalars(select(SmartWallet))}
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
            "wallets": [{"wallet": w, "label": labels[w].label if w in labels else None,
                         "total_profit_usd": labels[w].total_profit_usd if w in labels else None} for w in sorted(members)],
            "pair_count": len(member_pairs),
            "max_shared_tokens": max(len(sh) for _, _, sh in member_pairs),
            "shared_tokens": evidence,
            "explanation": (f"{len(members)} CORESIGHT smart wallets each profited on at least {min_shared} of the same "
                            f"called tokens. Based on shared profitable calls only; no trade timestamps are available, "
                            f"and this does not imply common ownership."),
        })
    out.sort(key=lambda g: (-g["max_shared_tokens"], -len(g["wallets"])))
    return out[:limit]
