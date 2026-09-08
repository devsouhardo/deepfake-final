from __future__ import annotations

import os
from dataclasses import dataclass
from functools import lru_cache

from dotenv import load_dotenv


load_dotenv()


# Backend's ceiling on one agent call (backend/src/deepfake_backend/job_runner.py:
# _AGENT_TIMEOUT_SECONDS). Mirrored here rather than imported: agent and backend are
# separate deployable services with no shared runtime dependency, so the two constants
# are kept in sync by hand -- job_runner.py carries the matching comment. Used only to
# derive the default REQUEST_DEADLINE_SECONDS below and to validate an explicit override.
_AGENT_TIMEOUT_SECONDS_UPSTREAM = 130.0

# Headroom reserved after the deadline for whatever Gemini attempt is already in flight
# to finish (up to REQUEST_TIMEOUT_SECONDS) and for serializing + writing the JSON
# response and its return network hop to the backend. Measured backend<->agent round
# trip is p50 1858ms / p95 2282ms (PRODUCTION_READINESS_PLAN.md Phase 3); 5s is >2x
# that observed p95.
RESPONSE_WRITE_MARGIN_SECONDS = 5.0


@dataclass(frozen=True, slots=True)
class Settings:
    gemini_api_key: str
    gemini_model: str
    request_timeout_seconds: int
    gemini_fallback_model: str = "gemini-3-flash-preview"
    gemini_use_vertex: bool = False
    gcp_project: str = ""
    gcp_location: str = "global"
    gcs_bucket: str = ""
    gcs_io_concurrency: int = 8
    max_concurrent_requests: int = 8
    max_request_bytes: int = 32 * 1024 * 1024
    request_socket_timeout_seconds: float = 30.0
    # Deadline for *starting* a new Gemini attempt (call, fallback, retry, or repair) --
    # see _parse_request_deadline_seconds for the arithmetic. Defaults to the formula's
    # value at the default request_timeout_seconds (90s): 130 - 90 - 5 = 35s.
    request_deadline_seconds: float = 35.0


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
        gcs_io_concurrency=_parse_gcs_io_concurrency(),
        max_concurrent_requests=_parse_max_concurrent_requests(),
        max_request_bytes=_parse_max_request_bytes(),
        request_socket_timeout_seconds=_parse_request_socket_timeout_seconds(),
        request_deadline_seconds=_parse_request_deadline_seconds(request_timeout_seconds),
    )


def _parse_request_deadline_seconds(request_timeout_seconds: int) -> float:
    """Deadline for *starting* a new Gemini attempt (call, fallback, retry, or repair).

    Derived, not hardcoded. Whatever attempt is in flight when the deadline is checked
    may still run for up to REQUEST_TIMEOUT_SECONDS before it resolves, and the response
    then needs RESPONSE_WRITE_MARGIN_SECONDS to reach the backend before the backend's
    own _AGENT_TIMEOUT_SECONDS gives up on the call, so:

        REQUEST_DEADLINE_SECONDS + REQUEST_TIMEOUT_SECONDS + RESPONSE_WRITE_MARGIN_SECONDS
            <= _AGENT_TIMEOUT_SECONDS_UPSTREAM

    The default plugs that equation with the current values: 130 - 90 - 5 = 35s. An
    explicit REQUEST_DEADLINE_SECONDS override is validated against the same inequality
    so a future change to REQUEST_TIMEOUT_SECONDS can't silently blow the backend's
    budget.
    """
    default = _AGENT_TIMEOUT_SECONDS_UPSTREAM - request_timeout_seconds - RESPONSE_WRITE_MARGIN_SECONDS
    raw = os.getenv("REQUEST_DEADLINE_SECONDS", "").strip()
    if not raw:
        value = default
    else:
        try:
            value = float(raw)
        except ValueError as exc:
            raise ValueError("REQUEST_DEADLINE_SECONDS must be a number") from exc

    if value <= 0:
        raise ValueError(
            "REQUEST_DEADLINE_SECONDS must be positive; with REQUEST_TIMEOUT_SECONDS="
            f"{request_timeout_seconds} the derived budget ({default}) is non-positive -- "
            "lower REQUEST_TIMEOUT_SECONDS or set REQUEST_DEADLINE_SECONDS explicitly"
        )

    budget = value + request_timeout_seconds + RESPONSE_WRITE_MARGIN_SECONDS
    if budget > _AGENT_TIMEOUT_SECONDS_UPSTREAM:
        raise ValueError(
            f"REQUEST_DEADLINE_SECONDS ({value}) + REQUEST_TIMEOUT_SECONDS "
            f"({request_timeout_seconds}) + RESPONSE_WRITE_MARGIN_SECONDS "
            f"({RESPONSE_WRITE_MARGIN_SECONDS}) = {budget}s exceeds the backend's "
            f"_AGENT_TIMEOUT_SECONDS ({_AGENT_TIMEOUT_SECONDS_UPSTREAM}s) -- an in-flight "
            "attempt could still be running when the backend gives up and redelivers"
        )
    return value


def _parse_gcs_io_concurrency() -> int:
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
