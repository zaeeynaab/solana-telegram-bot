"""Wallet intelligence jobs (Solana Tracker + Helius).

discover_wallets     For recent CORESIGHT calls with high smart-money participation, fetch the token's traders
                     (Solana Tracker, 1 request/token), keep wallets with strong *realized* PnL as discovered
                     smart wallets, store their entry timing, and run cluster detection on the token.
refresh_wallet_pnl   Full wallet PnL summary (win rate, closed positions) for followed wallets first, then the
                     strongest discovered wallets that have no summary yet. Budgeted per run.
poll_wallet_trades   Helius parsed history for followed wallets, in rotation within the monthly budget; emits
                     tracked_wallet_buy / tracked_wallet_sell events and re-runs cluster detection.
"""
from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone

from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import db
from ..config import get_settings
from ..engines.clusters import detect_synchronized
from ..engines.events import emit
from ..models import (
    Call,
    Token,
    TrackedWallet,
    WalletPollState,
    WalletProfile,
    WalletProfileSnapshot,
    WalletTokenEntry,
    WalletTrade,
    utcnow,
)
from ..providers.base import BudgetExceeded, ProviderError
from ..providers.helius import HeliusClient, extract_trades
from ..providers.solanatracker import SolanaTrackerClient
from ..util import get_setting, is_solana_address, iso, set_setting
from .jobs import JobResult

log = logging.getLogger("narrative_radar.wallets")

EXCLUDED_IDENTITY = {"bot", "pool", "exchange", "developer", "hacker", "spam_dusting", "arbitrage", "mev"}

DISCOVERY_DEFAULTS = {
    "min_smart_money": 20,        # only scan CORESIGHT calls with at least this smart_money_count
    "min_call_age_minutes": 60,   # give traders time to trade before scanning
    "max_call_age_hours": 48,
    "tokens_per_run": 3,
    "min_realized_usd": 5000.0,   # wallet-level realized PnL to count as a profitable wallet
    "min_tokens_traded": 10,      # ignore one-off winners
    "pnl_refresh_per_run": 5,
    "cluster_window_minutes": 30,
    "cluster_min_wallets": 3,
}


def discovery_settings(s: Session) -> dict:
    return {**DISCOVERY_DEFAULTS, **(get_setting(s, "wallet_discovery", {}) or {})}


def _ms(v) -> datetime | None:
    if v in (None, 0):
        return None
    return datetime.fromtimestamp(float(v) / 1000, tz=timezone.utc).replace(tzinfo=None)


def _num(v):
    return None if v is None else float(v)


def _excluded(identity: dict | None) -> bool:
    if not identity:
        return False
    labels = {str(identity.get("type") or "").lower(), *[str(t).lower() for t in identity.get("tags") or []]}
    return bool(labels & EXCLUDED_IDENTITY)


def qualifies(wallet_pnl: dict, identity: dict | None, cfg: dict) -> bool:
    realized = wallet_pnl.get("realized")
    traded = wallet_pnl.get("tokensTraded")
    return (realized is not None and realized >= cfg["min_realized_usd"]
            and (traded or 0) >= cfg["min_tokens_traded"] and not _excluded(identity))


