"""Small async HTTP client shared by the wallet data providers (Helius, Solana Tracker).

* retries on 5xx / network errors (exponential backoff) and 429 (Retry-After)
* monthly request budget: refuses to send once the provider's budget is used, so the free
  plans are never exceeded (counted from api_request_logs, path prefixed with the provider name)
* every request is logged without secrets (API keys never appear in paths/params we store)
"""
from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Callable
from typing import Any

import httpx
from sqlalchemy import func, select

from .. import db
from ..models import ApiRequestLog, utcnow

log = logging.getLogger("narrative_radar.providers")


class ProviderError(Exception):
    def __init__(self, provider: str, status: int | None, message: str):
        super().__init__(f"{provider} {status}: {message}")
        self.provider = provider
        self.status = status
        self.message = message


class BudgetExceeded(ProviderError):
    pass


def month_usage(provider: str) -> int:
    start = utcnow().replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    with db.SessionLocal() as s:
        return s.scalar(
            select(func.count(ApiRequestLog.id)).where(
                ApiRequestLog.created_at >= start, ApiRequestLog.path.like(f"{provider}:%")
            )
        ) or 0


class ProviderClient:
    name = "provider"

    def __init__(self, base_url: str, *, headers: dict | None = None, params: dict | None = None,
                 monthly_budget: int = 0, timeout: float = 20.0, max_retries: int = 3,
                 transport: httpx.AsyncBaseTransport | None = None,
                 sleep: Callable[[float], Any] = asyncio.sleep, log_requests: bool = True):
        self._http = httpx.AsyncClient(base_url=base_url.rstrip("/"), headers=headers or {},
                                       params=params or {}, timeout=timeout, transport=transport)
        self.monthly_budget = monthly_budget
        self.max_retries = max_retries
        self._sleep = sleep
        self.log_requests = log_requests
        self.requests_made = 0

    async def aclose(self) -> None:
        await self._http.aclose()

    def _log(self, method: str, path: str, params: dict | None, status: int | None, err: str | None, ms: int, attempt: int):
        if not self.log_requests:
            return
        try:
            with db.SessionLocal() as s:
                s.add(ApiRequestLog(method=method, path=f"{self.name}:{path}", params=params or {}, status_code=status,
                                    error_code=err, duration_ms=ms, attempt=attempt))
                s.commit()
        except Exception:
            log.exception("request log failed")

    def remaining_budget(self) -> int | None:
        if not self.monthly_budget:
            return None
        return max(0, self.monthly_budget - month_usage(self.name))

    async def request(self, method: str, path: str, *, params: dict | None = None, json: Any = None) -> Any:
        rem = self.remaining_budget()
        if rem is not None and rem <= 0:
            raise BudgetExceeded(self.name, None, f"monthly request budget ({self.monthly_budget}) used up")
        attempt = 0
        while True:
            attempt += 1
            t0 = time.monotonic()
            status, err, payload, resp = None, None, None, None
            try:
                resp = await self._http.request(method, path, params=params, json=json)
                status = resp.status_code
                try:
                    payload = resp.json()
                except ValueError:
                    payload = None
                if status >= 400:
                    err = (payload.get("error") if isinstance(payload, dict) else None) or f"http_{status}"
                    if isinstance(err, dict):
                        err = err.get("message") or err.get("code") or f"http_{status}"
            except httpx.HTTPError as e:
                err = f"network_error:{type(e).__name__}"
            self.requests_made += 1
            self._log(method, path, params, status, None if err is None else str(err)[:64],
                      int((time.monotonic() - t0) * 1000), attempt)
            if status is not None and status < 400:
                return payload
            retryable = status is None or status >= 500 or status == 429
            if not retryable or attempt > self.max_retries:
                raise ProviderError(self.name, status, str(err))
            wait = min(2 ** (attempt - 1), 30)
            if status == 429 and resp is not None and resp.headers.get("retry-after"):
                try:
                    wait = min(float(resp.headers["retry-after"]), 60.0)
                except ValueError:
                    pass
            await self._sleep(wait)
