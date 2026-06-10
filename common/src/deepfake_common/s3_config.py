from __future__ import annotations

import os
from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True, slots=True)
class S3Config:
    endpoint_url: str
    region_name: str
    bucket: str
    access_key_id: str
    secret_access_key: str
    addressing_style: str = "auto"
    io_concurrency: int = 8


def _parse_io_concurrency(raw: str) -> int:
    try:
        value = int(raw.strip())
    except ValueError as exc:
        raise ValueError("S3_IO_CONCURRENCY must be an integer") from exc
    return max(1, min(20, value))


def load_s3_config_from_env() -> S3Config:
    return S3Config(
        endpoint_url=os.getenv("SUPABASE_S3_ENDPOINT", "").strip(),
        region_name=os.getenv("SUPABASE_S3_REGION", "us-east-1").strip(),
        bucket=os.getenv("SUPABASE_S3_BUCKET", "").strip(),
        access_key_id=os.getenv("SUPABASE_S3_ACCESS_KEY_ID", "").strip(),
        secret_access_key=os.getenv("SUPABASE_S3_SECRET_ACCESS_KEY", "").strip(),
        addressing_style=os.getenv("SUPABASE_S3_ADDRESSING_STYLE", "auto").strip(),
        io_concurrency=_parse_io_concurrency(os.getenv("S3_IO_CONCURRENCY", "8")),
    )


def s3_config_from_settings(settings: Any) -> S3Config:
    """Build S3Config from backend/agent Settings objects."""
    return S3Config(
        endpoint_url=str(getattr(settings, "supabase_s3_endpoint", "") or "").strip(),
        region_name=str(getattr(settings, "supabase_s3_region", "us-east-1") or "us-east-1").strip(),
        bucket=str(getattr(settings, "supabase_s3_bucket", "") or "").strip(),
        access_key_id=str(getattr(settings, "supabase_s3_access_key_id", "") or "").strip(),
        secret_access_key=str(getattr(settings, "supabase_s3_secret_access_key", "") or "").strip(),
        addressing_style=str(getattr(settings, "supabase_s3_addressing_style", "auto") or "auto").strip(),
        io_concurrency=int(getattr(settings, "s3_io_concurrency", 8) or 8),
    )
