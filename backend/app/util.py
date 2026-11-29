import re
from datetime import datetime, timezone
from typing import Any

from sqlalchemy.orm import Session

from .models import SystemSetting

# Solana public keys / mints: base58, 32–44 characters (no 0, O, I, l).
_SOLANA_ADDR = re.compile(r"^[1-9A-HJ-NP-Za-km-z]{32,44}$")


def is_solana_address(value: str) -> bool:
    return bool(value) and bool(_SOLANA_ADDR.match(value))


def parse_ts(value: Any) -> datetime | None:
    """Parse ISO-8601 (with Z or offset) to naive UTC. None stays None."""
    if value in (None, ""):
        return None
    if isinstance(value, datetime):
        dt = value
    else:
        s = str(value).strip().replace("Z", "+00:00")
        dt = datetime.fromisoformat(s)
    if dt.tzinfo is not None:
        dt = dt.astimezone(timezone.utc).replace(tzinfo=None)
    return dt


def iso(dt: datetime | None) -> str | None:
    return None if dt is None else dt.replace(tzinfo=timezone.utc).isoformat().replace("+00:00", "Z")


def get_setting(s: Session, key: str, default: Any = None) -> Any:
    row = s.get(SystemSetting, key)
    return default if row is None else row.value


def set_setting(s: Session, key: str, value: Any) -> None:
    row = s.get(SystemSetting, key)
    if row is None:
        s.add(SystemSetting(key=key, value=value))
    else:
        row.value = value
