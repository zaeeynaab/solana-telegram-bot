import asyncio

import httpx
import pytest
import respx

from app.coresight.client import CoresightClient, CoresightError

from .conftest import BASE, meta


def mk(**kw):
    sleeps = []

    async def fake_sleep(t):
        sleeps.append(t)

    c = CoresightClient(BASE, "cs_test_x", sleep=fake_sleep, **kw)
    return c, sleeps


@respx.mock
async def test_sends_api_key_header_and_detects_plan():
    route = respx.get(f"{BASE}/v1/stats").mock(return_value=httpx.Response(
        200, json={"data": {"window": "7d"}, "meta": meta(delay=15)},
        headers={"X-RateLimit-Limit": "30", "X-RateLimit-Remaining": "29", "X-RateLimit-Reset": "0"}))
    c, _ = mk()
    await c.stats("7d")
    assert route.calls[0].request.headers["x-api-key"] == "cs_test_x"
    assert c.state.plan == "starter" and c.state.rate_limit == 30 and c.state.rate_remaining == 29


@respx.mock
async def test_no_header_when_key_empty():
    route = respx.get(f"{BASE}/v1/stats").mock(return_value=httpx.Response(200, json={"data": {}}))
    c = CoresightClient(BASE, "")
    await c.stats()
    assert "x-api-key" not in route.calls[0].request.headers


@respx.mock
async def test_get_cache_and_inflight_dedupe():
    route = respx.get(f"{BASE}/v1/verify").mock(return_value=httpx.Response(200, json={"data": {"called": False}}))
    c, _ = mk(cache_ttl=60)
    await asyncio.gather(*[c.verify("abc") for _ in range(5)])
    await c.verify("abc")
    assert route.call_count == 1


@respx.mock
async def test_retries_5xx_then_succeeds():
    route = respx.get(f"{BASE}/v1/stats").mock(side_effect=[
        httpx.Response(500, json={"error": {"code": "internal"}}), httpx.Response(200, json={"data": {"ok": 1}})])
    c, sleeps = mk(cache_ttl=0)
    out = await c.stats()
    assert out["data"]["ok"] == 1 and route.call_count == 2 and sleeps == [1]


@respx.mock
async def test_429_respects_retry_after():
    respx.get(f"{BASE}/v1/stats").mock(side_effect=[
        httpx.Response(429, json={"error": {"code": "rate_limited"}}, headers={"Retry-After": "3"}),
        httpx.Response(200, json={"data": {}})])
    c, sleeps = mk(cache_ttl=0)
    await c.stats()
    assert sleeps == [3.0]


@respx.mock
async def test_quota_exceeded_and_401_not_retried():
    respx.get(f"{BASE}/v1/stats").mock(return_value=httpx.Response(
        429, json={"error": {"code": "quota_exceeded", "message": "Monthly quota reached"}}))
    c, sleeps = mk(cache_ttl=0)
    with pytest.raises(CoresightError) as e:
        await c.stats()
    assert e.value.code == "quota_exceeded" and sleeps == []
    respx.get(f"{BASE}/v1/verify").mock(return_value=httpx.Response(401, json={"error": {"code": "invalid_key"}}))
    with pytest.raises(CoresightError) as e:
        await c.verify("x")
    assert e.value.status == 401


@respx.mock
async def test_pagination_follows_cursor():
    route = respx.get(f"{BASE}/v1/calls").mock(side_effect=[
        httpx.Response(200, json={"data": [{"mint": "a"}], "meta": meta(has_more=True, cursor="c1")}),
        httpx.Response(200, json={"data": [{"mint": "b"}], "meta": meta(has_more=False)})])
    c, _ = mk()
    rows = [r async for page, _ in c.iter_calls(limit=50) for r in page]
    assert [r["mint"] for r in rows] == ["a", "b"]
    assert route.calls[1].request.url.params["cursor"] == "c1"


@respx.mock
async def test_request_log_hook_never_contains_key():
    records = []
    respx.get(f"{BASE}/v1/stats").mock(return_value=httpx.Response(200, json={"data": {}}))
    c = CoresightClient(BASE, "cs_test_secret", on_request=records.append)
    await c.stats()
    assert records and "cs_test_secret" not in repr(records)


@respx.mock
async def test_plan_from_rate_limit_when_no_meta():
    # live /v1/stats returns a bare object without meta (verified 2026-11-29)
    respx.get(f"{BASE}/v1/stats").mock(return_value=httpx.Response(
        200, json={"window": "7d", "calls": 1}, headers={"X-RateLimit-Limit": "30", "X-RateLimit-Remaining": "29"}))
    c, _ = mk()
    await c.stats()
    assert c.state.plan == "starter"
