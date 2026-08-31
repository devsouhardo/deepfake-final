from __future__ import annotations

from functools import lru_cache

from dotenv import load_dotenv
from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

load_dotenv()


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore", populate_by_name=True)

    backend_host: str = Field(default="0.0.0.0", alias="BACKEND_HOST")
    backend_port: int = Field(default=8003, alias="BACKEND_PORT")
    cors_allow_origins: str = Field(
        default="http://localhost:5173,http://127.0.0.1:5173",
        alias="CORS_ALLOW_ORIGINS",
    )
    cors_allow_origin_regex: str = Field(
        default=r"^chrome-extension://[a-z]{32}$",
        alias="CORS_ALLOW_ORIGIN_REGEX",
    )

    redis_url: str = Field(default="redis://127.0.0.1:6379/0", alias="REDIS_URL")
    redis_socket_connect_timeout: float = Field(default=2.0, alias="REDIS_SOCKET_CONNECT_TIMEOUT")
    redis_socket_timeout: float = Field(default=5.0, alias="REDIS_SOCKET_TIMEOUT")
    job_result_ttl_seconds: int = Field(default=86400, alias="JOB_RESULT_TTL_SECONDS")
    history_cache_ttl_seconds: int = Field(default=300, alias="HISTORY_CACHE_TTL_SECONDS")
    history_cache_max_rows: int = Field(default=500, alias="HISTORY_CACHE_MAX_ROWS")

    supabase_s3_endpoint: str = Field(default="", alias="SUPABASE_S3_ENDPOINT")
    supabase_s3_region: str = Field(default="us-east-1", alias="SUPABASE_S3_REGION")
    supabase_s3_bucket: str = Field(default="frames", alias="SUPABASE_S3_BUCKET")
    supabase_s3_thumbnails_bucket: str = Field(default="thumbnails", alias="SUPABASE_S3_THUMBNAILS_BUCKET")
    thumbnail_cdn_base: str = Field(default="", alias="THUMBNAIL_CDN_BASE")
    supabase_s3_access_key_id: str = Field(default="", alias="SUPABASE_S3_ACCESS_KEY_ID")
    supabase_s3_secret_access_key: str = Field(default="", alias="SUPABASE_S3_SECRET_ACCESS_KEY")
    supabase_s3_addressing_style: str = Field(default="auto", alias="SUPABASE_S3_ADDRESSING_STYLE")
    s3_io_concurrency: int = Field(default=8, ge=1, le=20, alias="S3_IO_CONCURRENCY")

    agent_base_url: str = Field(default="http://127.0.0.1:8002", alias="AGENT_BASE_URL")
    agent_auth_enabled: bool = Field(default=False, alias="AGENT_AUTH_ENABLED")
    max_audio_upload_bytes: int = Field(default=24 * 1024 * 1024, ge=1, alias="MAX_AUDIO_UPLOAD_BYTES")

    worker_concurrency: int = Field(default=8, ge=1, alias="WORKER_CONCURRENCY")
    worker_poll_interval_ms: int = Field(default=50, ge=1, alias="WORKER_POLL_INTERVAL_MS")

    gemini_rpm_limit: int = Field(default=4000, ge=1, alias="GEMINI_RPM_LIMIT")
    gemini_tpm_limit: int = Field(default=4_000_000, ge=1, alias="GEMINI_TPM_LIMIT")
    gemini_rpd_limit: int = Field(default=150_000, ge=1, alias="GEMINI_RPD_LIMIT")
    gemini_estimated_tokens_per_job: int = Field(default=8000, ge=1, alias="GEMINI_ESTIMATED_TOKENS_PER_JOB")

    delete_frames_after_success: bool = Field(default=True, alias="DELETE_FRAMES_AFTER_SUCCESS")

    supabase_url: str = Field(default="", alias="SUPABASE_URL")
    supabase_jwt_secret: str = Field(default="", alias="SUPABASE_JWT_SECRET")

    database_url: str = Field(default="", alias="DATABASE_URL")
    check_first_enabled: bool = Field(default=False, alias="CHECK_FIRST_ENABLED")
    user_db_enabled: bool = Field(default=False, alias="USER_DB_ENABLED")
    database_pool_min_size: int = Field(default=2, ge=1, alias="DATABASE_POOL_MIN_SIZE")
    database_pool_max_size: int = Field(default=50, ge=1, alias="DATABASE_POOL_MAX_SIZE")
    database_use_transaction_pooler: bool = Field(
        default=False,
        alias="DATABASE_USE_TRANSACTION_POOLER",
    )

    stripe_secret_key: str = Field(default="", alias="STRIPE_SECRET_KEY")
    stripe_webhook_secret: str = Field(default="", alias="STRIPE_WEBHOOK_SECRET")
    stripe_price_id: str = Field(default="", alias="STRIPE_PRICE_ID")
    stripe_checkout_success_url: str = Field(
        default="http://127.0.0.1:8003/billing/return/success",
        alias="STRIPE_CHECKOUT_SUCCESS_URL",
    )
    stripe_checkout_cancel_url: str = Field(
        default="http://127.0.0.1:8003/billing/return/cancel",
        alias="STRIPE_CHECKOUT_CANCEL_URL",
    )
    stripe_portal_return_url: str = Field(
        default="http://127.0.0.1:8003/billing/return/portal",
        alias="STRIPE_PORTAL_RETURN_URL",
    )
    trial_period_days: int = Field(default=7, ge=0, alias="TRIAL_PERIOD_DAYS")
    daily_limit_trial: int = Field(default=5, ge=0, alias="DAILY_LIMIT_TRIAL")
    daily_limit_paid: int = Field(default=100, ge=0, alias="DAILY_LIMIT_PAID")
    daily_limit_free: int = Field(default=3, ge=0, alias="DAILY_LIMIT_FREE")
    phone_verification_required: bool = Field(
        default=False,
        alias="PHONE_VERIFICATION_REQUIRED",
    )

    @field_validator(
        "check_first_enabled",
        "user_db_enabled",
        "database_use_transaction_pooler",
        "phone_verification_required",
        "agent_auth_enabled",
        mode="before",
    )
    @classmethod
    def _coerce_bool_flags(cls, v: object) -> bool:
        if isinstance(v, bool):
            return v
        if isinstance(v, str):
            lo = v.strip().lower()
            if lo in {"0", "false", "no", "off", ""}:
                return False
            return lo in {"1", "true", "yes", "on"}
        return bool(v)

    @field_validator("delete_frames_after_success", mode="before")
    @classmethod
    def _coerce_delete_frames(cls, v: object) -> bool:
        if isinstance(v, bool):
            return v
        if isinstance(v, str):
            lo = v.strip().lower()
            if lo in {"0", "false", "no", "off", ""}:
                return False
            return lo in {"1", "true", "yes", "on"}
        return bool(v)

    @property
    def parsed_cors_allow_origins(self) -> list[str]:
        return [origin.strip() for origin in self.cors_allow_origins.split(",") if origin.strip()]

    def daily_limit_for_access(self, access_status: str) -> int:
        if access_status == "trial":
            return self.daily_limit_trial
        if access_status == "paid":
            return self.daily_limit_paid
        return self.daily_limit_free

    @property
    def auth_enabled(self) -> bool:
        return bool(self.supabase_jwt_secret.strip()) or bool(self.supabase_url.strip())


@lru_cache
def get_settings() -> Settings:
    return Settings()