# ------------------------------------------------------------------ ingestion
def ingest_token_traders(s: Session, mint: str, payload: dict, cfg: dict, now: datetime | None = None) -> dict:
    """Store qualified traders of one token. Returns counts and the list of newly discovered wallets."""
    now = now or utcnow()
    new_wallets, kept = [], 0
    for tr in payload.get("traders") or []:
        addr = tr.get("wallet")
        if not addr or not is_solana_address(addr):
            continue
        wp = ((tr.get("pnl") or {}).get("wallet")) or {}
        tp = ((tr.get("pnl") or {}).get("token")) or {}
        identity = tr.get("identity") or {}
        if not qualifies(wp, identity, cfg):
            continue
        kept += 1
        prof = s.get(WalletProfile, addr)
        is_new = prof is None
        if is_new:
            prof = WalletProfile(address=addr, source="solanatracker", discovered_via_mint=mint,
                                 first_discovered_at=now, detail_level="token_traders")
            s.add(prof)
        # token_traders gives wallet-level realized/unrealized/total, invested, trades; keep richer summary data
        prof.name = identity.get("name") or prof.name
        prof.identity_type = identity.get("type") or prof.identity_type
        prof.tags = identity.get("tags") or prof.tags or []
        if prof.detail_level != "summary" or is_new:
            prof.realized_pnl = _num(wp.get("realized"))
            prof.unrealized_pnl = _num(wp.get("unrealized"))
            prof.total_pnl = _num(wp.get("total"))
            prof.invested = _num(wp.get("invested"))
            prof.tokens_traded = wp.get("tokensTraded")
            prof.total_trades = wp.get("totalTrades")
            if prof.invested:
                prof.roi = (prof.realized_pnl or 0) / prof.invested * 100
        prof.last_checked_at = now
        timing = tr.get("timing") or {}
        e = s.scalar(select(WalletTokenEntry).where(WalletTokenEntry.address == addr, WalletTokenEntry.mint == mint))
        if e is None:
            e = WalletTokenEntry(address=addr, mint=mint)
            s.add(e)
        counts = tr.get("counts") or {}
        e.first_buy_at = _ms(timing.get("firstBuy")) or _ms(timing.get("firstTrade"))
        e.last_buy_at = _ms(timing.get("lastBuy"))
        e.first_sell_at = _ms(timing.get("firstSell"))
        e.last_trade_at = _ms(timing.get("lastTrade"))
        e.buy_usd = _num(tr.get("buyUsd"))
        e.sell_usd = _num(tr.get("sellUsd"))
        e.token_realized = _num(tp.get("realized"))
        e.token_unrealized = _num(tp.get("unrealized"))
        e.token_total = _num(tp.get("total"))
        e.roi = _num(tr.get("roi"))
        e.buys, e.sells = counts.get("buys"), counts.get("sells")
        e.holding = ((tr.get("position") or {}).get("balance") or 0) > 0
        e.collected_at = now
        s.flush()
        if is_new:
            new_wallets.append(addr)
            sym = (payload.get("meta") or {}).get("symbol") or mint[:6]
            emit(s, event_type="new_smart_wallet", dedupe_key=f"new_smart_wallet:{addr}", occurred_at=now,
                 wallets=[addr], mint=mint,
                 reason=(f"Discovered profitable wallet {addr[:4]}…{addr[-4:]}: realized ${prof.realized_pnl or 0:,.0f} "
                         f"across {prof.tokens_traded or 0} tokens (Solana Tracker). Found among traders of {sym}, "
                         f"a CORESIGHT call."),
                 details={"source": "solanatracker", "total_profit_usd": prof.realized_pnl,
                          "tokens_traded": prof.tokens_traded, "via_mint": mint, "identity": identity})
    return {"kept": kept, "new_wallets": new_wallets}


def ingest_wallet_summary(s: Session, addr: str, data: dict, now: datetime | None = None) -> WalletProfile:
    now = now or utcnow()
    prof = s.get(WalletProfile, addr)
    if prof is None:
        prof = WalletProfile(address=addr, source="solanatracker", first_discovered_at=now)
        s.add(prof)
    summ = data.get("summary") or {}
    pnl = summ.get("pnl") or {}
    counts = summ.get("counts") or {}
    an = data.get("analysis") or {}
    toks = an.get("tokens") or {}
    timing = summ.get("timing") or {}
    identity = data.get("identity") or {}
    prof.detail_level = "summary"
    prof.name = identity.get("name") or prof.name
    prof.identity_type = identity.get("type") or prof.identity_type
    prof.tags = identity.get("tags") or prof.tags or []
    prof.realized_pnl = _num(pnl.get("realized"))
    prof.unrealized_pnl = _num(pnl.get("unrealized"))
    prof.total_pnl = _num(pnl.get("total"))
    prof.invested = _num(summ.get("invested"))
    prof.roi = _num(summ.get("roi"))
    prof.win_rate = _num(an.get("winRate"))
    prof.closed_positions = toks.get("closed")
    prof.winning_positions = toks.get("winning")
    prof.losing_positions = toks.get("losing")
    prof.tokens_traded = counts.get("tokensTraded")
    prof.total_trades = counts.get("trades")
    prof.avg_hold_secs = timing.get("avgHoldTimeSecs")
    prof.first_trade_at = _ms(timing.get("firstTrade"))
    prof.last_trade_at = _ms(timing.get("lastTrade"))
    prof.last_checked_at = now
    prof.raw = {k: data.get(k) for k in ("summary", "analysis", "identity")}
    s.add(WalletProfileSnapshot(address=addr, detail_level="summary", realized_pnl=prof.realized_pnl,
                                unrealized_pnl=prof.unrealized_pnl, total_pnl=prof.total_pnl, win_rate=prof.win_rate,
                                tokens_traded=prof.tokens_traded, total_trades=prof.total_trades, collected_at=now,
                                raw=prof.raw))
    s.flush()
    return prof


