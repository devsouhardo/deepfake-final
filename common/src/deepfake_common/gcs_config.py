from __future__ import annotations

import os
from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True, slots=True)
class GCSConfig:
    bucket: str
    io_concurrency: int = 8


def _parse_io_concurrency(raw: str) -> int:
    try:
        value = int(raw.strip())
    except ValueError as exc:
        raise ValueError("GCS_IO_CONCURRENCY must be an integer") from exc
    return max(1, min(20, value))


def load_gcs_config_from_env() -> GCSConfig:
    concurrency_raw = os.getenv("GCS_IO_CONCURRENCY", os.getenv("S3_IO_CONCURRENCY", "8"))
    return GCSConfig(
        bucket=os.getenv("GCS_BUCKET", "").strip(),
        io_concurrency=_parse_io_concurrency(concurrency_raw),
    )


def gcs_config_from_settings(settings: Any) -> GCSConfig:
    """Build GCSConfig from backend/agent Settings objects."""
    return GCSConfig(
        bucket=str(getattr(settings, "gcs_bucket", "") or "").strip(),
        io_concurrency=int(getattr(settings, "gcs_io_concurrency", 8) or 8),
    )
