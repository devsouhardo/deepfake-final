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
    gemini_fallback_model: str = "gemini-3.1-flash-lite"
    gemini_use_vertex: bool = False
    gcp_project: str = ""
    gcp_location: str = "global"
    gcs_bucket: str = ""
    gcs_io_concurrency: int = 8
    max_concurrent_requests: int = 8
    max_request_bytes: int = 32 * 1024 * 1024
    request_socket_timeout_seconds: float = 30.0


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
        gemini_model=os.getenv("GEMINI_MODEL", "gemini-3.5-flash-lite").strip(),
        request_timeout_seconds=request_timeout_seconds,
        gemini_fallback_model=os.getenv("GEMINI_FALLBACK_MODEL", "gemini-3-flash-preview").strip(),
        gemini_use_vertex=os.getenv("GEMINI_USE_VERTEX", "").strip().lower() in {"1", "true", "yes"},
        gcp_project=os.getenv("GOOGLE_CLOUD_PROJECT", "").strip(),
        gcp_location=os.getenv("GOOGLE_CLOUD_LOCATION", "global").strip(),
        gcs_bucket=os.getenv("GCS_BUCKET", "").strip(),
        gcs_io_concurrency=_parse_s3_io_concurrency(),
        max_concurrent_requests=_parse_max_concurrent_requests(),
        max_request_bytes=_parse_max_request_bytes(),
        request_socket_timeout_seconds=_parse_request_socket_timeout_seconds(),
    )


def _parse_s3_io_concurrency() -> int:
    raw = os.getenv("GCS_IO_CONCURRENCY", os.getenv("S3_IO_CONCURRENCY", "8")).strip()
    try:
        value = int(raw)
    except ValueError as exc:
        raise ValueError("GCS_IO_CONCURRENCY must be an integer") from exc
    return max(1, min(20, value))


def _parse_max_concurrent_requests() -> int:
    raw = os.getenv("MAX_CONCURRENT_REQUESTS", "8").strip()
    try:
        value = int(raw)
    except ValueError as exc:
        raise ValueError("MAX_CONCURRENT_REQUESTS must be an integer") from exc
    return max(1, value)


def _parse_max_request_bytes() -> int:
    raw = os.getenv("MAX_REQUEST_BYTES", str(32 * 1024 * 1024)).strip()
    try:
        value = int(raw)
    except ValueError as exc:
        raise ValueError("MAX_REQUEST_BYTES must be an integer") from exc
    return max(1024, value)


def _parse_request_socket_timeout_seconds() -> float:
    raw = os.getenv("REQUEST_SOCKET_TIMEOUT_SECONDS", "30").strip()
    try:
        value = float(raw)
    except ValueError as exc:
        raise ValueError("REQUEST_SOCKET_TIMEOUT_SECONDS must be a number") from exc
    if value <= 0:
        raise ValueError("REQUEST_SOCKET_TIMEOUT_SECONDS must be positive")
    return value


def clear_settings_cache() -> None:
    """Clear cached env settings (for tests)."""
    _get_settings_impl.cache_clear()
