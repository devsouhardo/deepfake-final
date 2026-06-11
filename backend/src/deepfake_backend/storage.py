from __future__ import annotations

import asyncio
import base64
import functools
import logging
import re
import threading
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from functools import lru_cache
from typing import Any

import boto3
from botocore.client import BaseClient
from botocore.config import Config as BotoConfig

from .config import Settings, get_settings

_s3_executor: ThreadPoolExecutor | None = None
_s3_executor_lock = threading.Lock()


def _get_s3_executor(max_workers: int) -> ThreadPoolExecutor:
    global _s3_executor
    if _s3_executor is None:
        with _s3_executor_lock:
            if _s3_executor is None:
                _s3_executor = ThreadPoolExecutor(
                    max_workers=max_workers,
                    thread_name_prefix="s3-io",
                )
    return _s3_executor

logger = logging.getLogger(__name__)

_SAFE_SEGMENT = re.compile(r"[^a-zA-Z0-9._-]+")


def sanitize_segment(value: str, *, max_len: int = 128) -> str:
    cleaned = _SAFE_SEGMENT.sub("_", value.strip())[:max_len]
    return cleaned or "unknown"


def thumbnail_object_key(video_uuid: str, *, ext: str = "jpg") -> str:
    safe = sanitize_segment(video_uuid.replace(":", "_"))
    return f"videos/{safe}.{ext}"


def frame_object_key(*, user_id: str, video_id: str, scan_id: str, sequence_id: int, ext: str) -> str:
    u = sanitize_segment(user_id)
    v = sanitize_segment(video_id)
    s = sanitize_segment(scan_id)
    return f"users/{u}/videos/{v}/scans/{s}/frames/{sequence_id:06d}.{ext}"


def extension_for_mime(mime_type: str) -> str:
    mt = (mime_type or "image/jpeg").lower()
    if mt == "image/png":
        return "png"
    if mt == "image/webp":
        return "webp"
    return "jpg"


def _s3_client(settings: Settings) -> BaseClient:
    return _s3_client_for_config(
        endpoint_url=settings.supabase_s3_endpoint,
        region_name=settings.supabase_s3_region,
        access_key_id=settings.supabase_s3_access_key_id,
        secret_access_key=settings.supabase_s3_secret_access_key,
        addressing_style=settings.supabase_s3_addressing_style,
    )


@lru_cache
def _s3_client_for_config(
    *,
    endpoint_url: str,
    region_name: str,
    access_key_id: str,
    secret_access_key: str,
    addressing_style: str,
) -> BaseClient:
    addressing = addressing_style.lower()
    s3_config = BotoConfig(
        region_name=region_name,
        s3={"addressing_style": addressing if addressing in {"auto", "path", "virtual"} else "auto"},
    )
    return boto3.client(
        "s3",
        endpoint_url=endpoint_url or None,
        aws_access_key_id=access_key_id or None,
        aws_secret_access_key=secret_access_key or None,
        config=s3_config,
    )


def upload_frame_bytes(
    *,
    user_id: str,
    video_id: str,
    scan_id: str,
    sequence_id: int,
    body: bytes,
    content_type: str,
    settings: Settings | None = None,
) -> str:
    settings = settings or get_settings()
    ext = extension_for_mime(content_type)
    key = frame_object_key(
        user_id=user_id,
        video_id=video_id,
        scan_id=scan_id,
        sequence_id=sequence_id,
        ext=ext,
    )
    client = _s3_client(settings)
    client.put_object(
        Bucket=settings.supabase_s3_bucket,
        Key=key,
        Body=body,
        ContentType=content_type,
    )
    return key


@dataclass(frozen=True, slots=True)
class DecodedFrameUpload:
    sequence_id: int
    timestamp_seconds: float
    mime_type: str
    body: bytes


