"""ORM models. Identifiers: Solana mint addresses for tokens, public addresses for wallets.

All timestamps are stored as naive UTC datetimes.
History is preserved: current-state rows (calls, smart_wallets) are paired with
append-only snapshot tables that are never overwritten.
"""
from datetime import datetime, timezone

from sqlalchemy import (
    JSON,
    Boolean,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from .db import Base


def utcnow() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


# ---------------------------------------------------------------- tokens / calls
class Token(Base):
    __tablename__ = "tokens"
    mint: Mapped[str] = mapped_column(String(64), primary_key=True)
    symbol: Mapped[str | None] = mapped_column(String(64))
    name: Mapped[str | None] = mapped_column(String(256))
    source: Mapped[str] = mapped_column(String(32), default="coresight")  # coresight | manual
    first_seen_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, onupdate=utcnow)

    call: Mapped["Call | None"] = relationship(back_populates="token", uselist=False)


class Call(Base):
    """Current state of a CORESIGHT call (one call per token mint)."""

    __tablename__ = "calls"
    mint: Mapped[str] = mapped_column(ForeignKey("tokens.mint"), primary_key=True)
    called_at: Mapped[datetime | None] = mapped_column(DateTime, index=True)
    visible_at: Mapped[datetime | None] = mapped_column(DateTime)
    tier: Mapped[int | None] = mapped_column(Integer)
    market_cap_at_call: Mapped[float | None] = mapped_column(Float)
    liquidity_at_call: Mapped[float | None] = mapped_column(Float)
    holders_at_call: Mapped[int | None] = mapped_column(Integer)
    alpha_score: Mapped[float | None] = mapped_column(Float)
    rug_ratio: Mapped[float | None] = mapped_column(Float)
    bundler_rate: Mapped[float | None] = mapped_column(Float)
    top10_rate: Mapped[float | None] = mapped_column(Float)
    smart_money_count: Mapped[int | None] = mapped_column(Integer, index=True)
    outcome_status: Mapped[str | None] = mapped_column(String(32))
    peak_multiple: Mapped[float | None] = mapped_column(Float)
    peak_market_cap: Mapped[float | None] = mapped_column(Float)
    peak_at: Mapped[datetime | None] = mapped_column(DateTime)
    current_multiple: Mapped[float | None] = mapped_column(Float)
    measured_at: Mapped[datetime | None] = mapped_column(DateTime)
    source_updated_at: Mapped[datetime | None] = mapped_column(DateTime, index=True)
    first_collected_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    last_collected_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    raw: Mapped[dict] = mapped_column(JSON, default=dict)

    token: Mapped[Token] = relationship(back_populates="call")


class CallSnapshot(Base):
    """Append-only history: one row per distinct version (source updated_at) of a call."""

    __tablename__ = "call_snapshots"
    __table_args__ = (UniqueConstraint("mint", "source_updated_at", name="uq_call_snapshot_version"),)
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    mint: Mapped[str] = mapped_column(ForeignKey("tokens.mint"), index=True)
    source_updated_at: Mapped[datetime | None] = mapped_column(DateTime)
    collected_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, index=True)
    source_endpoint: Mapped[str] = mapped_column(String(64))
    outcome_status: Mapped[str | None] = mapped_column(String(32))
    peak_multiple: Mapped[float | None] = mapped_column(Float)
    peak_market_cap: Mapped[float | None] = mapped_column(Float)
    current_multiple: Mapped[float | None] = mapped_column(Float)
    measured_at: Mapped[datetime | None] = mapped_column(DateTime)
    raw: Mapped[dict] = mapped_column(JSON, default=dict)


class Reject(Base):
    __tablename__ = "rejects"
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    mint: Mapped[str] = mapped_column(String(64), index=True)
    symbol: Mapped[str | None] = mapped_column(String(64))
    rejected_at: Mapped[datetime | None] = mapped_column(DateTime, index=True)
    visible_at: Mapped[datetime | None] = mapped_column(DateTime)
    reason: Mapped[str | None] = mapped_column(String(128))
    market_cap_at_reject: Mapped[float | None] = mapped_column(Float)
    liquidity_at_reject: Mapped[float | None] = mapped_column(Float)
    holders_at_reject: Mapped[int | None] = mapped_column(Integer)
    alpha_score: Mapped[float | None] = mapped_column(Float)
    rug_ratio: Mapped[float | None] = mapped_column(Float)
    top10_rate: Mapped[float | None] = mapped_column(Float)
    outcome: Mapped[dict | None] = mapped_column(JSON)
    first_collected_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    last_collected_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    raw: Mapped[dict] = mapped_column(JSON, default=dict)


