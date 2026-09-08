"""#89: audio analysis must go through the same Gemini daily circuit breaker as frames.

`analyze_audio` (routes/videos.py) used to call the agent directly with no quota
reservation at all, so `GEMINI_RPD_LIMIT` bounded frame analysis and nothing else --
audio requests carry up to MAX_AUDIO_UPLOAD_BYTES of media to Gemini with the same
retry/fallback/repair multiplier as frames, uncapped.

These tests exercise the real HTTP endpoint (not process_job) against a real
JobStore backed by fakeredis, mirroring job_runner.process_job's reserve-then-
reconcile pattern: try_acquire_gemini_quota before the agent call, adjust_gemini_quota
after, sharing the one daily counter (KEY_RPD_DAY) that frames already use.
"""

from __future__ import annotations

from datetime import UTC, datetime

import httpx
import pytest
from fakeredis import FakeAsyncRedis
from fastapi.testclient import TestClient

from deepfake_backend.config import Settings
from deepfake_backend.main import create_app, get_settings
from deepfake_backend.redis_store import KEY_RPD_DAY, JobStore


def _today_rpd_key() -> str:
    return KEY_RPD_DAY.format(day=datetime.now(tz=UTC).strftime("%Y-%m-%d"))


def _settings(**overrides: object) -> Settings:
    return Settings(
        redis_url="redis://fake",
        gcs_bucket="b",
        agent_base_url="http://127.0.0.1:8002",
        **overrides,  # type: ignore[arg-type]
    )


def _make_client(settings: Settings, r: FakeAsyncRedis) -> TestClient:
    app = create_app(settings)
    app.state.job_store = JobStore(r, settings)
    app.dependency_overrides[get_settings] = lambda: settings
    return TestClient(app)


def _post_audio(client: TestClient) -> httpx.Response:
    return client.post(
        "/v1/videos/video-1/audio",
        data={"scan_id": "scan-1", "mime_type": "audio/webm"},
        files={"audio": ("audio.webm", b"x" * 10, "audio/webm")},
    )


@pytest.mark.asyncio
async def test_audio_returns_429_and_makes_no_agent_call_when_quota_exhausted(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    settings = _settings(gemini_rpd_limit=1)
    r = FakeAsyncRedis(decode_responses=True)
    await r.set(_today_rpd_key(), "1")

    called = False

    async def fake_post(self: httpx.AsyncClient, path: str, **kwargs: object) -> httpx.Response:
        nonlocal called
        called = True
        return httpx.Response(200, json={"verdict": "authentic", "gemini_call_count": 1})

    monkeypatch.setattr(httpx.AsyncClient, "post", fake_post)

    client = _make_client(settings, r)
    response = _post_audio(client)

    assert response.status_code == 429
    assert called is False
    # The reservation attempt must be released, not left inflating the counter.
    assert await r.get(_today_rpd_key()) == "1"


@pytest.mark.asyncio
async def test_audio_success_moves_counter_by_exact_reported_call_count(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    settings = _settings(gemini_rpd_limit=1000)
    r = FakeAsyncRedis(decode_responses=True)

    async def fake_post(self: httpx.AsyncClient, path: str, **kwargs: object) -> httpx.Response:
        assert path == "/v1/analyze/audio"
        return httpx.Response(200, json={"verdict": "authentic", "confidence": 0.9, "gemini_call_count": 3})

    monkeypatch.setattr(httpx.AsyncClient, "post", fake_post)

    client = _make_client(settings, r)
    response = _post_audio(client)

    assert response.status_code == 200
    assert response.json()["verdict"] == "authentic"
    # try_acquire_gemini_quota reserved 1 up front; the agent's real usage of 3
    # calls must be reflected exactly, i.e. reconciled up by 2 more.
    assert await r.get(_today_rpd_key()) == "3"


@pytest.mark.asyncio
async def test_audio_network_failure_leaves_counter_unchanged(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    settings = _settings(gemini_rpd_limit=1000)
    r = FakeAsyncRedis(decode_responses=True)

    async def fake_post(self: httpx.AsyncClient, path: str, **kwargs: object) -> httpx.Response:
        raise ConnectionError("agent unreachable")

    monkeypatch.setattr(httpx.AsyncClient, "post", fake_post)

    client = _make_client(settings, r)
    response = _post_audio(client)

    assert response.status_code >= 500
    # No HTTP response at all came back, so there is nothing to reconcile against;
    # the full reservation must be released rather than inflate the counter.
    assert await r.get(_today_rpd_key()) == "0"


@pytest.mark.asyncio
async def test_audio_non_200_from_agent_reconciles_to_reported_count(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    settings = _settings(gemini_rpd_limit=1000)
    r = FakeAsyncRedis(decode_responses=True)

    async def fake_post(self: httpx.AsyncClient, path: str, **kwargs: object) -> httpx.Response:
        return httpx.Response(500, json={"error": "boom", "gemini_call_count": 5})

    monkeypatch.setattr(httpx.AsyncClient, "post", fake_post)

    client = _make_client(settings, r)
    response = _post_audio(client)

    assert response.status_code >= 500
    # The agent still reports how many real Gemini calls it burned before
    # failing; those must still count toward the daily budget.
    assert await r.get(_today_rpd_key()) == "5"
