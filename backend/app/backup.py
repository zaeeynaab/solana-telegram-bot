"""Weekly database backup to Telegram.

A consistent copy of the SQLite database is taken with SQLite's online backup API (safe while the app
is running), gzip-compressed, and sent with sendDocument to the main Telegram chat (the private chat,
not the wallet group). The database holds collected data and settings only: API keys and passwords
live in the server's .env file and are never part of the backup.

Telegram bots can send files up to 50 MB; larger backups are reported instead of sent.
"""
from __future__ import annotations

import gzip
import logging
import os
import shutil
import sqlite3
import tempfile
from datetime import datetime, timezone

import httpx

from . import db
from .config import get_settings
from .models import utcnow
from .util import iso, set_setting

log = logging.getLogger("narrative_radar.backup")
MAX_BYTES = 48 * 1024 * 1024

RESTORE_HELP = (
    "How to restore: copy this file to the server, then run\n"
    "sudo systemctl stop narrative-radar\n"
    "gunzip -c FILE.db.gz > /opt/narrative-radar/backend/data/narrative_radar.db\n"
    "sudo chown narrative:narrative /opt/narrative-radar/backend/data/narrative_radar.db\n"
    "sudo systemctl start narrative-radar"
)


def sqlite_path() -> str:
    """Path of the database file the app is actually using (not just what the config says)."""
    url = db.engine.url
    if url.get_backend_name() != "sqlite" or not url.database or url.database == ":memory:":
        raise RuntimeError("Backups support a file-based SQLite database only")
    return url.database


def make_backup(dest_dir: str) -> str:
    """Write a gzip-compressed, consistent copy of the database into dest_dir and return its path."""
    src_path = sqlite_path()
    stamp = utcnow().strftime("%Y%m%d_%H%M")
    raw = os.path.join(dest_dir, f"narrative_radar_{stamp}.db")
    src = sqlite3.connect(src_path)
    dst = sqlite3.connect(raw)
    try:
        src.backup(dst)
    finally:
        dst.close()
        src.close()
    out = raw + ".gz"
    with open(raw, "rb") as f_in, gzip.open(out, "wb", compresslevel=9) as f_out:
        shutil.copyfileobj(f_in, f_out)
    os.remove(raw)
    return out


def _local_now() -> str:
    try:
        from zoneinfo import ZoneInfo

        tz = ZoneInfo(get_settings().alert_timezone)
    except Exception:
        tz = timezone.utc
    return datetime.now(tz).strftime("%d %b %Y, %-I:%M %p %Z")


async def send_backup(*, transport: httpx.AsyncBaseTransport | None = None) -> dict:
    st = get_settings()
    if not st.telegram_bot_token or not st.telegram_chat_id:
        return {"ok": False, "message": "Telegram is not configured"}
    with tempfile.TemporaryDirectory() as tmp:
        path = make_backup(tmp)
        size = os.path.getsize(path)
        name = os.path.basename(path)
        if size > MAX_BYTES:
            msg = f"Backup is {size / 1e6:.0f} MB, above Telegram's limit; download it from Settings instead."
            async with httpx.AsyncClient(timeout=30, transport=transport) as c:
                await c.post(f"https://api.telegram.org/bot{st.telegram_bot_token}/sendMessage",
                             json={"chat_id": st.telegram_chat_id, "text": "🗄 Narrative Radar backup: " + msg})
            result = {"ok": False, "message": msg, "size_bytes": size}
        else:
            caption = (f"🗄 Narrative Radar backup · {_local_now()} · {size / 1e6:.1f} MB\n"
                       "Keep this file: it holds your collected calls, wallets and history (no keys or passwords).")
            async with httpx.AsyncClient(timeout=120, transport=transport) as c:
                with open(path, "rb") as fh:
                    r = await c.post(f"https://api.telegram.org/bot{st.telegram_bot_token}/sendDocument",
                                     data={"chat_id": st.telegram_chat_id, "caption": caption},
                                     files={"document": (name, fh, "application/gzip")})
            if r.status_code != 200:
                try:
                    desc = r.json().get("description", "")
                except ValueError:
                    desc = ""
                result = {"ok": False, "message": f"Telegram HTTP {r.status_code}: {desc}"[:300], "size_bytes": size}
            else:
                result = {"ok": True, "message": f"sent {name}", "size_bytes": size}
    with db.SessionLocal() as s:
        set_setting(s, "last_backup", {**result, "at": iso(utcnow())})
        s.commit()
    if not result["ok"]:
        log.warning("backup not sent: %s", result["message"])
    return result


def download_backup_file() -> str:
    """Make a backup for download from the dashboard (caller deletes the directory)."""
    tmp = tempfile.mkdtemp(prefix="nr_backup_")
    return make_backup(tmp)