async def upload_frames_parallel(
    frames: list[DecodedFrameUpload],
    *,
    user_id: str,
    video_id: str,
    scan_id: str,
    settings: Settings,
) -> list[dict[str, Any]]:
    if not frames:
        return []

    executor = _get_s3_executor(settings.s3_io_concurrency)
    loop = asyncio.get_running_loop()

    async def upload_one(frame: DecodedFrameUpload) -> dict[str, Any]:
        key = await loop.run_in_executor(
            executor,
            functools.partial(
                upload_frame_bytes,
                user_id=user_id,
                video_id=video_id,
                scan_id=scan_id,
                sequence_id=frame.sequence_id,
                body=frame.body,
                content_type=frame.mime_type,
                settings=settings,
            ),
        )
        return {
            "sequence_id": frame.sequence_id,
            "timestamp_seconds": frame.timestamp_seconds,
            "mime_type": frame.mime_type,
            "object_key": key,
        }

    results = await asyncio.gather(*(upload_one(frame) for frame in frames))
    return sorted(results, key=lambda row: int(row["sequence_id"]))


def upload_thumbnail_bytes(
    *,
    video_uuid: str,
    body: bytes,
    content_type: str,
    settings: Settings | None = None,
) -> str:
    settings = settings or get_settings()
    ext = extension_for_mime(content_type)
    key = thumbnail_object_key(video_uuid, ext=ext)
    client = _s3_client(settings)
    client.put_object(
        Bucket=settings.supabase_s3_thumbnails_bucket,
        Key=key,
        Body=body,
        ContentType=content_type,
    )
    return key


async def upload_thumbnail_bytes_async(
    *,
    video_uuid: str,
    body: bytes,
    content_type: str,
    settings: Settings,
) -> str:
    loop = asyncio.get_running_loop()
    return await loop.run_in_executor(
        _get_s3_executor(settings.s3_io_concurrency),
        functools.partial(
            upload_thumbnail_bytes,
            video_uuid=video_uuid,
            body=body,
            content_type=content_type,
            settings=settings,
        ),
    )


def thumbnail_public_url(object_key: str, *, settings: Settings | None = None) -> str:
    settings = settings or get_settings()
    key = object_key.lstrip("/")
    if settings.thumbnail_cdn_base:
        return f"{settings.thumbnail_cdn_base.rstrip('/')}/{key}"
    base = settings.supabase_url.rstrip("/")
    bucket = settings.supabase_s3_thumbnails_bucket.strip()
    return f"{base}/storage/v1/object/public/{bucket}/{key}"


def delete_objects_by_keys(keys: list[str], *, settings: Settings | None = None) -> None:
    """Delete S3 objects by key. Logs per-key errors; does not raise (completed jobs stay valid in Redis)."""
    settings = settings or get_settings()
    if not settings.supabase_s3_endpoint or not settings.supabase_s3_bucket:
        logger.warning("S3 not configured; skipping frame delete (%s keys)", len(keys))
        return
    unique: list[str] = []
    seen: set[str] = set()
    for raw in keys:
        k = raw.strip() if isinstance(raw, str) else ""
        if not k or k in seen:
            continue
        seen.add(k)
        unique.append(k)
    if not unique:
        return
    client = _s3_client(settings)
    bucket = settings.supabase_s3_bucket
    max_workers = min(len(unique), settings.s3_io_concurrency)

    def delete_one(key: str) -> None:
        try:
            client.delete_object(Bucket=bucket, Key=key)
        except Exception as exc:  # pragma: no cover - boto errors vary
            logger.warning("Failed to delete s3://%s/%s: %s", bucket, key, exc)

    with ThreadPoolExecutor(max_workers=max_workers) as executor:
        list(executor.map(delete_one, unique))


def decode_image_base64(b64: str) -> bytes:
    raw = b64.strip()
    if "," in raw[:80] and raw.startswith("data:"):
        raw = raw.split(",", 1)[1]
    return base64.b64decode(raw.encode("ascii"), validate=True)
