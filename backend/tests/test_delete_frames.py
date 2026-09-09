from __future__ import annotations

import json
from unittest.mock import AsyncMock, MagicMock

import httpx
import pytest

from deepfake_backend.config import Settings
from deepfake_backend.job_runner import process_job
from deepfake_backend.redis_store import (
    agent_payload_frame_object_keys,
    complete_agent_job_and_maybe_delete_frames,
)


def test_agent_payload_frame_object_keys() -> None:
    payload = {
        "frames": [
            {"object_key": "  k1  ", "frame_number": 1},
            {"object_key": "k2", "frame_number": 2},
            {"no_key": True},
        ]
    }
    assert agent_payload_frame_object_keys(payload) == ["k1", "k2"]


@pytest.mark.asyncio
async def test_complete_agent_job_calls_delete_when_enabled(monkeypatch: pytest.MonkeyPatch) -> None:
    settings = Settings(delete_frames_after_success=True)
    job_store = MagicMock()
    job_store.mark_job_completed = AsyncMock()
    to_thread_calls: list[tuple[object, ...]] = []

    async def capture_to_thread(fn, *args, **kwargs):
        to_thread_calls.append((fn, args, kwargs))
        return None

    monkeypatch.setattr("deepfake_backend.redis_store.asyncio.to_thread", capture_to_thread)
    payload = {"frames": [{"object_key": "k1"}, {"object_key": "k2"}]}
    body = {"status": "ok", "batch_verdict": "authentic"}

    await complete_agent_job_and_maybe_delete_frames(job_store, "jid", payload, body, settings)

    job_store.mark_job_completed.assert_awaited_once_with("jid", body)
    assert len(to_thread_calls) == 1
    fn, args, kwargs = to_thread_calls[0]
    assert fn.__name__ == "delete_objects_by_keys"
    assert args[0] == ["k1", "k2"]
    assert kwargs.get("settings") is settings


@pytest.mark.asyncio
async def test_complete_agent_job_skips_delete_when_disabled(monkeypatch: pytest.MonkeyPatch) -> None:
    settings = Settings(delete_frames_after_success=False)
    job_store = MagicMock()
    job_store.mark_job_completed = AsyncMock()
    called: list[bool] = []

    async def capture_to_thread(fn, *args, **kwargs):
        called.append(True)
        return None

    monkeypatch.setattr("deepfake_backend.redis_store.asyncio.to_thread", capture_to_thread)
    await complete_agent_job_and_maybe_delete_frames(
        job_store,
        "jid",
        {"frames": [{"object_key": "k1"}]},
        {"status": "ok"},
        settings,
    )
    assert called == []


def _queued_job_store(agent_payload: dict) -> MagicMock:
    store = MagicMock()
    store.get_job = AsyncMock(
        return_value={"status": "queued", "agent_payload": json.dumps(agent_payload)}
    )
    store.try_acquire_gemini_quota = AsyncMock(return_value=True)
    store.claim_job = AsyncMock(return_value=True)
    store.revert_job_to_queued = AsyncMock()
    store.adjust_gemini_quota = AsyncMock()
    store.record_gemini_calls = AsyncMock()
    return store


@pytest.mark.asyncio
async def test_process_job_retries_on_429_without_deleting_frames(monkeypatch: pytest.MonkeyPatch) -> None:
    delete_calls: list[bool] = []
    monkeypatch.setattr(
        "deepfake_backend.redis_store.delete_objects_by_keys",
        lambda *_a, **_k: delete_calls.append(True),
    )

    settings = Settings(delete_frames_after_success=True)
    store = _queued_job_store({"frames": [{"object_key": "k1"}]})

    class Resp429:
        status_code = 429
        text = "slow down"

    # #90: process_job now posts through a shared, process-wide httpx.AsyncClient
    # rather than constructing (and entering/exiting) a fresh one per call, so
    # tests patch the .post *method* on the real class -- this is unaffected by
    # whether the underlying instance is fresh or cached.
    async def fake_post(self: httpx.AsyncClient, path: str, **kwargs: object) -> Resp429:
        return Resp429()

    monkeypatch.setattr(httpx.AsyncClient, "post", fake_post)

    handled = await process_job(store, "j1", agent_base_url="http://127.0.0.1:9", settings=settings)

    assert handled is False
    assert delete_calls == []
    store.revert_job_to_queued.assert_awaited_once_with("j1")


@pytest.mark.asyncio
async def test_process_job_retries_on_quota_exhausted_without_claiming() -> None:
    settings = Settings()
    store = _queued_job_store({"frames": []})
    store.try_acquire_gemini_quota = AsyncMock(return_value=False)

    handled = await process_job(store, "j1", agent_base_url="http://127.0.0.1:9", settings=settings)

    assert handled is False
    store.claim_job.assert_not_awaited()


@pytest.mark.asyncio
async def test_process_job_skips_when_not_queued() -> None:
    """Idempotency: a job no longer "queued" (already running/completed/failed
    elsewhere) is a silent no-op — this is what makes a Pub/Sub redelivery safe."""
    settings = Settings()
    store = MagicMock()
    store.get_job = AsyncMock(return_value={"status": "completed"})
    store.try_acquire_gemini_quota = AsyncMock()

    handled = await process_job(store, "j1", agent_base_url="http://127.0.0.1:9", settings=settings)

    assert handled is True
    store.try_acquire_gemini_quota.assert_not_awaited()


@pytest.mark.asyncio
async def test_process_job_attaches_id_token_when_agent_auth_enabled(monkeypatch: pytest.MonkeyPatch) -> None:
    import deepfake_backend.job_runner as job_runner

    settings = Settings(agent_auth_enabled=True)
    store = _queued_job_store({"frames": [{"object_key": "k1"}]})
    store.mark_job_completed = AsyncMock()

    async def fake_agent_auth_headers(_settings):
        return {"Authorization": "Bearer fake-token"}

    monkeypatch.setattr(job_runner, "agent_auth_headers", fake_agent_auth_headers)
    # The pipeline deletes frames after a successful job; without this the delete
    # escapes to real GCS. Same patch as the sibling test.
    monkeypatch.setattr("deepfake_backend.redis_store.delete_objects_by_keys", lambda *_a, **_k: None)

    class Resp200:
        status_code = 200
        text = json.dumps({"status": "ok", "batch_verdict": "authentic"})

    post_kwargs_seen: list[dict] = []

    async def fake_post(self: httpx.AsyncClient, path: str, **kwargs: object) -> Resp200:
        post_kwargs_seen.append(kwargs)
        return Resp200()

    monkeypatch.setattr(httpx.AsyncClient, "post", fake_post)

    handled = await process_job(store, "j1", agent_base_url="http://127.0.0.1:9", settings=settings)

    assert handled is True
    assert post_kwargs_seen == [
        {
            "json": {"frames": [{"object_key": "k1"}]},
            "timeout": job_runner._AGENT_TIMEOUT_SECONDS,
            "headers": {"Authorization": "Bearer fake-token"},
        }
    ]


def test_delete_frames_flag_coerces_strings() -> None:
    for raw in ("", "0", "false", "off", "no", "FALSE "):
        assert Settings(delete_frames_after_success=raw).delete_frames_after_success is False
    for raw in ("1", "true", "on", "yes", " TRUE"):
        assert Settings(delete_frames_after_success=raw).delete_frames_after_success is True
    assert Settings(delete_frames_after_success=True).delete_frames_after_success is True
    assert Settings(delete_frames_after_success=False).delete_frames_after_success is False
