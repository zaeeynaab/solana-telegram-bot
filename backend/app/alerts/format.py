"""Plain-language Telegram alert texts.

Every alert says, in this order: what happened (one headline with an emoji), why it matters, the key
numbers in words, how long ago it happened in the owner's time zone, and links (chart, dashboard,
transaction). Tier and alpha score are left out: CORESIGHT describes them as an internal grading that
may change or be removed.
"""
from __future__ import annotations

import html
from datetime import datetime, timezone

from sqlalchemy.orm import Session

from ..config import get_settings
from ..models import ActivityEvent, Call, Narrative, Token, TrackedWallet, WalletProfile, utcnow


def _tz():
    try:
        from zoneinfo import ZoneInfo

        return ZoneInfo(get_settings().alert_timezone)
    except Exception:  # missing tz database: fall back to UTC
        return timezone.utc


def local_time(dt: datetime | None) -> str:
    if dt is None:
        return "unknown time"
    loc = dt.replace(tzinfo=timezone.utc).astimezone(_tz())
    name = loc.tzname() or "UTC"
    return f"{loc:%-I:%M %p} {name}"


def ago(dt: datetime | None, now: datetime | None = None) -> str:
    if dt is None:
        return ""
    mins = int(((now or utcnow()) - dt).total_seconds() // 60)
    if mins < 1:
        return "just now"
    if mins < 60:
        return f"{mins} min ago"
    h = mins // 60
    return f"{h} h {mins % 60} min ago" if h < 24 else f"{h // 24} day{'s' if h >= 48 else ''} ago"


def money(v: float | None) -> str:
    if v is None:
        return "n/a"
    a = abs(v)
    if a >= 1e9:
        return f"${v / 1e9:.2f}B"
    if a >= 1e6:
        return f"${v / 1e6:.2f}M"
    if a >= 1e3:
        return f"${v / 1e3:.1f}K"
    return f"${v:,.0f}"


def num(v: float | None) -> str:
    if v is None:
        return "n/a"
    return f"{v:,.4g}" if abs(v) < 1000 else f"{v:,.0f}"


def risk_level(c: Call | None) -> tuple[str, list[str]]:
    """Simple risk summary from CORESIGHT's readings at call. Returns (label, reasons)."""
    if c is None:
        return "unknown", []
    reasons = []
    if (c.rug_ratio or 0) >= 20:
        reasons.append(f"rug ratio {c.rug_ratio:.0f}%")
    if (c.top10_rate or 0) >= 50:
        reasons.append(f"top 10 holders own {c.top10_rate:.0f}%")
    if (c.bundler_rate or 0) >= 99:
        reasons.append(f"bundlers {c.bundler_rate:.0f}%")
    if reasons:
        return "🔴 High", reasons
    med = []
    if (c.top10_rate or 0) >= 30:
        med.append(f"top 10 holders own {c.top10_rate:.0f}%")
    if (c.bundler_rate or 0) >= 70:
        med.append(f"bundlers {c.bundler_rate:.0f}%")
    if (c.rug_ratio or 0) >= 5:
        med.append(f"rug ratio {c.rug_ratio:.0f}%")
    if med:
        return "🟡 Medium", med
    return "🟢 Low", []


def _sym(s: Session, mint: str | None) -> str:
    if not mint:
        return "token"
    t = s.get(Token, mint)
    return (t.symbol if t and t.symbol else f"{mint[:4]}…{mint[-4:]}")


def _who(s: Session, addr: str) -> str:
    tw = s.get(TrackedWallet, addr)
    if tw and tw.name:
        return tw.name
    p = s.get(WalletProfile, addr)
    if p and p.name:
        return p.name
    return f"{addr[:4]}…{addr[-4:]}"


def _call_lines(c: Call | None, now: datetime) -> list[str]:
    if c is None:
        return []
    out = [f"💰 Market cap at call: {money(c.market_cap_at_call)} · Liquidity: {money(c.liquidity_at_call)} · "
           f"Holders: {c.holders_at_call if c.holders_at_call is not None else 'n/a'}"]
    if c.smart_money_count is not None:
        out.append(f"🧠 Smart-money wallets already in: {c.smart_money_count}")
    lvl, why = risk_level(c)
    out.append(f"🛡 Risk: {lvl}" + (f" ({', '.join(why)})" if why else ""))
    if c.called_at:
        out.append(f"⏱ CORESIGHT called it {ago(c.called_at, now)} ({local_time(c.called_at)})")
    if c.peak_multiple:
        out.append(f"📈 Best so far: {c.peak_multiple:.2f}x since the call")
    return out


def format_message(s: Session, ev: ActivityEvent, now: datetime | None = None) -> str:
    now = now or utcnow()
    d = ev.details or {}
    sym = html.escape(_sym(s, ev.mint))
    call = s.get(Call, ev.mint) if ev.mint else None
    t = ev.event_type
    lines: list[str] = []

    if t == "smart_money_entry":
        lines.append(f"🟢 <b>Strong call: {sym}</b>")
        lines.append(f"{d.get('smart_money_count', '?')} smart-money wallets were already in {sym} when CORESIGHT called it.")
        lines += [ln for ln in _call_lines(call, now) if not ln.startswith("🧠")]
    elif t == "new_call":
        lines.append(f"🆕 <b>New CORESIGHT call: {sym}</b>")
        lines += _call_lines(call, now)
    elif t == "new_peak":
        lines.append(f"🚀 <b>{sym} is up {d.get('peak_multiple', 0):.2f}x since the call</b>")
        lines.append("Its market cap reached " + money(d.get("peak_market_cap")) + f" (peak at {local_time(ev.occurred_at)}).")
        if call and call.called_at:
            lines.append(f"⏱ CORESIGHT called it {ago(call.called_at, now)} ({local_time(call.called_at)})")
        lines.append("Note: this is the peak; the price now may be lower.")
    elif t == "risk_flag":
        lvl, why = risk_level(call)
        lines.append(f"⚠️ <b>Risky call: {sym}</b>")
        lines.append("Be careful: " + (", ".join(why) if why else html.escape(ev.reason)) + ".")
        lines += [ln for ln in _call_lines(call, now) if not ln.startswith("🛡")]
    elif t in ("tracked_wallet_buy", "tracked_wallet_sell"):
        buy = t == "tracked_wallet_buy"
        who = html.escape(_who(s, ev.wallets[0])) if ev.wallets else "A wallet you follow"
        lines.append(f"{'🟢' if buy else '🔴'} <b>{who} {'bought' if buy else 'sold'} {sym}</b>")
        lines.append(f"{'Spent' if buy else 'Received'} {num(d.get('quote_amount'))} {html.escape(str(d.get('quote_symbol') or ''))} "
                     f"for {num(d.get('token_amount'))} {sym}.")
        lines.append(f"⏱ {ago(ev.occurred_at, now)} ({local_time(ev.occurred_at)})")
        p = s.get(WalletProfile, ev.wallets[0]) if ev.wallets else None
        if p and p.realized_pnl is not None:
            wr = f", win rate {p.win_rate:.0f}%" if p.win_rate is not None else ""
            lines.append(f"📊 This wallet's track record: {money(p.realized_pnl)} realized profit{wr}")
        if call:
            lines.append(f"ℹ️ CORESIGHT called {sym} {ago(call.called_at, now)} with {call.smart_money_count or 0} smart wallets in.")
    elif t == "wallet_cluster":
        n = d.get("wallet_count", len(ev.wallets))
        lines.append(f"🧩 <b>{n} profitable wallets bought {sym} within {d.get('span_minutes', '?')} min</b>")
        for p in (d.get("participants") or [])[:6]:
            w = p.get("wallet", "")
            when = datetime.fromisoformat(p["entry_at"]) if p.get("entry_at") else None
            lines.append(f"• {html.escape(_who(s, w))}: bought {local_time(when)} · realized profit {money(p.get('realized_pnl'))}")
        lines.append("This shows timing only; it doesn't prove the wallets belong to the same person.")
        lines += _call_lines(call, now)
    elif t == "new_smart_wallet":
        w = ev.wallets[0] if ev.wallets else ""
        lines.append("💎 <b>New profitable wallet found</b>")
        lines.append(f"{w[:4]}…{w[-4:]} has {money(d.get('total_profit_usd'))} realized profit across "
                     f"{d.get('tokens_traded') or '?'} tokens. Found among the traders of {sym}.")
        lines.append("Tap Follow on the dashboard to get its buys and sells.")
    elif t == "narrative_momentum":
        nar = s.get(Narrative, ev.narrative_id) if ev.narrative_id else None
        lines.append(f"📈 <b>{html.escape(nar.name if nar else 'A narrative')} is heating up</b>")
        lines.append(f"{d.get('calls_24h')} CORESIGHT calls in the last 24 h (vs {d.get('calls_prev_24h')} the day before).")
    else:
        lines.append(f"<b>{html.escape(t)}</b>")
        lines.append(html.escape(ev.reason))

    links = []
    if ev.mint:
        links.append(f'<a href="https://dexscreener.com/solana/{ev.mint}">Chart</a>')
    base = get_settings().public_base_url.rstrip("/")
    if base and ev.mint:
        links.append(f'<a href="{base}/tokens/{ev.mint}">Details</a>')
    if base and ev.wallets and t in ("tracked_wallet_buy", "tracked_wallet_sell", "new_smart_wallet"):
        links.append(f'<a href="{base}/smart-money/{ev.wallets[0]}">Wallet</a>')
    if d.get("signature"):
        links.append(f'<a href="https://solscan.io/tx/{html.escape(str(d["signature"]))}">Transaction</a>')
    if links:
        lines.append(" · ".join(links))
    if ev.mint:
        lines.append(f"<code>{ev.mint}</code>")
    return "\n".join(lines)


def format_trades(s: Session, evs: list[ActivityEvent], now: datetime | None = None) -> str:
    """One message for several buys/sells by the same wallet (a burst of quick trades)."""
    now = now or utcnow()
    addr = evs[0].wallets[0]
    who = html.escape(_who(s, addr))
    buys = sum(e.event_type == "tracked_wallet_buy" for e in evs)
    sells = len(evs) - buys
    parts = [f"{buys} buy{'s' if buys != 1 else ''}" if buys else "", f"{sells} sell{'s' if sells != 1 else ''}" if sells else ""]
    lines = [f"👛 <b>{who}: {' and '.join(p for p in parts if p)}</b>"]
    for e in sorted(evs, key=lambda e: e.occurred_at):
        d = e.details or {}
        sym = html.escape(_sym(s, e.mint))
        q = f"{num(d.get('quote_amount'))} {html.escape(str(d.get('quote_symbol') or ''))}"
        if e.event_type == "tracked_wallet_buy":
            lines.append(f"🟢 Bought {sym}: spent {q} · {local_time(e.occurred_at)}")
        else:
            lines.append(f"🔴 Sold {sym}: received {q} · {local_time(e.occurred_at)}")
        call = s.get(Call, e.mint) if e.mint else None
        if call:
            lines.append(f"   ℹ️ CORESIGHT called {sym} {ago(call.called_at, now)}")
        links = [f'<a href="https://dexscreener.com/solana/{e.mint}">Chart</a>']
        if d.get("signature"):
            links.append(f'<a href="https://solscan.io/tx/{html.escape(str(d["signature"]))}">Tx</a>')
        lines.append("   " + " · ".join(links))
    p = s.get(WalletProfile, addr)
    if p and p.realized_pnl is not None:
        wr = f", win rate {p.win_rate:.0f}%" if p.win_rate is not None else ""
        lines.append(f"📊 Track record: {money(p.realized_pnl)} realized profit{wr}")
    base = get_settings().public_base_url.rstrip("/")
    if base:
        lines.append(f'<a href="{base}/wallets/{addr}">Open wallet</a>')
    return "\n".join(lines)