class StatsSnapshot(Base):
    __tablename__ = "stats_snapshots"
    __table_args__ = (UniqueConstraint("window", "measured_at", name="uq_stats_window_measured"),)
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    window: Mapped[str] = mapped_column(String(8))
    calls: Mapped[int | None] = mapped_column(Integer)
    measured: Mapped[int | None] = mapped_column(Integer)
    win_rate: Mapped[float | None] = mapped_column(Float)
    avg_peak_multiple: Mapped[float | None] = mapped_column(Float)
    median_peak_multiple: Mapped[float | None] = mapped_column(Float)
    best_multiple: Mapped[float | None] = mapped_column(Float)
    measured_at: Mapped[datetime | None] = mapped_column(DateTime)
    collected_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, index=True)
    raw: Mapped[dict] = mapped_column(JSON, default=dict)


# ---------------------------------------------------------------- smart wallets (CORESIGHT, "coming soon")
class SmartWallet(Base):
    __tablename__ = "smart_wallets"
    wallet: Mapped[str] = mapped_column(String(64), primary_key=True)
    label: Mapped[str | None] = mapped_column(String(128))
    score: Mapped[float | None] = mapped_column(Float)
    tags: Mapped[list] = mapped_column(JSON, default=list)
    flags: Mapped[list] = mapped_column(JSON, default=list)
    added_at: Mapped[datetime | None] = mapped_column(DateTime)
    last_checked_at: Mapped[datetime | None] = mapped_column(DateTime)
    calls_traded: Mapped[int | None] = mapped_column(Integer)
    total_profit_usd: Mapped[float | None] = mapped_column(Float)
    first_collected_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, index=True)
    last_collected_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    raw: Mapped[dict] = mapped_column(JSON, default=dict)


class SmartWalletSnapshot(Base):
    __tablename__ = "smart_wallet_snapshots"
    __table_args__ = (UniqueConstraint("wallet", "last_checked_at", name="uq_sw_snapshot"),)
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    wallet: Mapped[str] = mapped_column(String(64), index=True)
    last_checked_at: Mapped[datetime | None] = mapped_column(DateTime)
    score: Mapped[float | None] = mapped_column(Float)
    calls_traded: Mapped[int | None] = mapped_column(Integer)
    total_profit_usd: Mapped[float | None] = mapped_column(Float)
    collected_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    raw: Mapped[dict] = mapped_column(JSON, default=dict)


class SmartWalletCall(Base):
    """Realized profit of a smart wallet on one CORESIGHT call (source_calls[])."""

    __tablename__ = "smart_wallet_calls"
    __table_args__ = (UniqueConstraint("wallet", "mint", name="uq_sw_call"),)
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    wallet: Mapped[str] = mapped_column(String(64), index=True)
    mint: Mapped[str] = mapped_column(String(64), index=True)
    symbol: Mapped[str | None] = mapped_column(String(64))
    profit_usd: Mapped[float | None] = mapped_column(Float)
    collected_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)


# ---------------------------------------------------------------- narratives
class Narrative(Base):
    __tablename__ = "narratives"
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(128), unique=True)
    description: Mapped[str | None] = mapped_column(Text)
    # Keywords only produce *suggestions* that a user must confirm (never auto-classify by name).
    keywords: Mapped[list] = mapped_column(JSON, default=list)
    is_custom: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)

    tokens: Mapped[list["NarrativeToken"]] = relationship(
        back_populates="narrative", cascade="all, delete-orphan"
    )


class NarrativeToken(Base):
    __tablename__ = "narrative_tokens"
    __table_args__ = (UniqueConstraint("narrative_id", "mint", name="uq_narrative_token"),)
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    narrative_id: Mapped[int] = mapped_column(ForeignKey("narratives.id", ondelete="CASCADE"), index=True)
    mint: Mapped[str] = mapped_column(ForeignKey("tokens.mint"), index=True)
    method: Mapped[str] = mapped_column(String(32), default="manual")  # manual | suggestion_confirmed
    evidence: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)

    narrative: Mapped[Narrative] = relationship(back_populates="tokens")


class NarrativeSuggestionDismissal(Base):
    __tablename__ = "narrative_suggestion_dismissals"
    __table_args__ = (UniqueConstraint("narrative_id", "mint", name="uq_suggestion_dismissal"),)
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    narrative_id: Mapped[int] = mapped_column(ForeignKey("narratives.id", ondelete="CASCADE"))
    mint: Mapped[str] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)


# ---------------------------------------------------------------- user wallets / watchlists
class TrackedWallet(Base):
    __tablename__ = "tracked_wallets"
    address: Mapped[str] = mapped_column(String(64), primary_key=True)
    name: Mapped[str | None] = mapped_column(String(128))
    following: Mapped[bool] = mapped_column(Boolean, default=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)

    labels: Mapped[list["WalletLabel"]] = relationship(cascade="all, delete-orphan")
    notes: Mapped[list["WalletNote"]] = relationship(cascade="all, delete-orphan")


