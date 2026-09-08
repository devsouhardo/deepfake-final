"""#90: download_frames_parallel must reuse one cached ThreadPoolExecutor across
analysis requests, not build-and-tear-down a fresh one per call.

This is the agent-side twin of #45/#44 (the agent rebuilding genai.Client per
request, and a new PublisherClient per published job) -- both already fixed.
The backend's frame *upload* path (deepfake_backend.storage) already caches its
executor via _get_gcs_executor; this module's download path is the one place
left that still builds a new one per batch.
"""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from typing import Any

import pytest

from deepfake_grid_analyzer import gcs_io
from deepfake_grid_analyzer.config import Settings


@pytest.fixture(autouse=True)
def _reset_download_executor() -> Any:
    """Keep this file's construction-counting tests independent of whatever
    other tests in the suite have already done to the module-level pool --
    same reasoning as backend/tests/conftest.py's create_gcs_client.cache_clear()
    around _no_real_gcs."""
    gcs_io._download_executor = None
    yield
    gcs_io._download_executor = None


def _settings(**overrides: object) -> Settings:
    return Settings(
        gemini_api_key="test-key",
        gemini_model="gemini-3.1-flash-lite-preview",
        request_timeout_seconds=90,
        gcs_bucket="test-bucket",
        gcs_io_concurrency=4,
        **overrides,  # type: ignore[arg-type]
    )


def _frame(i: int) -> dict[str, Any]:
    return {
        "frame_number": i,
        "timestamp_ms": i * 250,
        "object_key": f"users/u/videos/v/scans/s/frames/{i:06d}.jpg",
        "content_type": "image/jpeg",
    }


def test_download_frames_parallel_reuses_executor_across_calls(monkeypatch: pytest.MonkeyPatch) -> None:
    """Two sequential analysis batches must construct the raw ThreadPoolExecutor
    once, not twice -- proven by poisoning the constructor after the first,
    legitimate creation and confirming the second call never touches it."""
    monkeypatch.setattr(gcs_io, "download_object_bytes", lambda key, settings: b"frame-bytes")  # noqa: ARG005

    construct_calls: list[int] = []
    real_ctor = ThreadPoolExecutor

    def counting_ctor(*args: object, **kwargs: object) -> ThreadPoolExecutor:
        construct_calls.append(1)
        return real_ctor(*args, **kwargs)  # type: ignore[arg-type]

    monkeypatch.setattr(gcs_io, "ThreadPoolExecutor", counting_ctor)

    settings = _settings()
    frames = [_frame(i) for i in range(1, 5)]

    first = gcs_io.download_frames_parallel(frames, settings)
    second = gcs_io.download_frames_parallel(frames, settings)

    assert [f["frame_number"] for f in first] == [1, 2, 3, 4]
    assert [f["frame_number"] for f in second] == [1, 2, 3, 4]
    assert len(construct_calls) == 1, (
        "download_frames_parallel must reuse one cached executor across calls, "
        f"not build a fresh ThreadPoolExecutor per call (saw {len(construct_calls)} constructions)"
    )


def test_get_download_executor_returns_the_same_instance(monkeypatch: pytest.MonkeyPatch) -> None:
    first = gcs_io._get_download_executor(4)
    second = gcs_io._get_download_executor(4)
    assert first is second


def test_download_frames_parallel_does_not_shut_down_the_shared_executor(monkeypatch: pytest.MonkeyPatch) -> None:
    """A per-call `with ThreadPoolExecutor(...) as executor:` shuts the pool
    down on exit; the shared pool must stay usable across calls."""
    monkeypatch.setattr(gcs_io, "download_object_bytes", lambda key, settings: b"frame-bytes")  # noqa: ARG005

    settings = _settings()
    frames = [_frame(i) for i in range(1, 5)]

    gcs_io.download_frames_parallel(frames, settings)
    executor = gcs_io._download_executor
    assert executor is not None

    # A shut-down ThreadPoolExecutor raises RuntimeError on the next submit --
    # this is the direct, positive proof the pool survived the first call.
    result = gcs_io.download_frames_parallel(frames, settings)
    assert [f["frame_number"] for f in result] == [1, 2, 3, 4]
    assert gcs_io._download_executor is executor
