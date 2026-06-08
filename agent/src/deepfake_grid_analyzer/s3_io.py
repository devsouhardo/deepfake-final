from __future__ import annotations

import base64
from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache
from typing import Any

import boto3
from botocore.client import BaseClient
from botocore.config import Config as BotoConfig

from .config import Settings


class S3DownloadError(Exception):
    pass


@lru_cache
def _s3_client(settings: Settings) -> BaseClient:
    addressing = settings.supabase_s3_addressing_style.lower()
    s3_config = BotoConfig(
        region_name=settings.supabase_s3_region,
        s3={"addressing_style": addressing if addressing in {"auto", "path", "virtual"} else "auto"},
    )
    return boto3.client(
        "s3",
        endpoint_url=settings.supabase_s3_endpoint or None,
        aws_access_key_id=settings.supabase_s3_access_key_id or None,
        aws_secret_access_key=settings.supabase_s3_secret_access_key or None,
        config=s3_config,
    )


def download_object_bytes(object_key: str, settings: Settings) -> bytes:
    if not settings.supabase_s3_endpoint or not settings.supabase_s3_bucket:
        raise S3DownloadError("S3 is not configured (SUPABASE_S3_ENDPOINT / SUPABASE_S3_BUCKET)")
    if not object_key or not object_key.strip():
        raise S3DownloadError("object_key is empty")
    client = _s3_client(settings)
    try:
        response = client.get_object(Bucket=settings.supabase_s3_bucket, Key=object_key.strip())
    except Exception as exc:  # pragma: no cover - boto errors vary
        raise S3DownloadError(f"Failed to download s3://{settings.supabase_s3_bucket}/{object_key}: {exc}") from exc
    body = response["Body"].read()
    if not isinstance(body, (bytes, bytearray)):
        raise S3DownloadError("S3 response body was not bytes")
    return bytes(body)


def frame_to_image_base64_part(frame: dict[str, Any], settings: Settings) -> dict[str, Any]:
    key = str(frame["object_key"]).strip()
    content_type = str(frame.get("content_type") or "image/jpeg").strip()
    raw = download_object_bytes(key, settings)
    return {
        "frame_number": frame["frame_number"],
        "timestamp_ms": frame["timestamp_ms"],
        "content_type": content_type,
        "image_base64": base64.b64encode(raw).decode("ascii"),
    }


def download_frames_parallel(frames_raw: list[dict[str, Any]], settings: Settings) -> list[dict[str, Any]]:
    if not frames_raw:
        return []

    max_workers = min(len(frames_raw), settings.s3_io_concurrency)
    if max_workers <= 1:
        return [frame_to_image_base64_part(frame, settings) for frame in frames_raw]

    with ThreadPoolExecutor(max_workers=max_workers) as executor:
        return list(executor.map(lambda frame: frame_to_image_base64_part(frame, settings), frames_raw))
