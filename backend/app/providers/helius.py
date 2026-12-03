"""Helius Parsed Events API (https://mainnet.helius-rpc.com), auth via api-key query parameter.

POST /v1/parsed-events/transaction-history  body {address, limit<=100, sortOrder, time:{gt}}  -> {data:[...], paginationToken}
Each item: {signature, parserStatus, parsed:{blockTime, feePayer, nativeTransfers[], tokenTransfers[], summary}}
Cost: 10 credits per request; Free plan has 1M credits/month (~100k requests), Enhanced APIs 2 req/s.

The api-key is sent as a query parameter (Helius requirement) but never logged: the request log stores
only the path and our own body-less params.
"""
from __future__ import annotations

from .base import ProviderClient

SOL_MINT = "So11111111111111111111111111111111111111112"
QUOTES = {
    SOL_MINT: "SOL",
    "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v": "USDC",
    "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB": "USDT",
}
LAMPORTS = 1_000_000_000


class HeliusClient(ProviderClient):
    name = "helius"

    def __init__(self, api_key: str, base_url: str = "https://mainnet.helius-rpc.com", **kw):
        super().__init__(base_url, params={"api-key": api_key}, headers={"Content-Type": "application/json"}, **kw)

    async def transaction_history(self, address: str, *, after_time: int | None = None, limit: int = 50) -> dict:
        body: dict = {"address": address, "limit": limit, "sortOrder": "desc"}
        if after_time:
            body["time"] = {"gt": int(after_time)}
        return await self.request("POST", "/v1/parsed-events/transaction-history", json=body)


def extract_trades(item: dict, wallet: str) -> list[dict]:
    """Turn one parsed transaction into the wallet's buys/sells.

    Uses the wallet's net token movements (tokenTransfers by fromUserAccount/toUserAccount plus native SOL
    transfers), which works across DEXes and launchpads without relying on protocol-specific parsers.
    A trade is a non-quote token whose balance moved one way while a quote (SOL/USDC/USDT) moved the other.
    """
    if item.get("parserStatus") != "OK":
        return []
    p = item.get("parsed") or {}
    if p.get("transactionStatus") not in (None, "OK") or p.get("error"):
        return []
    deltas: dict[str, float] = {}
    for t in p.get("tokenTransfers") or []:
        amt = t.get("rawTokenAmount")
        dec = t.get("decimals") or 0
        mint = t.get("mint")
        if amt is None or not mint:
            continue
        v = float(amt) / (10 ** dec)
        if t.get("toUserAccount") == wallet:
            deltas[mint] = deltas.get(mint, 0.0) + v
        if t.get("fromUserAccount") == wallet:
            deltas[mint] = deltas.get(mint, 0.0) - v
    sol = 0.0
    for n in p.get("nativeTransfers") or []:
        v = float(n.get("amount") or 0) / LAMPORTS
        if n.get("toUserAccount") == wallet:
            sol += v
        if n.get("fromUserAccount") == wallet:
            sol -= v
    deltas[SOL_MINT] = deltas.get(SOL_MINT, 0.0) + sol  # native + wrapped SOL treated as one quote

    quotes = {m: d for m, d in deltas.items() if m in QUOTES and abs(d) > 1e-9}
    tokens = {m: d for m, d in deltas.items() if m not in QUOTES and abs(d) > 0}
    if not tokens or not quotes:
        return []
    # main quote leg = largest absolute USD-ish move; prefer stablecoins' face value, SOL otherwise
    qmint, qdelta = max(quotes.items(), key=lambda kv: abs(kv[1]) * (1 if kv[0] != SOL_MINT else 150))
    summary = p.get("summary") or {}
    protocol = ((summary.get("parsedData") or {}).get("protocol")) if isinstance(summary, dict) else None
    out = []
    for mint, d in tokens.items():
        side = "buy" if d > 0 else "sell"
        if (side == "buy" and qdelta >= 0) or (side == "sell" and qdelta <= 0):
            continue  # token and quote moved the same direction: not a swap (e.g. transfer + fee)
        out.append({"mint": mint, "side": side, "token_amount": abs(d), "quote_mint": qmint,
                    "quote_symbol": QUOTES[qmint], "quote_amount": abs(qdelta),
                    "block_time": p.get("blockTime"), "signature": item.get("signature"), "protocol": protocol})
    return out
