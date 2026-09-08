"""#90: four hot paths built and tore down expensive objects per call --

  * a new httpx.AsyncClient per job (job_runner.process_job)
  * a new httpx.AsyncClient per audio request (routes/videos.py:analyze_audio)
  * a new ThreadPoolExecutor per delete batch (storage.delete_objects_by_keys)

(the agent's ThreadPoolExecutor-per-batch twin lives in
agent/tests/test_gcs_io_pool_reuse.py). This is the same class of defect as #45
(genai.Client rebuilt per request) and #44 (a new PublisherClient per job),
both already fixed -- these were the remaining instances.

These tests patch the *constructor* (httpx.AsyncClient / ThreadPoolExecutor)
rather than an instance method, so they prove construction count directly
rather than just proving the resulting behavior is correct.
"""

from __future__ import annotations

import json
from concurrent.futures import ThreadPoolExecutor
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import httpx
import pytest
from fakeredis import FakeAsyncRedis
from fastapi.testclient import TestClient

import deepfake_backend.job_runner as job_runner
import deepfake_backend.main as main_mod
import deepfake_backend.storage as storage
from deepfake_backend.config import Settings
from deepfake_backend.job_runner import process_job
from deepfake_backend.main import create_app, get_settings
from deepfake_backend.redis_store import JobStore
from fakes import FakeUploadJobStore


@pytest.fixture(autouse=True)
def _reset_agent_client() -> Any:
    """The shared client is a module-level global by design (#90) -- this is
    exactly the kind of global the issue's brief warns must stay test-resettable
    (see backend/tests/conftest.py's create_gcs_client.cache_clear() pattern
    around _no_real_gcs). Reset before and after every test in this file so
    these tests are independent of each other and of whatever the rest of the
    suite has already done to it."""
    job_runner._agent_client = None
    yield
    job_runner._agent_client = None


def _settings(**overrides: object) -> Settings:
    return Settings(
        redis_url="redis://fake",
        gcs_bucket="frames",
        agent_base_url="http://127.0.0.1:8002",
        gemini_rpd_limit=10_000,
        pubsub_project_id="test-project",
        **overrides,  # type: ignore[arg-type]
    )


def _counting_async_client_ctor(construct_calls: list[int]):
    real_ctor = httpx.AsyncClient

    def _ctor(*args: object, **kwargs: object) -> httpx.AsyncClient:
        construct_calls.append(1)
        return real_ctor(*args, **kwargs)  # type: ignore[arg-type]

    return _ctor


async def _queued_job(store: JobStore, job_id: str) -> None:
    await store._r.hset(
        f"df:job:{job_id}",
        mapping={
            "job_id": job_id,
            "status": "queued",
            "video_id": "video-1",
            "scan_id": "scan-1",
            "batch_index": "0",
            "agent_payload": json.dumps({"frames": []}),
        },
    )


