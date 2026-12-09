import gzip
import os
import sqlite3

import httpx
import respx

from app import db
from app.backup import make_backup, send_backup
from app.collectors.ingest import upsert_call
from app.config import get_settings
from app.util import get_setting

from .conftest import M1, call_rec


def test_make_backup_is_valid_sqlite(session, tmp_path):
    upsert_call(session, call_rec(M1, "BAK"), endpoint="/v1/calls", backfill=True)
    session.commit()
    out = make_backup(str(tmp_path))
    raw = tmp_path / "restored.db"
    raw.write_bytes(gzip.open(out).read())
    con = sqlite3.connect(raw)
    assert con.execute("select symbol from tokens where mint=?", (M1,)).fetchone()[0] == "BAK"
    names = {r[0] for r in con.execute("select name from sqlite_master where type='table'")}
    assert {"calls", "call_snapshots", "tracked_wallets", "wallet_profiles"} <= names
    con.close()


@respx.mock
async def test_send_backup_to_main_chat(session, monkeypatch):
    monkeypatch.setenv("TELEGRAM_BOT_TOKEN", "123:abc")
    monkeypatch.setenv("TELEGRAM_CHAT_ID", "42")
    monkeypatch.setenv("TELEGRAM_WALLET_CHAT_ID", "-100777")
    get_settings.cache_clear()
    route = respx.post("https://api.telegram.org/bot123:abc/sendDocument").mock(return_value=httpx.Response(200, json={"ok": True}))
    r = await send_backup()
    assert r["ok"] and route.call_count == 1
    body = route.calls[0].request.content
    assert b'name="chat_id"\r\n\r\n42' in body and b"-100777" not in body   # private chat, not the wallet group
    assert b'filename="narrative_radar_' in body and b"no keys or passwords" in body
    with db.SessionLocal() as s:
        assert get_setting(s, "last_backup")["ok"] is True


async def test_send_backup_without_telegram(session):
    r = await send_backup()
    assert r["ok"] is False and "not configured" in r["message"]
