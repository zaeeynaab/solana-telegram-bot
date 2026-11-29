"""Async client for the CORESIGHT REST API (https://www.coresightbot.app/api, version 2026-11-01).

Only endpoints documented in CORESIGHT_API_AUDIT.md are implemented.

Features: TTL cache for GETs, in-flight request de-duplication, retry with
exponential backoff (5xx / network), Retry-After handling on 429, proactive
pause when X-RateLimit-Remaining hits 0, cursor pagination, and a request-log
hook. The API key is never logged.
"""
from __future__ import annotations

import asyncio
import json
import logging
import time
from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass, field
from typing import Any

import httpx

log = logging.getLogger("narrative_radar.coresight")

# Wallet returned in CORESIGHT's documentation sample for /v1/smart-wallets. If the
# live endpoint ever echoes the docs sample, it must not be stored as real data.
DOCS_SAMPLE_WALLETS = {"Hq4vXn9TrLm2WcYd7BsKp3eJ5ZaUf8GoRiN6xVtQwMdE"}
DOCS_SAMPLE_MINTS = {
    "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU",
    "4Zw3pQ8vKd2RtYh6LmNs1XbJc9EaUf5GoTiV7yWkHpDq",
    "9mXqSvmdZDS7tFUk2pV9D5kEhHcQpJbpX8jVHqUZ4eG",
}

PLAN_BY_DELAY = {10080: "sandbox", 15: "starter", 0: "pro"}
PLAN_BY_RATE_LIMIT = {10: "sandbox", 30: "starter", 120: "pro"}
PAGE_CAP_BY_PLAN ={"sandbox": 25, "starter": 50, "pro": 100}


class CoresightError(Exception):
    def __init__(self, status: int | None, code: str | None, message: str):
        super().__init__(f"{status} {code}: {message}")
        self.status = status
        self.code = code
        self.message = message


@dataclass
class RequestRecord:
    method: str
    path: str
    params: dict
    status_code: int | None
    error_code: str | None
    duration_ms: int
    rate_limit: int | None
    rate_remaining: int | None
    delay_minutes: int | None
    attempt: int


@dataclass
class _CacheEntry:
    expires: float
    value: Any


@dataclass
class ClientState:
    rate_limit: int | None = None
    rate_remaining: int | None = None
    rate_reset: float | None = None
    delay_minutes: int | None = None
    api_version: str | None = None
    requests_made: int = 0
    last_error: str | None = None
    plan: str | None = None
    extra: dict = field(default_factory=dict)