def ingest_trades(s: Session, addr: str, items: list[dict], *, baseline: bool) -> tuple[int, set[str]]:
    """Store buys/sells from Helius history items. Emits events unless this is the baseline fetch."""
    new, mints = 0, set()
    for item in items:
        for t in extract_trades(item, addr):
            if not t["block_time"] or not is_solana_address(t["mint"]):
                continue
            exists = s.scalar(select(WalletTrade.id).where(WalletTrade.signature == t["signature"],
                                                           WalletTrade.address == addr, WalletTrade.mint == t["mint"]))
            if exists:
                continue
            bt = datetime.fromtimestamp(int(t["block_time"]), tz=timezone.utc).replace(tzinfo=None)
            s.add(WalletTrade(address=addr, signature=t["signature"], mint=t["mint"], side=t["side"],
                              token_amount=t["token_amount"], quote_mint=t["quote_mint"], quote_symbol=t["quote_symbol"],
                              quote_amount=t["quote_amount"], protocol=t["protocol"], block_time=bt))
            new += 1
            mints.add(t["mint"])
            tw = s.get(TrackedWallet, addr)
            tok = s.get(Token, t["mint"])
            call = s.get(Call, t["mint"])
            who = (tw.name if tw and tw.name else f"{addr[:4]}…{addr[-4:]}")
            what = tok.symbol if tok and tok.symbol else f"{t['mint'][:4]}…{t['mint'][-4:]}"
            verb = "bought" if t["side"] == "buy" else "sold"
            extra = ""
            if call:
                extra = f" CORESIGHT called it ({call.smart_money_count or 0} smart wallets at call"
                extra += f", peak {call.peak_multiple:.2f}x)." if call.peak_multiple else ")."
            emit(s, event_type=f"tracked_wallet_{t['side']}", occurred_at=bt, mint=t["mint"], wallets=[addr],
                 dedupe_key=f"trade:{t['signature']}:{addr}:{t['mint']}",
                 reason=f"{who} {verb} {t['token_amount']:,.4g} {what} for {t['quote_amount']:,.4g} {t['quote_symbol']}.{extra}",
                 details={"side": t["side"], "token_amount": t["token_amount"], "quote_amount": t["quote_amount"],
                          "quote_symbol": t["quote_symbol"], "signature": t["signature"], "protocol": t["protocol"],
                          "wallet_name": tw.name if tw else None},
                 backfill=baseline)
    s.flush()
    return new, mints


# ------------------------------------------------------------------ clients
def _st() -> SolanaTrackerClient | None:
    st = get_settings()
    if not st.solanatracker_api_key:
        return None
    return SolanaTrackerClient(st.solanatracker_api_key, st.solanatracker_base_url,
                               monthly_budget=st.solanatracker_monthly_request_budget)


def _helius() -> HeliusClient | None:
    st = get_settings()
    if not st.helius_api_key:
        return None
    return HeliusClient(st.helius_api_key, st.helius_base_url, monthly_budget=st.helius_monthly_request_budget)


# ------------------------------------------------------------------ jobs
async def discover_wallets(_client=None, *, st_client: SolanaTrackerClient | None = None) -> JobResult:
    c = st_client or _st()
    if c is None:
        return JobResult(skipped=True, message="SOLANATRACKER_API_KEY not configured; no request made")
    res = JobResult()
    start_requests = c.requests_made
    now = utcnow()
    with db.SessionLocal() as s:
        cfg = discovery_settings(s)
        scanned: dict = get_setting(s, "discovery_scanned_mints", {}) or {}
        q = (select(Call.mint).where(Call.smart_money_count >= cfg["min_smart_money"],
                                     Call.called_at <= now - timedelta(minutes=cfg["min_call_age_minutes"]),
                                     Call.called_at >= now - timedelta(hours=cfg["max_call_age_hours"]))
             .order_by(Call.smart_money_count.desc()))
        mints = [m for m in s.scalars(q) if m not in scanned][: int(cfg["tokens_per_run"])]
    try:
        for mint in mints:
            try:
                payload = await c.token_traders(mint)
            except BudgetExceeded:
                raise
            except ProviderError as e:
                if e.status in (400, 404):
                    payload = {"traders": []}
                else:
                    raise
            with db.SessionLocal() as s:
                r = ingest_token_traders(s, mint, payload, cfg)
                detect_synchronized(s, mint, cfg["cluster_window_minutes"], cfg["cluster_min_wallets"])
                scanned = get_setting(s, "discovery_scanned_mints", {}) or {}
                scanned[mint] = iso(now)
                if len(scanned) > 3000:  # keep the newest entries
                    scanned = dict(sorted(scanned.items(), key=lambda kv: kv[1])[-2000:])
                set_setting(s, "discovery_scanned_mints", scanned)
                s.commit()
            res.fetched += r["kept"]
            res.new += len(r["new_wallets"])
    except BudgetExceeded as e:
        res.message = f"stopped: {e.message}"
        return res
    finally:
        res.requests = c.requests_made - start_requests
        if st_client is None:
            await c.aclose()
    res.message = f"scanned {len(mints)} tokens; {res.fetched} profitable traders, {res.new} new wallets"
    return res


