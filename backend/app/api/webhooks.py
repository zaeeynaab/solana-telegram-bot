"""CORESIGHT webhook receiver: POST /hooks/coresight

Verification follows CORESIGHT's API docs (webhooks section, api_version 2026-11-01):
  header  X-Coresight-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256>
  signed  f"{t}." + raw request body, key = endpoint secret (whsec_...)
  reject  if |now - t| > 300 s (replay protection) or the signature does not match (constant-time compare)
Events: call.created (data = full call record), call.updated (data = {mint, changed_fields, call}),
quota.warning. Each event has a stable `id` (dedupe key); retries change only the delivery headers.
We answer 200 quickly and process in-line (a call upsert is milliseconds), then dispatch alerts
in the background so new calls reach Telegram immediately.

This path is not behind the dashboard password (Caddy exempts /hooks/*); the HMAC signature is the
authentication. Test events ("test": true) are verified and recorded but never stored as calls.
"""
from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import logging
import time

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from sqlalchemy import select

from .. import db, services
from ..collectors.ingest import upsert_call
from ..config import get_settings
from ..models import WebhookDelivery, utcnow
from ..util import iso, set_setting

log = logging.getLogger("narrative_radar.webhooks")
router = APIRouter()
MAX_SKEW_SECONDS = 300


def verify_signature(raw: bytes, header: str | None, secret: str, now: float | None = None) -> bool:
    if not header or not secret:
        return False
    try:
        parts = dict(p.split("=", 1) for p in header.split(","))
        ts = int(parts["t"])
    except (ValueError, KeyError):
        return False
    if abs((now or time.time()) - ts) > MAX_SKEW_SECONDS:
        return False
    expected = hmac.new(secret.encode(), f"{ts}.".encode() + raw, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, parts.get("v1", ""))


@router.post("/hooks/coresight", include_in_schema=False)
async def coresight_webhook(request: Request):
    secret = get_settings().coresight_webhook_secret
    if not secret:
        return JSONResponse({"error": "webhook not configured"}, status_code=404)
    raw = await request.body()
    if not verify_signature(raw, request.headers.get("x-coresight-signature"), secret):
        log.warning("rejected webhook with invalid signature")
        return JSONResponse({"error": "invalid signature"}, status_code=401)
    try:
        ev = json.loads(raw)
    except ValueError:
        return JSONResponse({"error": "invalid json"}, status_code=400)
    event_id = str(ev.get("id") or request.headers.get("x-coresight-delivery") or "")
    etype = ev.get("type") or request.headers.get("x-coresight-event") or "unknown"
    is_test = bool(ev.get("test"))
    data = ev.get("data") or {}
    with db.SessionLocal() as s:
        if event_id and s.scalar(select(WebhookDelivery.id).where(WebhookDelivery.event_id == event_id)):
            return {"ok": True, "duplicate": True}
        status, mint = "ignored", None
        if not is_test and etype in ("call.created", "call.updated"):
            rec = data.get("call") if etype == "call.updated" and isinstance(data.get("call"), dict) else data
            if isinstance(rec, dict) and rec.get("mint"):
                r = upsert_call(s, rec, endpoint=f"webhook:{etype}", backfill=False)
                status = "processed" if not r.get("skipped") else "ignored"
                mint = rec.get("mint")
        elif etype == "quota.warning" and not is_test:
            set_setting(s, "coresight_quota_warning", {**data, "received_at": iso(utcnow())})
            status = "processed"
        s.add(WebhookDelivery(event_id=event_id or f"noid-{time.time_ns()}", event_type=etype,
                              delivery_id=request.headers.get("x-coresight-delivery"),
                              attempt=ev.get("delivery_attempt"), test=is_test, status=status, mint=mint))
        set_setting(s, "coresight_webhook_last", {"type": etype, "test": is_test, "status": status,
                                                  "at": iso(utcnow())})
        s.commit()
    if status == "processed":
        asyncio.get_running_loop().create_task(_dispatch_now())
    return {"ok": True, "status": status}


async def _dispatch_now():
    try:
        await services.run_alerts()
    except Exception:
        log.exception("alert dispatch after webhook failed")
