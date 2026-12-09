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
    # Webhook signing secret from the CORESIGHT API dashboard (starts with whsec_). Empty = webhook disabled.
    coresight_webhook_secret: str = ""

    # Wallet data providers (optional). Free plans: Helius 1M credits/month (10 per history request);
    # Solana Tracker 2,500 requests/month. Budgets below keep usage under those limits.
    helius_api_key: str = ""
    helius_base_url: str = "https://mainnet.helius-rpc.com"
    helius_monthly_request_budget: int = 80000
    solanatracker_api_key: str = ""
    solanatracker_base_url: str = "https://data.solanatracker.io"
    solanatracker_monthly_request_budget: int = 2300

    # Alert presentation
    alert_timezone: str = "Africa/Lagos"
    public_base_url: str = ""  # e.g. https://51-68-178-66.sslip.io, used for dashboard links in alerts

    telegram_bot_token: str = ""
    telegram_chat_id: str = ""
    # Optional second chat (e.g. a Telegram group) for wallet alerts: buys, sells, clusters, new wallets.
    telegram_wallet_chat_id: str = ""

    database_url: str = "sqlite:///./data/narrative_radar.db"

    scheduler_enabled: bool = True
    # Defaults are conservative so the Sandbox quota (1,000 requests/month) is not exhausted.
    # Raise sync frequency on Starter/Pro from the Settings page.
    changes_interval_minutes: int = 60
    stats_interval_minutes: int = 720
    rejects_interval_minutes: int = 60
    smart_wallets_interval_minutes: int = 1440
    alerts_interval_minutes: int = 2
    wallet_poll_interval_minutes: int = 2
    wallet_discovery_interval_minutes: int = 60
    wallet_pnl_interval_minutes: int = 360

    cors_origins: str = "http://localhost:5173,http://127.0.0.1:5173"


@lru_cache
def get_settings() -> Settings:
    return Settings()
