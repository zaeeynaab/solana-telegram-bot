"""Scheduled collection jobs.

Request budget strategy (see API_USAGE.md):
  * detect_plan: 1 request (/v1/stats?window=7d) to learn the plan from meta.delay_minutes.
  * calls backfill: runs once, pages /v1/calls oldest-first at the plan's max page size.
  * changes sync: pages /v1/changes since the last seen updated_at (usually 1 request).
  * rejects: Pro only; skipped without a request on other plans.
  * stats: one request per window the plan allows.
  * smart wallets: probed at most daily while the endpoint is "coming soon".

Overlap protection: an in-process asyncio lock per job, plus a DB check for a
'running' row younger than STALE_MINUTES (protects against a second process).
"""
from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import timedelta

from sqlalchemy import select

from .. import db
from ..coresight.client import PAGE_CAP_BY_PLAN, CoresightClient, CoresightError
from ..engines.narratives import detect_momentum
from ..models import Call, CollectionJob, utcnow
from ..util import get_setting, iso, set_setting
from .ingest import insert_stats, upsert_call, upsert_reject, upsert_smart_wallet

log = logging.getLogger("narrative_radar.jobs")
STALE_MINUTES = 30
HISTORY_DAYS = {"sandbox": 7, "starter": 30, "pro": 60}
STATS_WINDOWS = {"sandbox": ["7d"], "starter": ["7d", "30d"], "pro": ["7d", "30d", "60d"]}

_locks: dict[str, asyncio.Lock] = {}


@dataclass
class JobResult:
    fetched: int = 0
    new: int = 0
    message: str = ""
    skipped: bool = False
    requests: int | None = None  # set by jobs that use another provider's client


async def run_job(name: str, client: CoresightClient, fn: Callable[[CoresightClient], Awaitable[JobResult]]) -> dict:
    lock = _locks.setdefault(name, asyncio.Lock())
    if lock.locked():
        return {"job": name, "status": "skipped", "message": "already running"}
    async with lock:
        with db.SessionLocal() as s:
            cutoff = utcnow() - timedelta(minutes=STALE_MINUTES)
            running = s.scalar(
                select(CollectionJob.id).where(
                    CollectionJob.job_name == name, CollectionJob.status == "running", CollectionJob.started_at > cutoff
                )
            )
            if running:
                return {"job": name, "status": "skipped", "message": "running in another process"}
            job = CollectionJob(job_name=name, status="running")
            s.add(job)
            s.commit()
            job_id = job.id
        before = client.state.requests_made
        status, msg, res = "success", "", JobResult()
        try:
            res = await fn(client)
            status = "skipped" if res.skipped else "success"
            msg = res.message
        except CoresightError as e:
            status, msg = "failed", f"CORESIGHT {e.status} {e.code}: {e.message}"
            with db.SessionLocal() as s:
                if e.status == 401:
                    set_setting(s, "coresight_auth", {"ok": False, "code": e.code, "checked_at": iso(utcnow())})
                    s.commit()
        except Exception as e:  # keep the scheduler alive; record the failure
            log.exception("job %s failed", name)
            status, msg = "failed", f"{type(e).__name__}: {e}"
        with db.SessionLocal() as s:
            job = s.get(CollectionJob, job_id)
            job.status = status
            job.finished_at = utcnow()
            job.requests_made = res.requests if res.requests is not None else client.state.requests_made - before
            job.records_fetched = res.fetched
            job.records_new = res.new
            job.message = msg[:2000]
            s.commit()
        return {"job": name, "status": status, "message": msg, "fetched": res.fetched, "new": res.new,
                "requests": res.requests if res.requests is not None else client.state.requests_made - before}


# ------------------------------------------------------------------ helpers
def _plan(s) -> str | None:
    return get_setting(s, "coresight_plan")


async def detect_plan(client: CoresightClient) -> JobResult:
    data = await client.stats("7d")
    with db.SessionLocal() as s:
        set_setting(s, "coresight_auth", {"ok": True, "checked_at": iso(utcnow())})
        if client.state.plan:
            set_setting(s, "coresight_plan", client.state.plan)
        set_setting(s, "coresight_delay_minutes", client.state.delay_minutes)
        set_setting(s, "coresight_api_version", client.state.api_version)
        stats = data.get("data", data)
        if isinstance(stats, dict) and stats.get("window"):
            insert_stats(s, stats)
        s.commit()
    return JobResult(fetched=1, message=f"plan={client.state.plan} delay={client.state.delay_minutes}")


async def _ensure_plan(client: CoresightClient) -> str:
    with db.SessionLocal() as s:
        plan = _plan(s)
    if not plan:
        await detect_plan(client)
        with db.SessionLocal() as s:
            plan = _plan(s)
    return plan or "sandbox"


def _page_size(s, plan: str) -> int:
    return int(get_setting(s, "page_size_override") or PAGE_CAP_BY_PLAN.get(plan, 25))


async def backfill_calls(client: CoresightClient) -> JobResult:
    plan = await _ensure_plan(client)
    with db.SessionLocal() as s:
        limit = _page_size(s, plan)
    res = JobResult()
    max_updated = None
    async for rows, _meta in client.iter_calls(limit=limit, order="asc"):
        with db.SessionLocal() as s:
            for rec in rows:
                r = upsert_call(s, rec, endpoint="/v1/calls", backfill=True)
                res.fetched += 1
                res.new += int(r.get("new", False))
            mu = s.scalar(select(Call.source_updated_at).order_by(Call.source_updated_at.desc()).limit(1))
            s.commit()
        max_updated = mu or max_updated
    with db.SessionLocal() as s:
        set_setting(s, "calls_backfill_completed_at", iso(utcnow()))
        set_setting(s, "changes_since", iso(max_updated or utcnow()))
        s.commit()
    res.message = f"backfilled {res.fetched} calls ({res.new} new) at page size {limit}"
    return res


