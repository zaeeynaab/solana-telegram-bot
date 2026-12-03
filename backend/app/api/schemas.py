from pydantic import BaseModel, Field, field_validator

from ..util import is_solana_address


def _no_seed(v: str | None) -> str | None:
    words = (v or "").split()
    if len(words) in (12, 15, 18, 21, 24) and all(w.isalpha() and w.islower() for w in words):
        raise ValueError("this looks like a seed phrase; never store seed phrases or private keys")
    return v


def _addr(v: str) -> str:
    v = v.strip()
    if not is_solana_address(v):
        raise ValueError("not a valid Solana address (base58, 32-44 characters)")
    return v


class NarrativeCreate(BaseModel):
    name: str = Field(min_length=1, max_length=128)
    description: str | None = Field(default=None, max_length=1000)
    keywords: list[str] = Field(default_factory=list, max_length=50)


class NarrativeUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=128)
    description: str | None = Field(default=None, max_length=1000)
    keywords: list[str] | None = Field(default=None, max_length=50)


class MintIn(BaseModel):
    mint: str
    evidence: str | None = Field(default=None, max_length=500)

    check_address = field_validator("mint")(lambda cls, v: _addr(v))


class WalletCreate(BaseModel):
    address: str
    name: str | None = Field(default=None, max_length=128)
    labels: list[str] = Field(default_factory=list, max_length=20)
    note: str | None = Field(default=None, max_length=5000)

    check_address = field_validator("address")(lambda cls, v: _addr(v))

    check_seed = field_validator("note")(lambda cls, v: _no_seed(v))


class WalletUpdate(BaseModel):
    name: str | None = Field(default=None, max_length=128)
    following: bool | None = None
    labels: list[str] | None = Field(default=None, max_length=20)


class NoteIn(BaseModel):
    body: str = Field(min_length=1, max_length=5000)

    check_seed = field_validator("body")(lambda cls, v: _no_seed(v))


class WatchlistCreate(BaseModel):
    name: str = Field(min_length=1, max_length=128)
    kind: str = Field(pattern="^(token|wallet)$")


class WatchlistItemIn(BaseModel):
    ref: str

    check_address = field_validator("ref")(lambda cls, v: _addr(v))


class AlertRuleUpdate(BaseModel):
    enabled: bool | None = None
    params: dict | None = None


class SettingsUpdate(BaseModel):
    intervals: dict[str, int] | None = None
    event_thresholds: dict[str, float] | None = None
    wallet_discovery: dict[str, float] | None = None
