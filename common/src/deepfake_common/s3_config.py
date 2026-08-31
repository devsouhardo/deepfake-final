from __future__ import annotations

import os
from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True, slots=True)
class S3Config:
    bucket: str
    io_concurrency: int = 8


def _parse_io_concurrency(raw: str) -> int:
    try:
        value = int(raw.strip())
    except ValueError as exc:
        raise ValueError("GCS_IO_CONCURRENCY must be an integer") from exc
    return max(1, min(20, value))


def load_s3_config_from_env() -> S3Config:
    concurrency_raw = os.getenv("GCS_IO_CONCURRENCY", os.getenv("S3_IO_CONCURRENCY", "8"))
    return S3Config(
        bucket=os.getenv("GCS_BUCKET", "").strip(),
        io_concurrency=_parse_io_concurrency(concurrency_raw),
    )


def s3_config_from_settings(settings: Any) -> S3Config:
    """Build S3Config from backend/agent Settings objects."""
    return S3Config(
        bucket=str(getattr(settings, "gcs_bucket", "") or "").strip(),
        io_concurrency=int(getattr(settings, "gcs_io_concurrency", 8) or 8),
    )