async def refresh_wallet_pnl(_client=None, *, st_client: SolanaTrackerClient | None = None) -> JobResult:
    c = st_client or _st()
    if c is None:
        return JobResult(skipped=True, message="SOLANATRACKER_API_KEY not configured; no request made")
    res = JobResult()
    start_requests = c.requests_made
    now = utcnow()
    with db.SessionLocal() as s:
        cfg = discovery_settings(s)
        limit = int(cfg["pnl_refresh_per_run"])
        followed = [w.address for w in s.scalars(select(TrackedWallet).where(TrackedWallet.following.is_(True)))]
        stale = now - timedelta(hours=24)
        todo = []
        for a in followed:
            p = s.get(WalletProfile, a)
            if p is None or p.detail_level != "summary" or p.last_checked_at < stale:
                todo.append(a)
        todo += [p.address for p in s.scalars(
            select(WalletProfile).where(WalletProfile.detail_level != "summary")
            .order_by(WalletProfile.realized_pnl.desc().nulls_last()).limit(limit * 2)) if p.address not in todo]
        todo = todo[:limit]
    try:
        for a in todo:
            try:
                data = await c.wallet_summary(a)
            except ProviderError as e:
                if isinstance(e, BudgetExceeded):
                    raise
                if e.status in (400, 404):
                    continue
                raise
            with db.SessionLocal() as s:
                ingest_wallet_summary(s, a, data)
                s.commit()
            res.fetched += 1
    except BudgetExceeded as e:
        res.message = f"stopped: {e.message}"
        return res
    finally:
        res.requests = c.requests_made - start_requests
        if st_client is None:
            await c.aclose()
    res.message = f"refreshed PnL for {res.fetched} wallets"
    return res


def wallets_per_run(budget: int, interval_minutes: int) -> int:
    runs = max(1, (30 * 24 * 60) // max(1, interval_minutes))
    return max(1, budget // runs)


async def poll_wallet_trades(_client=None, *, helius_client: HeliusClient | None = None) -> JobResult:
    c = helius_client or _helius()
    if c is None:
        return JobResult(skipped=True, message="HELIUS_API_KEY not configured; no request made")
    st = get_settings()
    res = JobResult()
    start_requests = c.requests_made
    per_run = wallets_per_run(st.helius_monthly_request_budget, st.wallet_poll_interval_minutes)
    with db.SessionLocal() as s:
        followed = [w.address for w in s.scalars(select(TrackedWallet).where(TrackedWallet.following.is_(True)))]
        states = {p.address: p for p in s.scalars(select(WalletPollState).where(WalletPollState.address.in_(followed)))}
        followed.sort(key=lambda a: (states[a].last_polled_at if a in states and states[a].last_polled_at else datetime.min))
        batch = followed[:per_run]
        cfg = discovery_settings(s)
    touched: set[str] = set()
    try:
        for a in batch:
            with db.SessionLocal() as s:
                ps = s.get(WalletPollState, a) or WalletPollState(address=a)
                after = ps.last_block_time
                baseline = not ps.baseline_done
            try:
                page = await c.transaction_history(a, after_time=after, limit=20 if baseline else 50)
                err = None
            except BudgetExceeded:
                raise
            except ProviderError as e:
                page, err = {"data": []}, f"{e.status} {e.message}"[:300]
            items = page.get("data") or []
            with db.SessionLocal() as s:
                ps = s.get(WalletPollState, a)
                if ps is None:
                    ps = WalletPollState(address=a)
                    s.add(ps)
                new, mints = ingest_trades(s, a, items, baseline=baseline)
                times = [int((i.get("parsed") or {}).get("blockTime") or 0) for i in items]
                if times:
                    ps.last_block_time = max([ps.last_block_time or 0, *times])
                elif baseline and ps.last_block_time is None:
                    ps.last_block_time = int(utcnow().replace(tzinfo=timezone.utc).timestamp())
                ps.baseline_done = ps.baseline_done or err is None
                ps.last_polled_at = utcnow()
                ps.last_error = err
                s.commit()
            res.fetched += len(items)
            res.new += new
            touched |= mints
    except BudgetExceeded as e:
        res.message = f"stopped: {e.message}"
    finally:
        res.requests = c.requests_made - start_requests
        if helius_client is None:
            await c.aclose()
    if touched:
        with db.SessionLocal() as s:
            for m in touched:
                detect_synchronized(s, m, cfg["cluster_window_minutes"], cfg["cluster_min_wallets"])
            s.commit()
    res.message = res.message or f"polled {len(batch)} wallets ({per_run}/run); {res.new} new trades"
    return res


WALLET_JOBS = {
    "discover_wallets": discover_wallets,
    "refresh_wallet_pnl": refresh_wallet_pnl,
    "poll_wallet_trades": poll_wallet_trades,
}
