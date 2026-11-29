import httpx
import respx
from sqlalchemy import func, select

from app import db
from app.collectors.jobs import JOBS, run_job
from app.coresight.client import CoresightClient
from app.models import ApiRequestLog, Call, CallSnapshot, CollectionJob, StatsSnapshot
from app.services import _log_request
from app.util import get_setting

from .conftest import BASE, M1, M2, M3, call_rec, meta


def client():
    async def nosleep(_):
        pass

    return CoresightClient(BASE, "cs_test_x", cache_ttl=0, on_request=_log_request, sleep=nosleep)


STATS = {"data": {"window": "7d", "calls": 10, "measured": 8, "win_rate": 0.3, "avg_peak_multiple": 1.8,
                  "median_peak_multiple": 1.2, "best_multiple": 9.1, "measured_at": "2026-11-29T00:00:00Z"},
         "meta": meta(delay=15)}


@respx.mock
async def test_full_flow_backfill_then_changes():
    respx.get(f"{BASE}/v1/stats").mock(return_value=httpx.Response(200, json=STATS))
    calls_route = respx.get(f"{BASE}/v1/calls").mock(side_effect=[
        httpx.Response(200, json={"data": [call_rec(M1, "AAA"), call_rec(M2, "BBB", smc=4)],
                                  "meta": meta(has_more=True, cursor="p2")}),
        httpx.Response(200, json={"data": [call_rec(M3, "CCC", called_at="2026-11-28T11:00:00Z")], "meta": meta()}),
    ])
    c = client()
    r = await run_job("sync_changes", c, JOBS["sync_changes"])  # no backfill yet -> backfills
    assert r["status"] == "success" and r["fetched"] == 3 and r["new"] == 3
    assert calls_route.calls[0].request.url.params["limit"] == "50"  # starter page cap
    assert calls_route.calls[0].request.url.params["order"] == "asc"

    changes = respx.get(f"{BASE}/v1/changes").mock(return_value=httpx.Response(200, json={
        "data": [call_rec(M1, "AAA", updated_at="2026-11-29T01:00:00Z", peak=3.0, status="measured")],
        "meta": meta()}))
    r = await run_job("sync_changes", c, JOBS["sync_changes"])
    assert r["status"] == "success" and r["fetched"] == 1
    assert changes.calls[0].request.url.params["since"] == "2026-11-28T11:00:00Z"
    with db.SessionLocal() as s:
        assert s.get(Call, M1).peak_multiple == 3.0
        assert s.scalar(select(func.count()).select_from(CallSnapshot)) == 4
        assert get_setting(s, "changes_since") == "2026-11-29T01:00:00Z"
        assert get_setting(s, "coresight_plan") == "starter"
        assert s.scalar(select(func.count()).select_from(StatsSnapshot)) == 1
        assert s.scalar(select(func.count()).select_from(ApiRequestLog)) == 4
        assert s.scalar(select(func.count()).select_from(CollectionJob)) == 2


@respx.mock
async def test_changes_422_rebaselines_with_backfill():
    respx.get(f"{BASE}/v1/stats").mock(return_value=httpx.Response(200, json=STATS))
    respx.get(f"{BASE}/v1/calls").mock(return_value=httpx.Response(200, json={"data": [call_rec(M1, "AAA")], "meta": meta()}))
    c = client()
    await run_job("backfill_calls", c, JOBS["backfill_calls"])
    respx.get(f"{BASE}/v1/changes").mock(return_value=httpx.Response(422, json={"error": {"code": "out_of_range"}}))
    r = await run_job("sync_changes", c, JOBS["sync_changes"])
    assert r["status"] == "success" and "backfilled" in r["message"]


@respx.mock
async def test_rejects_skipped_without_request_on_non_pro():
    respx.get(f"{BASE}/v1/stats").mock(return_value=httpx.Response(200, json=STATS))
    rej = respx.get(f"{BASE}/v1/rejects")
    r = await run_job("sync_rejects", client(), JOBS["sync_rejects"])
    assert r["status"] == "skipped" and rej.call_count == 0


@respx.mock
async def test_smart_wallets_unavailable_recorded():
    respx.get(f"{BASE}/v1/smart-wallets").mock(return_value=httpx.Response(404, json={"error": {"code": "not_found"}}))
    r = await run_job("probe_smart_wallets", client(), JOBS["probe_smart_wallets"])
    assert r["status"] == "skipped"
    with db.SessionLocal() as s:
        assert get_setting(s, "smart_wallets_status")["available"] is False


@respx.mock
async def test_401_marks_auth_failed():
    respx.get(f"{BASE}/v1/stats").mock(return_value=httpx.Response(401, json={"error": {"code": "invalid_key"}}))
    r = await run_job("detect_plan", client(), JOBS["detect_plan"])
    assert r["status"] == "failed"
    with db.SessionLocal() as s:
        assert get_setting(s, "coresight_auth")["ok"] is False


async def test_overlapping_job_is_skipped():
    import asyncio

    gate = asyncio.Event()

    async def slow(_c):
        await gate.wait()
        from app.collectors.jobs import JobResult
        return JobResult()

    c = client()
    t = asyncio.create_task(run_job("x", c, slow))
    await asyncio.sleep(0.05)
    r2 = await run_job("x", c, slow)
    gate.set()
    await t
    assert r2["status"] == "skipped"