async def sync_changes(client: CoresightClient) -> JobResult:
    plan = await _ensure_plan(client)
    with db.SessionLocal() as s:
        done = get_setting(s, "calls_backfill_completed_at")
        since = get_setting(s, "changes_since")
        limit = _page_size(s, plan)
    if not done or not since:
        return await backfill_calls(client)
    res = JobResult()
    newest = since
    try:
        async for rows, _meta in client.iter_changes(since=since, limit=limit):
            with db.SessionLocal() as s:
                for rec in rows:
                    r = upsert_call(s, rec, endpoint="/v1/changes", backfill=False)
                    res.fetched += 1
                    res.new += int(r.get("new", False))
                    upd = (rec.get("call") or rec).get("updated_at")
                    if upd and upd > newest:
                        newest = upd
                detect_momentum(s, **_momentum_params(s))
                s.commit()
    except CoresightError as e:
        if e.status == 422:  # 'since' fell outside the plan's history window: re-baseline
            with db.SessionLocal() as s:
                set_setting(s, "calls_backfill_completed_at", None)
                s.commit()
            return await backfill_calls(client)
        raise
    with db.SessionLocal() as s:
        set_setting(s, "changes_since", newest)
        set_setting(s, "last_successful_sync_at", iso(utcnow()))
        detect_momentum(s, **_momentum_params(s))
        s.commit()
    res.message = f"{res.fetched} changed calls ({res.new} new) since {since}"
    return res


def _momentum_params(s) -> dict:
    from ..models import AlertRule

    rule = s.get(AlertRule, "narrative_momentum")
    p = (rule.params if rule else None) or {}
    return {"min_calls": int(p.get("min_calls_24h", 3)), "min_ratio": float(p.get("min_ratio", 2.0))}


async def sync_rejects(client: CoresightClient) -> JobResult:
    plan = await _ensure_plan(client)
    if plan != "pro":
        return JobResult(skipped=True, message=f"/v1/rejects requires Pro (current plan: {plan}); no request made")
    with db.SessionLocal() as s:
        since = get_setting(s, "rejects_since")
        limit = _page_size(s, plan)
    first_run = since is None
    res = JobResult()
    newest = since
    try:
        async for rows, _ in client.iter_rejects(limit=limit, since=since, order="asc"):
            with db.SessionLocal() as s:
                for rec in rows:
                    res.new += int(upsert_reject(s, rec, backfill=first_run))
                    res.fetched += 1
                    ts = rec.get("rejected_at")
                    if ts and (newest is None or ts > newest):
                        newest = ts
                s.commit()
    except CoresightError as e:
        if e.status == 403:
            return JobResult(skipped=True, message="plan_required: rejects not included in this plan")
        raise
    with db.SessionLocal() as s:
        set_setting(s, "rejects_since", newest)
        s.commit()
    res.message = f"{res.fetched} rejects ({res.new} new)"
    return res


async def collect_stats(client: CoresightClient) -> JobResult:
    plan = await _ensure_plan(client)
    res = JobResult()
    for window in STATS_WINDOWS.get(plan, ["7d"]):
        try:
            data = await client.stats(window)
        except CoresightError as e:
            if e.status == 422:
                continue
            raise
        rec = data.get("data", data)
        with db.SessionLocal() as s:
            res.new += int(insert_stats(s, rec))
            s.commit()
        res.fetched += 1
    res.message = f"stats windows collected: {res.fetched}"
    return res


async def probe_smart_wallets(client: CoresightClient) -> JobResult:
    res = JobResult()
    with db.SessionLocal() as s:
        first_run = not get_setting(s, "smart_wallets_first_collected_at")
    try:
        async for rows, _ in client.iter_smart_wallets(limit=50):
            with db.SessionLocal() as s:
                for rec in rows:
                    r = upsert_smart_wallet(s, rec, backfill=first_run)
                    res.fetched += 0 if r.get("skipped") else 1
                    res.new += int(r.get("new", False))
                s.commit()
    except CoresightError as e:
        with db.SessionLocal() as s:
            set_setting(s, "smart_wallets_status",
                        {"available": False, "status": e.status, "code": e.code, "checked_at": iso(utcnow())})
            s.commit()
        if e.status in (401,):
            raise
        return JobResult(skipped=True, message=f"/v1/smart-wallets unavailable: {e.status} {e.code}")
    with db.SessionLocal() as s:
        set_setting(s, "smart_wallets_status", {"available": res.fetched > 0, "status": 200,
                                                "checked_at": iso(utcnow()), "wallets": res.fetched})
        if res.fetched and first_run:
            set_setting(s, "smart_wallets_first_collected_at", iso(utcnow()))
        s.commit()
    res.message = f"{res.fetched} smart wallets ({res.new} new)"
    return res


JOBS: dict[str, Callable[[CoresightClient], Awaitable[JobResult]]] = {
    "detect_plan": detect_plan,
    "backfill_calls": backfill_calls,
    "sync_changes": sync_changes,
    "sync_rejects": sync_rejects,
    "collect_stats": collect_stats,
    "probe_smart_wallets": probe_smart_wallets,
}
