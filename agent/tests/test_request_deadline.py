from __future__ import annotations

import http.client
import json
import threading
import time
from pathlib import Path

import pytest
from PIL import Image

from deepfake_grid_analyzer.analyzer import BatchAnalyzer
from deepfake_grid_analyzer.config import Settings
from deepfake_grid_analyzer.gemini_client import (
    GeminiCallTracker,
    RequestDeadlineExceededError,
    analyze_grids_with_gemini,
)
from deepfake_grid_analyzer.grids import GridImage
from deepfake_grid_analyzer.server import DeepfakeAgentHTTPServer


def _make_grid(path: Path) -> GridImage:
    Image.new("RGB", (64, 64), color=(255, 255, 255)).save(path, format="PNG")
    return GridImage(name=path.name, data=path.read_bytes())


class _FakeResponse:
    def __init__(self, text: str) -> None:
        self.text = text


class _FakeClock:
    """A monotonic clock that only moves when told to. Deadline checks compare
    against this instead of the real clock, so a scripted "call stalled past
    the deadline" is exact regardless of how much real CPU time the test
    happens to get under CI load (#162: a real time.sleep race let the
    deadline expire before the first Gemini attempt even started, on a loaded
    runner, giving a call count of 0 instead of 1)."""

    def __init__(self, start: float = 0.0) -> None:
        self._now = start

    def now(self) -> float:
        return self._now

    def advance(self, seconds: float) -> None:
        self._now += seconds


class _ScriptedModels:
    """Each entry is (sleep_seconds, outcome) -- outcome is either response text
    or an Exception to raise, after advancing the fake clock by sleep_seconds
    first (no real sleeping, so the deadline race is deterministic)."""

    def __init__(self, steps: list[tuple[float, str | Exception]], clock: _FakeClock) -> None:
        self._steps = steps
        self._clock = clock
        self.calls = 0

    def generate_content(self, **kwargs):
        sleep_seconds, outcome = self._steps[self.calls]
        self.calls += 1
        if sleep_seconds:
            self._clock.advance(sleep_seconds)
        if isinstance(outcome, Exception):
            raise outcome
        return _FakeResponse(outcome)


class _ScriptedClient:
    def __init__(self, steps: list[tuple[float, str | Exception]], clock: _FakeClock) -> None:
        self.models = _ScriptedModels(steps, clock)


def test_deadline_blocks_fallback_once_it_has_passed(tmp_path: Path, monkeypatch) -> None:
    """The primary call alone sleeps past the deadline before failing -- the
    fallback model must never be attempted once the deadline has passed."""
    clock = _FakeClock()
    monkeypatch.setattr(time, "monotonic", clock.now)
    grid = _make_grid(tmp_path / "grid_001.png")
    fake_client = _ScriptedClient([(0.15, TimeoutError("primary stalled"))], clock)
    tracker = GeminiCallTracker()
    deadline = time.monotonic() + 0.05

    with pytest.raises(RequestDeadlineExceededError):
        analyze_grids_with_gemini(
            [grid],
            Settings(
                gemini_api_key="test-key",
                gemini_model="gemini-3.1-flash-lite-preview",
                request_timeout_seconds=90,
                gemini_fallback_model="gemini-3-flash-preview",
            ),
            client=fake_client,
            frame_bounds=(1, 20),
            call_tracker=tracker,
            deadline=deadline,
        )

    assert fake_client.models.calls == 1
    assert tracker.count == 1


def test_deadline_already_expired_is_not_retried_and_not_converted_to_fallback(tmp_path: Path) -> None:
    """Companion to #88's retry classification: a deadline that has already
    passed before the first attempt must surface as RequestDeadlineExceededError
    with zero real calls -- not get treated as a retryable failure and not get a
    fallback-model attempt, even though a fallback model is configured. #88's
    exception classification runs entirely inside the except block of
    _generate_content_with_fallback's primary attempt, which this deadline check
    (deliberately placed before that try) must never reach."""
    clock = _FakeClock()
    grid = _make_grid(tmp_path / "grid_001.png")
    fake_client = _ScriptedClient([(0.0, "unused -- must never be called")], clock)
    tracker = GeminiCallTracker()
    deadline = clock.now() - 1.0

    with pytest.raises(RequestDeadlineExceededError):
        analyze_grids_with_gemini(
            [grid],
            Settings(
                gemini_api_key="test-key",
                gemini_model="gemini-3.1-flash-lite-preview",
                request_timeout_seconds=90,
                gemini_fallback_model="gemini-3-flash-preview",
            ),
            client=fake_client,
            frame_bounds=(1, 20),
            call_tracker=tracker,
            deadline=deadline,
        )

    assert fake_client.models.calls == 0
    assert tracker.count == 0


