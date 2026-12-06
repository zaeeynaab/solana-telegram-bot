"""Normalise CORESIGHT records into the database, preserving history and emitting events."""
from datetime import datetime

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..coresight.client import DOCS_SAMPLE_WALLETS
from ..engines.events import emit
from ..models import (
    Call,
    CallSnapshot,
    Reject,
    SmartWallet,
    SmartWalletCall,
    SmartWalletSnapshot,
    StatsSnapshot,
    Token,
    utcnow,
)
from ..util import get_setting, is_solana_address, parse_ts

DEFAULT_THRESHOLDS = {
    # Calibrated on 824 live calls (2026-10-30..11-29): median smart_money_count is 5 and p90 is 38,
    # so >= 20 marks roughly the top fifth; bundler_rate median 28.7, p90 95.
    "smart_money_min": 20,  # smart_money_count at call to emit smart_money_entry
    "risk_rug_ratio": 20.0,
    "risk_bundler_rate": 99.0,  # >= 99 (with rug >= 20 or top-10 >= 50) flags ~8% of live calls
    "risk_top10_rate": 50.0,
}


def thresholds(s: Session) -> dict:
    return {**DEFAULT_THRESHOLDS, **(get_setting(s, "event_thresholds", {}) or {})}


def _num(v):
    return None if v is None else float(v)


def _int(v):
    return None if v is None else int(v)


def _fmt(v) -> str:
    """Human number: 45.0 -> '45', 51.190000000000005 -> '51.2', None -> 'n/a'."""
    if v is None:
        return "n/a"
    return f"{float(v):.1f}".rstrip("0").rstrip(".")


def _label(rec: dict) -> str:
    return rec.get("symbol") or rec.get("name") or rec["mint"][:6]