@pytest.mark.asyncio
async def test_process_job_constructs_client_once_across_sequential_calls(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """N sequential process_job calls must construct httpx.AsyncClient once,
    not N times -- proving the client is a reused, pooled connection rather
    than a fresh TCP/TLS handshake per job."""
    async def fake_post(self: httpx.AsyncClient, path: str, **kwargs: object) -> httpx.Response:
        return httpx.Response(200, json={"status": "ok", "batch_verdict": "authentic", "gemini_call_count": 1})

    # Patch .post on the real class *before* replacing the constructor below --
    # job_runner.httpx and this test's httpx are the same module object, so
    # patching AsyncClient there also changes what `httpx.AsyncClient` resolves
    # to here; doing this in the other order would set .post on the counting
    # wrapper function instead of the real class.
    monkeypatch.setattr(httpx.AsyncClient, "post", fake_post)
    construct_calls: list[int] = []
    monkeypatch.setattr(job_runner.httpx, "AsyncClient", _counting_async_client_ctor(construct_calls))
    monkeypatch.setattr("deepfake_backend.redis_store.delete_objects_by_keys", lambda *_a, **_k: None)

    settings = _settings()
    r = FakeAsyncRedis(decode_responses=True)
    store = JobStore(r, settings)

    for i in range(3):
        job_id = f"job-{i}"
        await _queued_job(store, job_id)
        handled = await process_job(store, job_id, agent_base_url=settings.agent_base_url, settings=settings)
        assert handled is True
        assert await r.hget(f"df:job:{job_id}", "status") == "completed"

    assert len(construct_calls) == 1, (
        "process_job must reuse one shared httpx.AsyncClient across sequential "
        f"jobs, not construct a new one per job (saw {len(construct_calls)} constructions)"
    )


def test_analyze_audio_constructs_client_once_across_sequential_calls(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Same property as above, for the audio upload route."""

    async def fake_post(self: httpx.AsyncClient, path: str, **kwargs: object) -> httpx.Response:
        assert path == "/v1/analyze/audio"
        return httpx.Response(200, json={"verdict": "authentic", "confidence": 0.9, "gemini_call_count": 1})

    monkeypatch.setattr(httpx.AsyncClient, "post", fake_post)
    construct_calls: list[int] = []
    monkeypatch.setattr(job_runner.httpx, "AsyncClient", _counting_async_client_ctor(construct_calls))

    settings = _settings(max_audio_upload_bytes=1000)
    app = create_app(settings)
    app.state.job_store = FakeUploadJobStore()
    app.dependency_overrides[get_settings] = lambda: settings
    client = TestClient(app)

    for _ in range(3):
        response = client.post(
            "/v1/videos/video-1/audio",
            data={"scan_id": "scan-1", "mime_type": "audio/webm"},
            files={"audio": ("audio.webm", b"x" * 10, "audio/webm")},
        )
        assert response.status_code == 200

    assert len(construct_calls) == 1, (
        "analyze_audio must reuse one shared httpx.AsyncClient across sequential "
        f"requests, not construct a new one per request (saw {len(construct_calls)} constructions)"
    )


@pytest.mark.asyncio
async def test_process_job_and_analyze_audio_share_the_same_client(monkeypatch: pytest.MonkeyPatch) -> None:
    """The client held by process_job (frames) and analyze_audio (audio) must
    be the exact same pooled instance, not two independently-cached clients --
    the issue explicitly asks for one client used from both paths."""

    async def fake_post(self: httpx.AsyncClient, path: str, **kwargs: object) -> httpx.Response:
        if path == "/v1/analyze/audio":
            return httpx.Response(200, json={"verdict": "authentic", "confidence": 0.9, "gemini_call_count": 1})
        return httpx.Response(200, json={"status": "ok", "batch_verdict": "authentic", "gemini_call_count": 1})

    monkeypatch.setattr(httpx.AsyncClient, "post", fake_post)
    construct_calls: list[int] = []
    monkeypatch.setattr(job_runner.httpx, "AsyncClient", _counting_async_client_ctor(construct_calls))
    monkeypatch.setattr("deepfake_backend.redis_store.delete_objects_by_keys", lambda *_a, **_k: None)

    settings = _settings(max_audio_upload_bytes=1000)
    r = FakeAsyncRedis(decode_responses=True)
    store = JobStore(r, settings)
    await _queued_job(store, "job-frames")

    handled = await process_job(store, "job-frames", agent_base_url=settings.agent_base_url, settings=settings)
    assert handled is True
    client_after_frames = job_runner._agent_client
    assert client_after_frames is not None

    app = create_app(settings)
    app.state.job_store = FakeUploadJobStore()
    app.dependency_overrides[get_settings] = lambda: settings
    test_client = TestClient(app)
    response = test_client.post(
        "/v1/videos/video-1/audio",
        data={"scan_id": "scan-1", "mime_type": "audio/webm"},
        files={"audio": ("audio.webm", b"x" * 10, "audio/webm")},
    )
    assert response.status_code == 200

    assert job_runner._agent_client is client_after_frames
    assert len(construct_calls) == 1


def test_delete_objects_by_keys_reuses_shared_gcs_executor(monkeypatch: pytest.MonkeyPatch) -> None:
    """delete_objects_by_keys must route through the existing _get_gcs_executor
    (the same cached pool the frame upload path uses) instead of building its
    own ThreadPoolExecutor per call."""
    # Pre-warm the shared pool for real so the poison below can prove
    # delete_objects_by_keys never calls the raw constructor itself -- it must
    # still already be non-None if a fresh call to _get_gcs_executor(n) below
    # would otherwise hit the poison for a legitimate first-time creation.
    storage._get_gcs_executor(2)

    def _poison(*_a: object, **_k: object) -> ThreadPoolExecutor:
        raise AssertionError(
            "delete_objects_by_keys must reuse _get_gcs_executor, not build its own ThreadPoolExecutor"
        )

    monkeypatch.setattr(storage, "ThreadPoolExecutor", _poison)

    deleted: list[str] = []
    fake_blob = MagicMock()
    fake_blob.delete.side_effect = lambda: deleted.append("deleted")
    fake_bucket = MagicMock()
    fake_bucket.blob = MagicMock(return_value=fake_blob)
    fake_client = MagicMock()
    fake_client.bucket = MagicMock(return_value=fake_bucket)
    monkeypatch.setattr(storage, "_gcs_client", lambda settings: fake_client)

    settings = _settings(gcs_io_concurrency=4)
    storage.delete_objects_by_keys(["k1", "k2", "k3"], settings=settings)

    assert len(deleted) == 3


@pytest.mark.asyncio
async def test_lifespan_creates_client_on_startup_and_closes_it_exactly_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The client must be created on app startup and closed exactly once in
    lifespan teardown, alongside job_store.close() -- a client closed anywhere
    else (or more than once, or never) is the total-blast-radius risk this
    issue calls out explicitly."""
    fake_store = MagicMock()
    fake_store.close = AsyncMock()
    monkeypatch.setattr(main_mod.JobStore, "connect", AsyncMock(return_value=fake_store))
    monkeypatch.setattr(main_mod, "init_pool", AsyncMock())
    monkeypatch.setattr(main_mod, "close_pool", AsyncMock())

    aclose_calls: list[int] = []
    real_aclose = httpx.AsyncClient.aclose

    async def counting_aclose(self: httpx.AsyncClient) -> None:
        aclose_calls.append(1)
        await real_aclose(self)

    monkeypatch.setattr(httpx.AsyncClient, "aclose", counting_aclose)

    settings = _settings()
    app = main_mod.create_app(settings)

    async with main_mod.lifespan(app):
        client = job_runner._agent_client
        assert client is not None, "the shared client must exist once app startup has run"
        assert app.state.agent_client is client
        assert not client.is_closed

        # "the second scan after startup still works" -- prove the client
        # already created at startup is reused (not re-created) and usable by
        # a second process_job call within the same lifespan.
        client_again = await job_runner.get_agent_client(settings.agent_base_url)
        assert client_again is client

    assert aclose_calls == [1], f"expected the client to be closed exactly once, saw {len(aclose_calls)} closes"
    assert job_runner._agent_client is None, "the module global must be reset after close so nothing can reuse a closed client"


@pytest.mark.asyncio
async def test_second_lifespan_cycle_gets_a_fresh_working_client(monkeypatch: pytest.MonkeyPatch) -> None:
    """The classic symptom of a prematurely/incorrectly closed shared client is
    that the *next* start doesn't recover -- prove a full stop/start cycle
    hands out a brand new, open client, not a stale closed one."""
    fake_store = MagicMock()
    fake_store.close = AsyncMock()
    monkeypatch.setattr(main_mod.JobStore, "connect", AsyncMock(return_value=fake_store))
    monkeypatch.setattr(main_mod, "init_pool", AsyncMock())
    monkeypatch.setattr(main_mod, "close_pool", AsyncMock())

    settings = _settings()

    app1 = main_mod.create_app(settings)
    async with main_mod.lifespan(app1):
        client1 = job_runner._agent_client
        assert client1 is not None
    assert client1.is_closed
    assert job_runner._agent_client is None

    app2 = main_mod.create_app(settings)
    async with main_mod.lifespan(app2):
        client2 = job_runner._agent_client
        assert client2 is not None
        assert client2 is not client1
        assert not client2.is_closed
    assert client2.is_closed
