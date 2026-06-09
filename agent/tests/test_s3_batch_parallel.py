from __future__ import annotations

import time
from typing import Any

import pytest

from deepfake_grid_analyzer.config import Settings
from deepfake_grid_analyzer.s3_batch import parse_s3_batch_request


def _frame_payload(index: int) -> dict[str, Any]:
    return {
        "frame_number": index,
        "timestamp_ms": index * 250,
        "object_key": f"users/u/videos/v/scans/s/frames/{index:06d}.jpg",
        "content_type": "image/jpeg",
    }


def test_download_frames_parallel_preserves_order_and_overlaps(monkeypatch: pytest.MonkeyPatch) -> None:
    active = 0
    peak = 0
    lock = __import__("threading").Lock()

    def slow_download(key: str, settings: Settings) -> bytes:  # noqa: ARG001
        nonlocal active, peak
        with lock:
            active += 1
            peak = max(peak, active)
        time.sleep(0.05)
        with lock:
            active -= 1
        return b"frame-bytes"

    monkeypatch.setattr("deepfake_grid_analyzer.s3_io.download_object_bytes", slow_download)

    settings = Settings(
        gemini_api_key="test-key",
        gemini_model="gemini-3.1-flash-lite-preview",
        request_timeout_seconds=90,
        supabase_s3_endpoint="http://localhost:9000",
        supabase_s3_bucket="test-bucket",
        s3_io_concurrency=4,
    )
    payload = {
        "request_id": "req_parallel",
        "uid": "youtube:v1",
        "video_total_seconds": 30,
        "batch_index": 1,
        "batch_start_frame": 1,
        "batch_end_frame": 4,
        "is_final_batch": False,
        "frame_count": 4,
        "frames": [_frame_payload(i) for i in range(1, 5)],
        "vector_match": None,
    }

    started = time.monotonic()
    request = parse_s3_batch_request(payload, settings)
    elapsed = time.monotonic() - started

    assert [frame.frame_number for frame in request.frames] == [1, 2, 3, 4]
    assert peak >= 2
    assert elapsed < 0.16