class CoresightClient:
    def __init__(
        self,
        base_url: str,
        api_key: str = "",
        *,
        timeout: float = 20.0,
        max_retries: int = 3,
        cache_ttl: float = 60.0,
        on_request: Callable[[RequestRecord], None] | None = None,
        transport: httpx.AsyncBaseTransport | None = None,
        sleep: Callable[[float], Any] = asyncio.sleep,
    ):
        headers = {"Accept": "application/json", "User-Agent": "NarrativeRadar/1.0"}
        if api_key:
            headers["x-api-key"] = api_key
        self._http = httpx.AsyncClient(
            base_url=base_url.rstrip("/"), headers=headers, timeout=timeout, transport=transport
        )
        self.max_retries = max_retries
        self.cache_ttl = cache_ttl
        self.on_request = on_request
        self._sleep = sleep
        self._cache: dict[str, _CacheEntry] = {}
        self._inflight: dict[str, asyncio.Future] = {}
        self.state = ClientState()

    async def aclose(self) -> None:
        await self._http.aclose()

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        await self.aclose()

    # ------------------------------------------------------------------ core
    @staticmethod
    def _key(method: str, path: str, params: dict | None, body: Any) -> str:
        return json.dumps([method, path, sorted((params or {}).items()), body], default=str)

    async def request(
        self, method: str, path: str, *, params: dict | None = None, body: Any = None, use_cache: bool = True
    ) -> dict:
        params = {k: v for k, v in (params or {}).items() if v is not None}
        key = self._key(method, path, params, body)
        cacheable = method == "GET" and use_cache and self.cache_ttl > 0
        if cacheable:
            hit = self._cache.get(key)
            if hit and hit.expires > time.monotonic():
                return hit.value
        if key in self._inflight:  # de-duplicate concurrent identical requests
            return await asyncio.shield(self._inflight[key])
        fut: asyncio.Future = asyncio.get_running_loop().create_future()
        self._inflight[key] = fut
        try:
            value = await self._send(method, path, params, body)
            if cacheable:
                self._cache[key] = _CacheEntry(time.monotonic() + self.cache_ttl, value)
            fut.set_result(value)
            return value
        except BaseException as e:
            fut.set_exception(e)
            fut.exception()  # mark retrieved
            raise
        finally:
            self._inflight.pop(key, None)

    async def _respect_rate_window(self) -> None:
        st = self.state
        if st.rate_remaining == 0 and st.rate_reset:
            wait = st.rate_reset - time.time()
            if 0 < wait <= 65:
                log.info("rate window exhausted; sleeping %.1fs", wait)
                await self._sleep(wait)

    def _update_state(self, resp: httpx.Response, payload: Any) -> None:
        h = resp.headers
        st = self.state
        try:
            if "x-ratelimit-limit" in h:
                st.rate_limit = int(h["x-ratelimit-limit"])
            if "x-ratelimit-remaining" in h:
                st.rate_remaining = int(h["x-ratelimit-remaining"])
            if "x-ratelimit-reset" in h:
                st.rate_reset = float(h["x-ratelimit-reset"])
        except ValueError:
            pass
        # /v1/stats returns a bare object without meta (verified live 2026-11-29), so fall back to
        # the documented per-plan rate limit (10 / 30 / 120 per minute) when no delay is known.
        if st.delay_minutes is None and st.rate_limit in PLAN_BY_RATE_LIMIT:
            st.plan = PLAN_BY_RATE_LIMIT[st.rate_limit]
        if isinstance(payload, dict) and isinstance(payload.get("meta"), dict):
            meta = payload["meta"]
            if isinstance(meta.get("delay_minutes"), int):
                st.delay_minutes = meta["delay_minutes"]
                st.plan = PLAN_BY_DELAY.get(st.delay_minutes, st.plan)
            st.api_version = meta.get("api_version", st.api_version)

    async def _send(self, method: str, path: str, params: dict, body: Any) -> dict:
        attempt = 0
        while True:
            attempt += 1
            await self._respect_rate_window()
            t0 = time.monotonic()
            status = None
            err_code = None
            payload: Any = None
            try:
                resp = await self._http.request(method, path, params=params, json=body)
                status = resp.status_code
                try:
                    payload = resp.json()
                except ValueError:
                    payload = None
                self._update_state(resp, payload)
                if status >= 400:
                    err = (payload or {}).get("error", {}) if isinstance(payload, dict) else {}
                    err_code = err.get("code") or f"http_{status}"
                    message = err.get("message") or resp.text[:200]
                else:
                    message = ""
            except httpx.HTTPError as e:
                resp = None
                err_code = "network_error"
                message = type(e).__name__
            finally:
                self.state.requests_made += 1
                if self.on_request:
                    try:
                        self.on_request(
                            RequestRecord(
                                method=method,
                                path=path,
                                params=params,
                                status_code=status,
                                error_code=err_code,
                                duration_ms=int((time.monotonic() - t0) * 1000),
                                rate_limit=self.state.rate_limit,
                                rate_remaining=self.state.rate_remaining,
                                delay_minutes=self.state.delay_minutes,
                                attempt=attempt,
                            )
                        )
                    except Exception:  # logging must never break collection
                        log.exception("request log hook failed")

            if status is not None and status < 400:
                self.state.last_error = None
                return payload if isinstance(payload, dict) else {"data": payload}

            retryable = status is None or status >= 500 or (status == 429 and err_code != "quota_exceeded")
            self.state.last_error = f"{status} {err_code}"
            if not retryable or attempt > self.max_retries:
                raise CoresightError(status, err_code, message)
            if status == 429 and resp is not None and resp.headers.get("retry-after"):
                try:
                    wait = min(float(resp.headers["retry-after"]), 120.0)
                except ValueError:
                    wait = 5.0
            else:
                wait = min(2 ** (attempt - 1), 30)
            log.warning("CORESIGHT %s %s failed (%s %s); retry in %.1fs", method, path, status, err_code, wait)
            await self._sleep(wait)

    async def paginate(
        self, path: str, params: dict | None = None, *, max_pages: int = 1000
    ) -> AsyncIterator[tuple[list[dict], dict]]:
        """Yield (rows, meta) per page following meta.cursor until has_more is false."""
        params = dict(params or {})
        for _ in range(max_pages):
            page = await self.request("GET", path, params=params, use_cache=False)
            rows = page.get("data") or []
            meta = page.get("meta") or {}
            yield rows, meta
            cursor = meta.get("cursor")
            if not meta.get("has_more") or not cursor:
                return
            params["cursor"] = cursor

    # ------------------------------------------------------------------ endpoints
    async def stats(self, window: str = "7d") -> dict:
        return await self.request("GET", "/v1/stats", params={"window": window})

    async def get_call(self, mint: str) -> dict:
        return await self.request("GET", f"/v1/calls/{mint}")

    async def verify(self, mint: str) -> dict:
        return await self.request("GET", "/v1/verify", params={"mint": mint})

    async def batch(self, mints: list[str]) -> dict:
        if len(mints) > 50:
            raise ValueError("batch lookup accepts at most 50 mints")
        return await self.request("POST", "/v1/calls/batch", body={"mints": mints}, use_cache=False)

    def iter_calls(self, *, limit: int, since: str | None = None, order: str = "asc", max_pages: int = 1000):
        return self.paginate("/v1/calls", {"limit": limit, "since": since, "order": order}, max_pages=max_pages)

    def iter_changes(self, *, since: str, limit: int, max_pages: int = 1000):
        return self.paginate("/v1/changes", {"since": since, "limit": limit}, max_pages=max_pages)

    def iter_rejects(self, *, limit: int, since: str | None = None, order: str = "asc", max_pages: int = 1000):
        return self.paginate("/v1/rejects", {"limit": limit, "since": since, "order": order}, max_pages=max_pages)

    def iter_smart_wallets(self, *, limit: int = 50, max_pages: int = 100):
        return self.paginate("/v1/smart-wallets", {"limit": limit}, max_pages=max_pages)
