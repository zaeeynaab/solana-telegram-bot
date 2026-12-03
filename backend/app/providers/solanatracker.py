"""Solana Tracker Data API (https://data.solanatracker.io), auth header x-api-key.

Endpoints used (verified against docs.solanatracker.io, 2026-12):
  GET /v2/pnl/wallets/{wallet}              wallet PnL summary (summary.pnl, summary.counts, analysis.winRate, identity)
  GET /v2/pnl/tokens/{token}/traders        wallets that traded a token: wallet-level and token-level PnL, timing.firstBuy
Free plan: 2,500 requests/month, 3 req/s.
"""
from __future__ import annotations

from .base import ProviderClient


class SolanaTrackerClient(ProviderClient):
    name = "solanatracker"

    def __init__(self, api_key: str, base_url: str = "https://data.solanatracker.io", **kw):
        super().__init__(base_url, headers={"x-api-key": api_key, "Accept": "application/json"}, **kw)

    async def wallet_summary(self, wallet: str) -> dict:
        return await self.request("GET", f"/v2/pnl/wallets/{wallet}")

    async def token_traders(self, mint: str, *, limit: int = 100, sort: str = "pnl") -> dict:
        return await self.request("GET", f"/v2/pnl/tokens/{mint}/traders",
                                  params={"sort": sort, "direction": "desc", "limit": limit,
                                          "excludeArbitrage": "true", "excludeZeroBuys": "true"})
