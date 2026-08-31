from __future__ import annotations

import os
from dataclasses import dataclass
from functools import lru_cache

from dotenv import load_dotenv


load_dotenv()


@dataclass(frozen=True, slots=True)
class Settings:
    gemini_api_key: str
    gemini_model: str
    request_timeout_seconds: int
    gemini_fallback_model: str = "gemini-3-flash-preview"
    gemini_use_vertex: bool = False
    gcp_project: str = ""
    gcp_location: str = "global"
    supabase_s3_endpoint: str = ""
    supabase_s3_region: str = "us-east-1"
    supabase_s3_bucket: str = ""
    supabase_s3_access_key_id: str = ""
    supabase_s3_secret_access_key: str = ""
    supabase_s3_addressing_style: str = "auto"
    s3_io_concurrency: int = 8
    max_concurrent_requests: int = 8


def get_settings() -> Settings:
    return _get_settings_impl()


@lru_cache
def _get_settings_impl() -> Settings:
    timeout_value = os.getenv("REQUEST_TIMEOUT_SECONDS", "90")
    try:
        request_timeout_seconds = int(timeout_value)
    except ValueError as exc:
        raise ValueError("REQUEST_TIMEOUT_SECONDS must be an integer") from exc

    return Settings(
        gemini_api_key=os.getenv("GEMINI_API_KEY", "").strip(),
        gemini_model=os.getenv("GEMINI_MODEL", "gemini-3.1-flash-lite-preview").strip(),
        request_timeout_seconds=request_timeout_seconds,
        gemini_fallback_model=os.getenv("GEMINI_FALLBACK_MODEL", "gemini-3-flash-preview").strip(),
        gemini_use_vertex=os.getenv("GEMINI_USE_VERTEX", "").strip().lower() in {"1", "true", "yes"},
        gcp_project=os.getenv("GOOGLE_CLOUD_PROJECT", "").strip(),
        gcp_location=os.getenv("GOOGLE_CLOUD_LOCATION", "global").strip(),
        supabase_s3_endpoint=os.getenv("SUPABASE_S3_ENDPOINT", "").strip(),
        supabase_s3_region=os.getenv("SUPABASE_S3_REGION", "us-east-1").strip(),
        supabase_s3_bucket=os.getenv("SUPABASE_S3_BUCKET", "").strip(),
        supabase_s3_access_key_id=os.getenv("SUPABASE_S3_ACCESS_KEY_ID", "").strip(),
        supabase_s3_secret_access_key=os.getenv("SUPABASE_S3_SECRET_ACCESS_KEY", "").strip(),
        supabase_s3_addressing_style=os.getenv("SUPABASE_S3_ADDRESSING_STYLE", "auto").strip(),
        s3_io_concurrency=_parse_s3_io_concurrency(),
        max_concurrent_requests=_parse_max_concurrent_requests(),
    )


def _parse_s3_io_concurrency() -> int:
    raw = os.getenv("S3_IO_CONCURRENCY", "8").strip()
    try:
        value = int(raw)
    except ValueError as exc:
        raise ValueError("S3_IO_CONCURRENCY must be an integer") from exc
    return max(1, min(20, value))


def _parse_max_concurrent_requests() -> int:
    raw = os.getenv("MAX_CONCURRENT_REQUESTS", "8").strip()
    try:
        value = int(raw)
    except ValueError as exc:
        raise ValueError("MAX_CONCURRENT_REQUESTS must be an integer") from exc
    return max(1, value)


def clear_settings_cache() -> None:
    """Clear cached env settings (for tests)."""
    _get_settings_impl.cache_clear()
