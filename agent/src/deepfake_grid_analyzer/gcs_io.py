from __future__ import annotations

import base64
import threading
from concurrent.futures import ThreadPoolExecutor
from typing import Any

from deepfake_common import create_gcs_client, gcs_config_from_settings, io_worker_count

from .config import Settings

_download_executor: ThreadPoolExecutor | None = None
_download_executor_lock = threading.Lock()


def _get_download_executor(max_workers: int) -> ThreadPoolExecutor:
    """Return the process-wide frame-download pool, creating it on first use.

    Mirrors the backend's storage._get_gcs_executor pattern (#90): one cached
    pool for the life of the process instead of a fresh ThreadPoolExecutor per
    analysis request. `max_workers` only takes effect the first time this is
    called -- later calls with a different batch size reuse the existing pool,
    same as the backend's frame-upload path already does.
    """
    global _download_executor
    if _download_executor is None:
        with _download_executor_lock:
            if _download_executor is None:
                _download_executor = ThreadPoolExecutor(
                    max_workers=max_workers,
                    thread_name_prefix="agent-gcs-io",
                )
    return _download_executor


class GCSDownloadError(Exception):
    pass


def download_object_bytes(object_key: str, settings: Settings) -> bytes:
    config = gcs_config_from_settings(settings)
    if not config.bucket:
        raise GCSDownloadError("GCS is not configured (GCS_BUCKET)")
    if not object_key or not object_key.strip():
        raise GCSDownloadError("object_key is empty")
    client = create_gcs_client()
    try:
        body = client.bucket(config.bucket).blob(object_key.strip()).download_as_bytes()
    except Exception as exc:  # pragma: no cover - GCS errors vary
        raise GCSDownloadError(f"Failed to download gs://{config.bucket}/{object_key}: {exc}") from exc
    if not isinstance(body, (bytes, bytearray)):
        raise GCSDownloadError("GCS response body was not bytes")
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

    max_workers = io_worker_count(len(frames_raw), settings.gcs_io_concurrency)
    if max_workers <= 1:
        return [frame_to_image_base64_part(frame, settings) for frame in frames_raw]

    executor = _get_download_executor(max_workers)
    return list(executor.map(lambda frame: frame_to_image_base64_part(frame, settings), frames_raw))