def upsert_call(s: Session, rec: dict, *, endpoint: str, backfill: bool, now: datetime | None = None) -> dict:
    """Insert/update one call record. Returns {'new': bool, 'snapshot': bool}."""
    if "call" in rec and isinstance(rec["call"], dict):  # defensive: wrapped records
        rec = rec["call"]
    mint = rec.get("mint")
    if not mint or not is_solana_address(mint):
        return {"new": False, "snapshot": False, "skipped": True}
    now = now or utcnow()
    th = thresholds(s)

    tok = s.get(Token, mint)
    if tok is None:
        tok = Token(mint=mint, symbol=rec.get("symbol"), name=rec.get("name"), source="coresight")
        s.add(tok)
    else:
        tok.symbol = rec.get("symbol") or tok.symbol
        tok.name = rec.get("name") or tok.name

    out = rec.get("outcome") or {}
    call = s.get(Call, mint)
    is_new = call is None
    prev_peak = None if is_new else call.peak_multiple
    prev_status = None if is_new else call.outcome_status
    if is_new:
        call = Call(mint=mint, first_collected_at=now)
        s.add(call)
    call.called_at = parse_ts(rec.get("called_at"))
    call.visible_at = parse_ts(rec.get("visible_at"))
    call.tier = _int(rec.get("tier"))
    call.market_cap_at_call = _num(rec.get("market_cap_at_call"))
    call.liquidity_at_call = _num(rec.get("liquidity_at_call"))
    call.holders_at_call = _int(rec.get("holders_at_call"))
    call.alpha_score = _num(rec.get("alpha_score"))
    call.rug_ratio = _num(rec.get("rug_ratio"))
    call.bundler_rate = _num(rec.get("bundler_rate"))
    call.top10_rate = _num(rec.get("top10_rate"))
    call.smart_money_count = _int(rec.get("smart_money_count"))
    call.outcome_status = out.get("status")
    call.peak_multiple = _num(out.get("peak_multiple"))
    call.peak_market_cap = _num(out.get("peak_market_cap"))
    call.peak_at = parse_ts(out.get("peak_at"))
    call.current_multiple = _num(out.get("current_multiple"))
    call.measured_at = parse_ts(out.get("measured_at"))
    call.source_updated_at = parse_ts(rec.get("updated_at"))
    call.last_collected_at = now
    call.raw = rec
    s.flush()

    snap_exists = s.scalar(
        select(CallSnapshot.id).where(
            CallSnapshot.mint == mint, CallSnapshot.source_updated_at == call.source_updated_at
        )
    )
    if not snap_exists:
        s.add(
            CallSnapshot(
                mint=mint,
                source_updated_at=call.source_updated_at,
                collected_at=now,
                source_endpoint=endpoint,
                outcome_status=call.outcome_status,
                peak_multiple=call.peak_multiple,
                peak_market_cap=call.peak_market_cap,
                current_multiple=call.current_multiple,
                measured_at=call.measured_at,
                raw=rec,
            )
        )

    label = _label(rec)
    called_at = call.called_at or now
    common = {"symbol": rec.get("symbol"), "name": rec.get("name"), "tier": call.tier, "alpha_score": call.alpha_score}
    if is_new:
        emit(
            s,
            event_type="new_call",
            dedupe_key=f"new_call:{mint}",
            occurred_at=called_at,
            mint=mint,
            reason=f"CORESIGHT called {label} (tier {call.tier}, alpha score {_fmt(call.alpha_score)}).",
            details={**common, "market_cap_at_call": call.market_cap_at_call, "liquidity_at_call": call.liquidity_at_call},
            backfill=backfill,
        )
        smc = call.smart_money_count or 0
        if smc >= th["smart_money_min"]:
            emit(
                s,
                event_type="smart_money_entry",
                dedupe_key=f"smart_money_entry:{mint}",
                occurred_at=called_at,
                mint=mint,
                reason=(
                    f"{smc} smart-money wallets were already in {label} when CORESIGHT called it "
                    f"(CORESIGHT smart_money_count; wallet identities are not provided by the API)."
                ),
                details={**common, "smart_money_count": smc, "threshold": th["smart_money_min"]},
                backfill=backfill,
            )
        risks = []
        if call.rug_ratio is not None and call.rug_ratio >= th["risk_rug_ratio"]:
            risks.append(f"rug ratio {_fmt(call.rug_ratio)}%")
        if call.bundler_rate is not None and call.bundler_rate >= th["risk_bundler_rate"]:
            risks.append(f"bundler rate {_fmt(call.bundler_rate)}%")
        if call.top10_rate is not None and call.top10_rate >= th["risk_top10_rate"]:
            risks.append(f"top-10 holder share {_fmt(call.top10_rate)}%")
        if risks:
            emit(
                s,
                event_type="risk_flag",
                dedupe_key=f"risk_flag:{mint}",
                occurred_at=called_at,
                mint=mint,
                reason=f"{label} had elevated risk readings at call: " + ", ".join(risks) + ".",
                details={**common, "rug_ratio": call.rug_ratio, "bundler_rate": call.bundler_rate,
                         "top10_rate": call.top10_rate, "thresholds": th},
                backfill=backfill,
            )

    if call.peak_multiple is not None and (prev_peak is None or call.peak_multiple > prev_peak):
        emit(
            s,
            event_type="new_peak",
            dedupe_key=f"new_peak:{mint}:{call.peak_multiple:.4f}",
            occurred_at=call.peak_at or call.measured_at or now,
            mint=mint,
            reason=f"{label} reached a peak of {call.peak_multiple:.2f}x its market cap at call.",
            details={**common, "peak_multiple": call.peak_multiple, "previous_peak": prev_peak,
                     "peak_market_cap": call.peak_market_cap},
            backfill=backfill or is_new,
        )
    if call.outcome_status in ("measured", "null_measurement") and prev_status not in ("measured", "null_measurement"):
        emit(
            s,
            event_type="outcome_measured",
            dedupe_key=f"outcome_measured:{mint}",
            occurred_at=call.measured_at or now,
            mint=mint,
            reason=(
                f"Outcome for {label} measured: "
                + ("token is dead, no move" if call.outcome_status == "null_measurement"
                   else f"peak {call.peak_multiple}x")
                + "."
            ),
            details={**common, "status": call.outcome_status, "peak_multiple": call.peak_multiple},
            backfill=backfill or is_new,
        )
    return {"new": is_new, "snapshot": not snap_exists}


def upsert_reject(s: Session, rec: dict, *, backfill: bool, now: datetime | None = None) -> bool:
    rid = rec.get("id")
    mint = rec.get("mint")
    if not rid or not mint or not is_solana_address(mint):
        return False
    now = now or utcnow()
    row = s.get(Reject, rid)
    is_new = row is None
    if is_new:
        row = Reject(id=rid, mint=mint, first_collected_at=now)
        s.add(row)
    row.symbol = rec.get("symbol")
    row.rejected_at = parse_ts(rec.get("rejected_at"))
    row.visible_at = parse_ts(rec.get("visible_at"))
    row.reason = rec.get("reason")
    row.market_cap_at_reject = _num(rec.get("market_cap_at_reject"))
    row.liquidity_at_reject = _num(rec.get("liquidity_at_reject"))
    row.holders_at_reject = _int(rec.get("holders_at_reject"))
    row.alpha_score = _num(rec.get("alpha_score"))
    row.rug_ratio = _num(rec.get("rug_ratio"))
    row.top10_rate = _num(rec.get("top10_rate"))
    row.outcome = rec.get("outcome")
    row.last_collected_at = now
    row.raw = rec
    s.flush()
    if is_new:
        emit(
            s,
            event_type="new_reject",
            dedupe_key=f"new_reject:{rid}",
            occurred_at=row.rejected_at or now,
            mint=mint,
            reason=f"CORESIGHT passed on {rec.get('symbol') or mint[:6]} (reason: {row.reason}).",
            details={"symbol": row.symbol, "reason": row.reason, "alpha_score": row.alpha_score},
            backfill=backfill,
        )
    return is_new