class WalletLabel(Base):
    __tablename__ = "wallet_labels"
    __table_args__ = (UniqueConstraint("address", "label", name="uq_wallet_label"),)
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    address: Mapped[str] = mapped_column(ForeignKey("tracked_wallets.address", ondelete="CASCADE"))
    label: Mapped[str] = mapped_column(String(64))


class WalletNote(Base):
    __tablename__ = "wallet_notes"
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    address: Mapped[str] = mapped_column(ForeignKey("tracked_wallets.address", ondelete="CASCADE"), index=True)
    body: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)


class Watchlist(Base):
    __tablename__ = "watchlists"
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(128), unique=True)
    kind: Mapped[str] = mapped_column(String(16))  # token | wallet
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    items: Mapped[list["WatchlistItem"]] = relationship(cascade="all, delete-orphan")


class WatchlistItem(Base):
    __tablename__ = "watchlist_items"
    __table_args__ = (UniqueConstraint("watchlist_id", "ref", name="uq_watchlist_item"),)
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    watchlist_id: Mapped[int] = mapped_column(ForeignKey("watchlists.id", ondelete="CASCADE"), index=True)
    ref: Mapped[str] = mapped_column(String(64))  # mint or wallet address
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)


# ---------------------------------------------------------------- activity / alerts
class ActivityEvent(Base):
    __tablename__ = "activity_events"
    __table_args__ = (Index("ix_events_type_time", "event_type", "occurred_at"),)
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    event_type: Mapped[str] = mapped_column(String(48))
    mint: Mapped[str | None] = mapped_column(String(64), index=True)
    wallets: Mapped[list] = mapped_column(JSON, default=list)
    narrative_id: Mapped[int | None] = mapped_column(Integer, index=True)
    occurred_at: Mapped[datetime] = mapped_column(DateTime, index=True)
    reason: Mapped[str] = mapped_column(Text)
    details: Mapped[dict] = mapped_column(JSON, default=dict)
    dedupe_key: Mapped[str] = mapped_column(String(256), unique=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)


class AlertRule(Base):
    __tablename__ = "alert_rules"
    alert_type: Mapped[str] = mapped_column(String(48), primary_key=True)
    enabled: Mapped[bool] = mapped_column(Boolean, default=False)
    params: Mapped[dict] = mapped_column(JSON, default=dict)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, onupdate=utcnow)


class AlertHistory(Base):
    __tablename__ = "alert_history"
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    alert_type: Mapped[str] = mapped_column(String(48), index=True)
    event_id: Mapped[int | None] = mapped_column(ForeignKey("activity_events.id"))
    dedupe_key: Mapped[str] = mapped_column(String(256), unique=True)
    message: Mapped[str] = mapped_column(Text)
    status: Mapped[str] = mapped_column(String(16))  # sent | failed
    error: Mapped[str | None] = mapped_column(Text)
    attempts: Mapped[int] = mapped_column(Integer, default=1)
    sent_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, index=True)


# ---------------------------------------------------------------- operations
class ApiRequestLog(Base):
    __tablename__ = "api_request_logs"
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    method: Mapped[str] = mapped_column(String(8))
    path: Mapped[str] = mapped_column(String(256), index=True)
    params: Mapped[dict] = mapped_column(JSON, default=dict)
    status_code: Mapped[int | None] = mapped_column(Integer)
    error_code: Mapped[str | None] = mapped_column(String(64))
    duration_ms: Mapped[int | None] = mapped_column(Integer)
    rate_limit: Mapped[int | None] = mapped_column(Integer)
    rate_remaining: Mapped[int | None] = mapped_column(Integer)
    delay_minutes: Mapped[int | None] = mapped_column(Integer)
    attempt: Mapped[int] = mapped_column(Integer, default=1)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, index=True)


class CollectionJob(Base):
    __tablename__ = "collection_jobs"
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    job_name: Mapped[str] = mapped_column(String(64), index=True)
    status: Mapped[str] = mapped_column(String(16))  # running | success | failed | skipped
    started_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, index=True)
    finished_at: Mapped[datetime | None] = mapped_column(DateTime)
    requests_made: Mapped[int] = mapped_column(Integer, default=0)
    records_fetched: Mapped[int] = mapped_column(Integer, default=0)
    records_new: Mapped[int] = mapped_column(Integer, default=0)
    message: Mapped[str | None] = mapped_column(Text)


class SystemSetting(Base):
    """Key/value store for user settings and collector cursors/state."""

    __tablename__ = "system_settings"
    key: Mapped[str] = mapped_column(String(128), primary_key=True)
    value: Mapped[dict | list | str | int | float | bool | None] = mapped_column(JSON)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, onupdate=utcnow)
