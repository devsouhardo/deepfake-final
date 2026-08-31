from __future__ import annotations

from unittest.mock import AsyncMock

import pytest
from fakeredis import FakeAsyncRedis

from deepfake_backend.config import Settings
from deepfake_backend.redis_store import JobStore


@pytest.fixture
def settings() -> Settings:
    return Settings(
        backend_host="127.0.0.1",
        backend_port=8003,
        redis_url="redis://fake",
        redis_socket_connect_timeout=1.0,
        redis_socket_timeout=1.0,
        job_result_ttl_seconds=3600,
        gcs_bucket="b",
        agent_base_url="http://127.0.0.1:8002",
        gemini_rpd_limit=10_000,
        pubsub_project_id="test-project",
    )


@pytest.mark.asyncio
async def test_claim_job_wins_once(settings: Settings) -> None:
    """Redelivery-safety: only the first claim on a queued job succeeds."""
    r = FakeAsyncRedis(decode_responses=True)
    store = JobStore(r, settings)
    await r.hset("df:job:j1", mapping={"job_id": "j1", "status": "queued"})

    first = await store.claim_job("j1")
    second = await store.claim_job("j1")

    assert first is True
    assert second is False
    assert await r.hget("df:job:j1", "status") == "running"


@pytest.mark.asyncio
async def test_claim_job_rejects_non_queued(settings: Settings) -> None:
    r = FakeAsyncRedis(decode_responses=True)
    store = JobStore(r, settings)
    await r.hset("df:job:j1", mapping={"job_id": "j1", "status": "completed"})

    assert await store.claim_job("j1") is False


@pytest.mark.asyncio
async def test_revert_job_to_queued(settings: Settings) -> None:
    r = FakeAsyncRedis(decode_responses=True)
    store = JobStore(r, settings)
    await r.hset("df:job:j1", mapping={"job_id": "j1", "status": "running"})

    await store.revert_job_to_queued("j1")

    assert await r.hget("df:job:j1", "status") == "queued"


@pytest.mark.asyncio
async def test_try_acquire_daily_limit(settings: Settings) -> None:
    r = FakeAsyncRedis(decode_responses=True)
    tight = settings.model_copy(update={"gemini_rpd_limit": 2})
    store = JobStore(r, tight)
    assert await store.try_acquire_gemini_quota() is True
    assert await store.try_acquire_gemini_quota() is True
    assert await store.try_acquire_gemini_quota() is False


@pytest.mark.asyncio
async def test_enqueue_job_publishes_only_when_created(
    settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    r = FakeAsyncRedis(decode_responses=True)
    store = JobStore(r, settings)
    publish = AsyncMock()
    monkeypatch.setattr("deepfake_backend.redis_store.publish_job", publish)

    await store.register_batch_manifest(
        video_id="v1",
        scan_id="s1",
        batch_index=0,
        manifest={
            "metadata": {
                "video_total_seconds": 10,
                "batch_index": 0,
                "batch_start_frame": 1,
                "batch_end_frame": 1,
                "is_final_batch": True,
                "frame_count": 1,
            },
            "frames": [
                {"sequence_id": 1, "timestamp_seconds": 0.0, "object_key": "k1", "mime_type": "image/jpeg"}
            ],
        },
    )

    job_id, created = await store.enqueue_job_if_absent(
        user_id="u1", video_id="v1", scan_id="s1", batch_index=0, uid=None
    )
    assert created is True
    publish.assert_awaited_once_with(job_id, settings)

    publish.reset_mock()
    job_id_2, created_2 = await store.enqueue_job_if_absent(
        user_id="u1", video_id="v1", scan_id="s1", batch_index=0, uid=None
    )
    assert created_2 is False
    assert job_id_2 == job_id
    publish.assert_not_awaited()
