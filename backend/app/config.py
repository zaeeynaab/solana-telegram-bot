"""Runtime configuration. All secrets come from environment variables only."""
from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    # CORESIGHT. The key may be empty when the hosting environment's network proxy
    # injects the x-api-key header itself; the client then sends no header.
    coresight_api_key: str = ""
    coresight_base_url: str = "https://www.coresightbot.app/api"
    coresight_timeout_seconds: float = 20.0
    coresight_max_retries: int = 3
    coresight_cache_ttl_seconds: int = 60

    telegram_bot_token: str = ""
    telegram_chat_id: str = ""

    database_url: str = "sqlite:///./data/narrative_radar.db"

    scheduler_enabled: bool = True
    # Defaults are conservative so the Sandbox quota (1,000 requests/month) is not exhausted.
    # Raise sync frequency on Starter/Pro from the Settings page.
    changes_interval_minutes: int = 60
    stats_interval_minutes: int = 720
    rejects_interval_minutes: int = 60
    smart_wallets_interval_minutes: int = 1440
    alerts_interval_minutes: int = 2

    cors_origins: str = "http://localhost:5173,http://127.0.0.1:5173"


@lru_cache
def get_settings() -> Settings:
    return Settings()
