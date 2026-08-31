from __future__ import annotations

import asyncio
import json
from unittest.mock import AsyncMock, MagicMock

import pytest

from deepfake_backend.config import Settings
from deepfake_backend.redis_store import (
    agent_payload_frame_object_keys,
    complete_agent_job_and_maybe_delete_frames,
    run_worker_loop,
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


@pytest.mark.asyncio
async def test_worker_does_not_delete_on_429(monkeypatch: pytest.MonkeyPatch) -> None:
    import deepfake_backend.redis_store as rs

    delete_calls: list[bool] = []

    def no_delete(*_a, **_k):
        delete_calls.append(True)

    monkeypatch.setattr(rs, "delete_objects_by_keys", no_delete)
    monkeypatch.setattr(rs.asyncio, "sleep", AsyncMock(return_value=None))

    settings = Settings(
        delete_frames_after_success=True,
        worker_poll_interval_ms=1,
    )
    store = MagicMock()
    store._settings = settings

    dq_n = {"n": 0}

    async def fair_dequeue():
        dq_n["n"] += 1
        return "j1" if dq_n["n"] == 1 else None

    store.fair_dequeue_job_id = fair_dequeue
    store.get_job = AsyncMock(
        return_value={
            "status": "queued",
            "agent_payload": json.dumps({"frames": [{"object_key": "k1"}]}),
        }
    )
    store.try_acquire_gemini_quota = AsyncMock(return_value=True)
    store.mark_job_running = AsyncMock()
    store.mark_job_failed = AsyncMock()
    store.requeue_job_front = AsyncMock()

    class Resp429:
        status_code = 429
        text = "slow down"

    mock_cm = MagicMock()

    stop = asyncio.Event()

    async def aenter(*_a, **_k):
        m = MagicMock()

        async def post(*a, **k):
            stop.set()
            return Resp429()

        m.post = post
        return m

    mock_cm.__aenter__ = aenter
    mock_cm.__aexit__ = AsyncMock(return_value=None)
    monkeypatch.setattr(rs.httpx, "AsyncClient", lambda *a, **k: mock_cm)

    await run_worker_loop(store, agent_base_url="http://127.0.0.1:9", stop_event=stop)
    assert delete_calls == []
    store.mark_job_failed.assert_awaited()
    store.requeue_job_front.assert_awaited()


@pytest.mark.asyncio
async def test_worker_attaches_id_token_when_agent_auth_enabled(monkeypatch: pytest.MonkeyPatch) -> None:
    import deepfake_backend.redis_store as rs

    monkeypatch.setattr(rs.asyncio, "sleep", AsyncMock(return_value=None))

    settings = Settings(
        agent_auth_enabled=True,
        worker_poll_interval_ms=1,
    )
    store = MagicMock()
    store._settings = settings

    dq_n = {"n": 0}

    async def fair_dequeue():
        dq_n["n"] += 1
        return "j1" if dq_n["n"] == 1 else None

    store.fair_dequeue_job_id = fair_dequeue
    store.get_job = AsyncMock(
        return_value={
            "status": "queued",
            "agent_payload": json.dumps({"frames": [{"object_key": "k1"}]}),
        }
    )
    store.try_acquire_gemini_quota = AsyncMock(return_value=True)
    store.mark_job_running = AsyncMock()
    store.mark_job_completed = AsyncMock()

    async def fake_agent_auth_headers(_settings):
        return {"Authorization": "Bearer fake-token"}

    monkeypatch.setattr(rs, "agent_auth_headers", fake_agent_auth_headers)

    # The worker deletes frames after a successful job; without this the delete
    # escapes to real GCS on a thread that outlives the test (errors are only
    # logged, so the suite would still pass). Same patch as the sibling test.
    monkeypatch.setattr(rs, "delete_objects_by_keys", lambda *_a, **_k: None)

    class Resp200:
        status_code = 200
        text = json.dumps({"status": "ok", "batch_verdict": "authentic"})

    stop = asyncio.Event()
    post_kwargs_seen: list[dict] = []

    async def aenter(*_a, **_k):
        m = MagicMock()

        async def post(path, **kwargs):
            post_kwargs_seen.append(kwargs)
            stop.set()
            return Resp200()

        m.post = post
        return m

    mock_cm = MagicMock()
    mock_cm.__aenter__ = aenter
    mock_cm.__aexit__ = AsyncMock(return_value=None)
    monkeypatch.setattr(rs.httpx, "AsyncClient", lambda *a, **k: mock_cm)

    await run_worker_loop(store, agent_base_url="http://127.0.0.1:9", stop_event=stop)

    assert post_kwargs_seen == [{"json": {"frames": [{"object_key": "k1"}]}, "headers": {"Authorization": "Bearer fake-token"}}]