def insert_stats(s: Session, rec: dict, *, now: datetime | None = None) -> bool:
    window = rec.get("window")
    measured_at = parse_ts(rec.get("measured_at"))
    if not window:
        return False
    exists = s.scalar(
        select(StatsSnapshot.id).where(StatsSnapshot.window == window, StatsSnapshot.measured_at == measured_at)
    )
    if exists:
        return False
    s.add(
        StatsSnapshot(
            window=window,
            calls=_int(rec.get("calls")),
            measured=_int(rec.get("measured")),
            win_rate=_num(rec.get("win_rate")),
            avg_peak_multiple=_num(rec.get("avg_peak_multiple")),
            median_peak_multiple=_num(rec.get("median_peak_multiple")),
            best_multiple=_num(rec.get("best_multiple")),
            measured_at=measured_at,
            collected_at=now or utcnow(),
            raw=rec,
        )
    )
    s.flush()
    return True


def upsert_smart_wallet(s: Session, rec: dict, *, backfill: bool, now: datetime | None = None) -> dict:
    addr = rec.get("wallet")
    if not addr or not is_solana_address(addr) or addr in DOCS_SAMPLE_WALLETS:
        return {"new": False, "skipped": True}
    if rec.get("chain") not in (None, "solana"):
        return {"new": False, "skipped": True}
    now = now or utcnow()
    row = s.get(SmartWallet, addr)
    is_new = row is None
    if is_new:
        row = SmartWallet(wallet=addr, first_collected_at=now)
        s.add(row)
    summary = rec.get("summary") or {}
    row.label = rec.get("label")
    row.score = _num(rec.get("score"))
    row.tags = rec.get("tags") or []
    row.flags = rec.get("flags") or []
    row.added_at = parse_ts(rec.get("added_at"))
    row.last_checked_at = parse_ts(rec.get("last_checked_at"))
    row.calls_traded = _int(summary.get("calls_traded"))
    row.total_profit_usd = _num(summary.get("total_profit_usd"))
    row.last_collected_at = now
    row.raw = rec
    s.flush()
    if not s.scalar(
        select(SmartWalletSnapshot.id).where(
            SmartWalletSnapshot.wallet == addr, SmartWalletSnapshot.last_checked_at == row.last_checked_at
        )
    ):
        s.add(SmartWalletSnapshot(wallet=addr, last_checked_at=row.last_checked_at, score=row.score,
                                  calls_traded=row.calls_traded, total_profit_usd=row.total_profit_usd,
                                  collected_at=now, raw=rec))
    for sc in rec.get("source_calls") or []:
        mint = sc.get("mint")
        if not mint or not is_solana_address(mint):
            continue
        existing = s.scalar(select(SmartWalletCall).where(SmartWalletCall.wallet == addr, SmartWalletCall.mint == mint))
        if existing:
            existing.profit_usd = _num(sc.get("profit_usd"))
            existing.symbol = sc.get("symbol") or existing.symbol
        else:
            s.add(SmartWalletCall(wallet=addr, mint=mint, symbol=sc.get("symbol"),
                                  profit_usd=_num(sc.get("profit_usd")), collected_at=now))
    if is_new:
        emit(
            s,
            event_type="new_smart_wallet",
            dedupe_key=f"new_smart_wallet:{addr}",
            occurred_at=row.added_at or now,
            wallets=[addr],
            reason=(
                f"CORESIGHT lists {row.label or addr[:6]} as a smart wallet: realized ${row.total_profit_usd or 0:,.0f} "
                f"across {row.calls_traded or 0} CORESIGHT calls."
            ),
            details={"label": row.label, "score": row.score, "calls_traded": row.calls_traded,
                     "total_profit_usd": row.total_profit_usd, "tags": row.tags},
            backfill=backfill,
        )
    return {"new": is_new}