def test_deadline_blocks_second_tenacity_attempt_and_reports_real_call_count(
    tmp_path: Path, monkeypatch
) -> None:
    """Primary fails fast, fallback sleeps past the deadline before also
    failing -- tenacity must not start a second retry attempt once the
    deadline has passed, and the reported count must match the two real
    calls that actually happened (not the three tenacity attempts allowed)."""
    clock = _FakeClock()
    monkeypatch.setattr(time, "monotonic", clock.now)
    grid = _make_grid(tmp_path / "grid_001.png")
    fake_client = _ScriptedClient(
        [
            (0.0, TimeoutError("primary down")),
            (0.15, TimeoutError("fallback stalled too")),
        ],
        clock,
    )
    tracker = GeminiCallTracker()
    deadline = time.monotonic() + 0.1

    with pytest.raises(RequestDeadlineExceededError):
        analyze_grids_with_gemini(
            [grid],
            Settings(
                gemini_api_key="test-key",
                gemini_model="gemini-3.1-flash-lite-preview",
                request_timeout_seconds=90,
                gemini_fallback_model="gemini-3-flash-preview",
            ),
            client=fake_client,
            frame_bounds=(1, 20),
            call_tracker=tracker,
            deadline=deadline,
        )

    # Bounded at 2 real calls (one tenacity attempt's primary + fallback), not
    # the 6 that 3 tenacity attempts x 2 models would otherwise allow.
    assert fake_client.models.calls == 2
    assert tracker.count == fake_client.models.calls


def _start_server(settings: Settings) -> tuple[DeepfakeAgentHTTPServer, threading.Thread]:
    server = DeepfakeAgentHTTPServer(("127.0.0.1", 0), BatchAnalyzer(settings=settings))
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, thread


def _stop_server(server: DeepfakeAgentHTTPServer, thread: threading.Thread) -> None:
    server.shutdown()
    server.server_close()
    thread.join(timeout=5)


def _frame_png() -> bytes:
    from io import BytesIO

    buffer = BytesIO()
    Image.new("RGB", (32, 32), color="white").save(buffer, format="PNG")
    return buffer.getvalue()


def _payload() -> dict[str, object]:
    return {
        "request_id": "req_deadline_test",
        "uid": "uid_deadline",
        "video_total_seconds": 30,
        "batch_index": 1,
        "batch_start_frame": 1,
        "batch_end_frame": 1,
        "is_final_batch": True,
        "frame_count": 1,
        "frames": [
            {
                "frame_number": 1,
                "timestamp_ms": 0,
                "content_type": "image/png",
                "object_key": "users/u1/videos/v1/scans/s1/frames/000001.png",
            }
        ],
    }


def test_handler_returns_non_200_within_deadline_plus_small_margin(monkeypatch) -> None:
    """A request that would previously have run for minutes now returns
    promptly once its deadline passes, still carrying the real call count."""
    clock = _FakeClock()
    monkeypatch.setattr(time, "monotonic", clock.now)
    fake_client = _ScriptedClient([(0.15, TimeoutError("primary stalled"))], clock)
    monkeypatch.setattr("deepfake_grid_analyzer.analyzer.create_gemini_client", lambda settings: fake_client)

    monkeypatch.setattr(
        "deepfake_grid_analyzer.gcs_io.download_object_bytes",
        lambda key, settings: _frame_png(),  # noqa: ARG005
    )

    settings = Settings(
        gemini_api_key="test-key",
        gemini_model="gemini-3.1-flash-lite-preview",
        request_timeout_seconds=90,
        request_deadline_seconds=0.05,
        gemini_fallback_model="",
        gcs_bucket="test-bucket",
    )
    server, thread = _start_server(settings)
    try:
        host, port = server.server_address
        connection = http.client.HTTPConnection(host, port, timeout=5)
        start = time.monotonic()
        connection.request(
            "POST",
            "/v1/analyze/batch/s3",
            body=json.dumps(_payload()),
            headers={"Content-Type": "application/json", "Accept": "application/json"},
        )
        response = connection.getresponse()
        elapsed = time.monotonic() - start
        body = json.loads(response.read().decode("utf-8"))

        assert response.status != 200
        # Well under a "small margin" past the 0.05s deadline -- proves the
        # handler didn't sit through tenacity's full 3-attempt backoff.
        assert elapsed < 1.0
        assert body["error_code"] == "deadline_exceeded"
        assert body["gemini_call_count"] == fake_client.models.calls == 1
    finally:
        _stop_server(server, thread)
