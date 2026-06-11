from __future__ import annotations

import base64
from concurrent.futures import ThreadPoolExecutor
from typing import Any

from deepfake_common import client_for_config, io_worker_count, s3_config_from_settings

from .config import Settings


class S3DownloadError(Exception):
    pass


def download_object_bytes(object_key: str, settings: Settings) -> bytes:
    config = s3_config_from_settings(settings)
    if not config.endpoint_url or not config.bucket:
        raise S3DownloadError("S3 is not configured (SUPABASE_S3_ENDPOINT / SUPABASE_S3_BUCKET)")
    if not object_key or not object_key.strip():
        raise S3DownloadError("object_key is empty")
    client = client_for_config(config)
    try:
        response = client.get_object(Bucket=config.bucket, Key=object_key.strip())
    except Exception as exc:  # pragma: no cover - boto errors vary
        raise S3DownloadError(f"Failed to download s3://{config.bucket}/{object_key}: {exc}") from exc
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

    max_workers = io_worker_count(len(frames_raw), settings.s3_io_concurrency)
    if max_workers <= 1:
        return [frame_to_image_base64_part(frame, settings) for frame in frames_raw]

    with ThreadPoolExecutor(max_workers=max_workers) as executor:
        return list(executor.map(lambda frame: frame_to_image_base64_part(frame, settings), frames_raw))
