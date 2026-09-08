from __future__ import annotations

from functools import lru_cache

from dotenv import load_dotenv
from pydantic import AliasChoices, Field, field_validator, model_validator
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
    # Memorystore silently drops TCP connections that sit idle past its own idle
    # timeout, and this fleet runs Cloud Run with --min-instances=0 (scale-to-zero),
    # so an instance -- and every pooled connection it holds -- can go idle for
    # arbitrarily long between invocations. 30s keeps redis-py's health check well
    # under any idle window Memorystore actually enforces, so a dead connection is
    # caught by a cheap PING on checkout rather than surfacing as a hard error on
    # the next real command (see #91).
    redis_health_check_interval: int = Field(default=30, ge=0, alias="REDIS_HEALTH_CHECK_INTERVAL")
    # Bounded, fast retries so a stale/dropped connection is transparently
    # re-established (health check races the drop; retry is the backstop), while a
    # genuine outage still surfaces to /health quickly instead of hanging --
    # 3 attempts with the library's default ExponentialBackoff (8ms-512ms) tops out
    # well under a second of added worst-case latency.
    redis_retry_attempts: int = Field(default=3, ge=0, alias="REDIS_RETRY_ATTEMPTS")
    # Cloud Run's default concurrency is 80 in-flight requests per instance; most
    # hold a pooled connection only for the duration of one Redis call, but the SSE
    # endpoints (iter_check_history_events, stream_job) hold one for up to 720s.
    # 100 leaves headroom above the 80-request ceiling for those long-lived
    # pub/sub connections without letting a runaway instance open unbounded
    # sockets against Memorystore.
    redis_max_connections: int = Field(default=100, ge=1, alias="REDIS_MAX_CONNECTIONS")
    job_result_ttl_seconds: int = Field(default=86400, alias="JOB_RESULT_TTL_SECONDS")
    history_cache_ttl_seconds: int = Field(default=300, alias="HISTORY_CACHE_TTL_SECONDS")
    history_cache_max_rows: int = Field(default=500, alias="HISTORY_CACHE_MAX_ROWS")
    check_history_stream_seconds: int = Field(default=720, ge=1, alias="CHECK_HISTORY_STREAM_SECONDS")
    max_check_history_streams_per_user: int = Field(default=3, ge=1, alias="MAX_CHECK_HISTORY_STREAMS_PER_USER")
    max_job_streams_per_user: int = Field(default=3, ge=1, alias="MAX_JOB_STREAMS_PER_USER")

    gcs_bucket: str = Field(default="frames", alias="GCS_BUCKET")
    gcs_thumbnails_bucket: str = Field(default="thumbnails", alias="GCS_THUMBNAILS_BUCKET")
    thumbnail_cdn_base: str = Field(default="", alias="THUMBNAIL_CDN_BASE")
    gcs_io_concurrency: int = Field(
        default=8,
        ge=1,
        le=20,
        validation_alias=AliasChoices("GCS_IO_CONCURRENCY", "S3_IO_CONCURRENCY"),
    )

    agent_base_url: str = Field(default="http://127.0.0.1:8002", alias="AGENT_BASE_URL")
    agent_auth_enabled: bool = Field(default=False, alias="AGENT_AUTH_ENABLED")
    max_audio_upload_bytes: int = Field(default=24 * 1024 * 1024, ge=1, alias="MAX_AUDIO_UPLOAD_BYTES")
    # A batch is 20 frames of 270x480 JPEG (extension/src/content/content-state.ts
    # FRAME_BATCH_SIZE / FRAME_CAPTURE_WIDTH / FRAME_CAPTURE_HEIGHT), base64-encoded --
    # typically well under 1 MB total. The client also caps each frame's base64 data URL
    # at ~2M chars (MAX_FRAME_DATA_URL_CHARS) as its own safety ceiling, so a legitimate
    # worst case (20 frames all hitting that per-frame cap) is ~40 MB of base64 text.
    # 48 MB leaves headroom above that worst case without letting an unbounded/malicious
    # body get buffered.
    max_frames_upload_bytes: int = Field(default=48 * 1024 * 1024, ge=1, alias="MAX_FRAMES_UPLOAD_BYTES")

    # Pub/Sub job queue (replaces the old Redis poll loop — see docs/gcp-infra.md)
    pubsub_project_id: str = Field(default="", alias="PUBSUB_PROJECT_ID")
    pubsub_topic: str = Field(default="df-jobs", alias="PUBSUB_TOPIC")
    # Audience + expected signer for the OIDC token Pub/Sub attaches to push requests.
    # Both required for /v1/jobs/push to accept anything (see pubsub_client.verify_pubsub_push_request).
    pubsub_push_audience: str = Field(default="", alias="PUBSUB_PUSH_AUDIENCE")
    # Separate audience for /v1/jobs/push/dead-letter — Pub/Sub signs each push
    # subscription's OIDC token with that subscription's own push-auth-token-audience,
    # which is the dead-letter route's own URL, not the main route's (see docs/gcp-infra.md).
    pubsub_push_dead_letter_audience: str = Field(default="", alias="PUBSUB_PUSH_DEAD_LETTER_AUDIENCE")
    pubsub_push_service_account: str = Field(default="", alias="PUBSUB_PUSH_SERVICE_ACCOUNT")
    # Local dev has no public URL for Pub/Sub to push to. When true, the backend instead
    # streams a pull subscription in-process and runs messages through the same
    # process_job() the push route uses. Needs PUBSUB_EMULATOR_HOST for a real local loop.
    pubsub_local_pull: bool = Field(default=False, alias="PUBSUB_LOCAL_PULL")
    pubsub_local_subscription: str = Field(default="df-jobs-local-pull", alias="PUBSUB_LOCAL_SUBSCRIPTION")

    gemini_rpd_limit: int = Field(default=150_000, ge=1, alias="GEMINI_RPD_LIMIT")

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
    stripe_price_id_yearly: str = Field(default="", alias="STRIPE_PRICE_ID_YEARLY")
    stripe_price_id_testing: str = Field(default="", alias="STRIPE_PRICE_ID_TESTING")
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
        "pubsub_local_pull",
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

    @model_validator(mode="after")
    def _require_thumbnail_cdn_base_with_bucket(self) -> Settings:
        # Only enforced when GCS_THUMBNAILS_BUCKET is explicitly configured (env or
        # kwarg) -- the field's own non-empty default must not crash-loop every
        # environment that leaves both settings unconfigured (see #85).
        if (
            "gcs_thumbnails_bucket" in self.model_fields_set
            and self.gcs_thumbnails_bucket.strip()
            and not self.thumbnail_cdn_base.strip()
        ):
            raise ValueError(
                "THUMBNAIL_CDN_BASE must be set when GCS_THUMBNAILS_BUCKET is set"
            )
        return self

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
