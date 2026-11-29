"""Process-wide services: the shared CORESIGHT client and the scheduler."""
from __future__ import annotations

import logging
from datetime import datetime, timedelta

from apscheduler.schedulers.asyncio import AsyncIOScheduler

from . import db
from .alerts.telegram import dispatch
from .collectors.jobs import JOBS, run_job
from .config import get_settings
from .coresight.client import CoresightClient, RequestRecord
from .models import ApiRequestLog, utcnow
from .util import get_setting

log = logging.getLogger("narrative_radar")
_client: CoresightClient | None = None
scheduler: AsyncIOScheduler | None = None

INTERVAL_KEYS = {
    "sync_changes": "changes_interval_minutes",
    "collect_stats": "stats_interval_minutes",
    "sync_rejects": "rejects_interval_minutes",
    "probe_smart_wallets": "smart_wallets_interval_minutes",
}
MIN_INTERVALS = {"sync_changes": 5, "collect_stats": 60, "sync_rejects": 15, "probe_smart_wallets": 360}


def _log_request(rec: RequestRecord) -> None:
    with db.SessionLocal() as s:
        s.add(ApiRequestLog(method=rec.method, path=rec.path, params=rec.params, status_code=rec.status_code,
                            error_code=rec.error_code, duration_ms=rec.duration_ms, rate_limit=rec.rate_limit,
                            rate_remaining=rec.rate_remaining, delay_minutes=rec.delay_minutes, attempt=rec.attempt))
        s.commit()


def get_client() -> CoresightClient:
    global _client
    if _client is None:
        st = get_settings()
        _client = CoresightClient(st.coresight_base_url, st.coresight_api_key, timeout=st.coresight_timeout_seconds,
                                  max_retries=st.coresight_max_retries, cache_ttl=st.coresight_cache_ttl_seconds,
                                  on_request=_log_request)
    return _client


def set_client(client: CoresightClient | None) -> None:
    global _client
    _client = client


def intervals() -> dict[str, int]:
    st = get_settings()
    with db.SessionLocal() as s:
        overrides = get_setting(s, "intervals", {}) or {}
    out = {}
    for job, key in INTERVAL_KEYS.items():
        v = int(overrides.get(job, getattr(st, key)))
        out[job] = max(v, MIN_INTERVALS[job])
    return out


async def run_named(name: str) -> dict:
    return await run_job(name, get_client(), JOBS[name])


async def run_alerts() -> dict:
    with db.SessionLocal() as s:
        return await dispatch(s)


def start_scheduler() -> None:
    global scheduler
    if scheduler is not None:
        return
    scheduler = AsyncIOScheduler(timezone="UTC", job_defaults={"coalesce": True, "max_instances": 1,
                                                               "misfire_grace_time": 300})
    first = datetime.utcnow() + timedelta(seconds=15)
    for job, minutes in intervals().items():
        scheduler.add_job(run_named, "interval", minutes=minutes, args=[job], id=job, next_run_time=first)
        first += timedelta(seconds=20)
    scheduler.add_job(run_alerts, "interval", minutes=get_settings().alerts_interval_minutes, id="alerts")
    scheduler.start()
    log.info("scheduler started: %s", intervals())


def reschedule() -> None:
    if scheduler is None:
        return
    for job, minutes in intervals().items():
        scheduler.reschedule_job(job, trigger="interval", minutes=minutes)


def stop_scheduler() -> None:
    global scheduler
    if scheduler is not None:
        scheduler.shutdown(wait=False)
        scheduler = None


def data_mode() -> dict:
    """'live' when CORESIGHT auth works and a sync succeeded recently, else 'historical'."""
    with db.SessionLocal() as s:
        auth = get_setting(s, "coresight_auth") or {}
        last = get_setting(s, "last_successful_sync_at") or get_setting(s, "calls_backfill_completed_at")
    iv = intervals()["sync_changes"]
    live = False
    if auth.get("ok") and last:
        from .util import parse_ts

        live = utcnow() - parse_ts(last) <= timedelta(minutes=iv * 3)
    return {"mode": "live" if live else "historical", "last_successful_sync_at": last,
            "auth_ok": auth.get("ok"), "auth_checked_at": auth.get("checked_at"), "auth_error": auth.get("code")}
