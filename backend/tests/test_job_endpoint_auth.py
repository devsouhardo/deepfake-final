from __future__ import annotations

import asyncio
import json

import pytest
from fakeredis import FakeAsyncRedis
from fastapi.testclient import TestClient

from deepfake_backend.config import Settings
from deepfake_backend.main import create_app
from deepfake_backend.redis_store import JobStore
from fakes import auth_header

USER_A = "11111111-1111-1111-1111-111111111111"
USER_B = "22222222-2222-2222-2222-222222222222"


@pytest.fixture
def settings() -> Settings:
    return Settings(
        supabase_jwt_secret="job-auth-test-secret",
        user_db_enabled=True,
        check_first_enabled=False,
        database_url="",
    )


def _build_app(settings: Settings, store: JobStore) -> TestClient:
    app = create_app(settings)
    app.state.job_store = store
    return TestClient(app)


async def _seed_job(store: JobStore, job_id: str, *, user_id: str, status: str = "completed") -> None:
    await store._r.hset(
        f"df:job:{job_id}",
        mapping={
            "job_id": job_id,
            "status": status,
            "user_id": user_id,
            "video_id": "video-1",
            "scan_id": "scan-1",
            "batch_index": "1",
            "error": "",
            "agent_response": json.dumps({"status": "ok", "confidence": 90}),
        },
    )


def test_get_job_requires_auth_when_user_db_enabled(settings: Settings) -> None:
    r = FakeAsyncRedis(decode_responses=True)
    store = JobStore(r, settings)
    asyncio.run(_seed_job(store, "job-1", user_id=USER_A))
    client = _build_app(settings, store)

    response = client.get("/v1/jobs/job-1")

    assert response.status_code == 401


def test_get_job_404s_on_ownership_mismatch(settings: Settings) -> None:
    r = FakeAsyncRedis(decode_responses=True)
    store = JobStore(r, settings)
    asyncio.run(_seed_job(store, "job-1", user_id=USER_A))
    client = _build_app(settings, store)

    response = client.get(
        "/v1/jobs/job-1",
        headers=auth_header(settings.supabase_jwt_secret, sub=USER_B),
    )

    assert response.status_code == 404


def test_get_job_returns_200_for_owner(settings: Settings) -> None:
    r = FakeAsyncRedis(decode_responses=True)
    store = JobStore(r, settings)
    asyncio.run(_seed_job(store, "job-1", user_id=USER_A))
    client = _build_app(settings, store)

    response = client.get(
        "/v1/jobs/job-1",
        headers=auth_header(settings.supabase_jwt_secret, sub=USER_A),
    )

    assert response.status_code == 200
    assert response.json()["agent_response"] == {"status": "ok", "confidence": 90}


def test_stream_job_requires_auth_when_user_db_enabled(settings: Settings) -> None:
    r = FakeAsyncRedis(decode_responses=True)
    store = JobStore(r, settings)
    asyncio.run(_seed_job(store, "job-1", user_id=USER_A))
    client = _build_app(settings, store)

    response = client.get("/v1/jobs/job-1/stream")

    assert response.status_code == 401


def test_stream_job_404s_on_ownership_mismatch(settings: Settings) -> None:
    r = FakeAsyncRedis(decode_responses=True)
    store = JobStore(r, settings)
    asyncio.run(_seed_job(store, "job-1", user_id=USER_A))
    client = _build_app(settings, store)

    response = client.get(
        "/v1/jobs/job-1/stream",
        headers=auth_header(settings.supabase_jwt_secret, sub=USER_B),
    )

    assert response.status_code == 404


def test_stream_job_returns_done_for_owner(settings: Settings) -> None:
    r = FakeAsyncRedis(decode_responses=True)
    store = JobStore(r, settings)
    asyncio.run(_seed_job(store, "job-1", user_id=USER_A))
    client = _build_app(settings, store)

    with client.stream(
        "GET",
        "/v1/jobs/job-1/stream",
        headers=auth_header(settings.supabase_jwt_secret, sub=USER_A),
    ) as response:
        assert response.status_code == 200
        body = response.read().decode()

    assert "event: done" in body


def test_get_job_anonymous_mode_returns_200_with_no_token() -> None:
    anon_settings = Settings(user_db_enabled=False)
    r = FakeAsyncRedis(decode_responses=True)
    store = JobStore(r, anon_settings)
    asyncio.run(_seed_job(store, "job-1", user_id="user-1"))
    client = _build_app(anon_settings, store)

    response = client.get("/v1/jobs/job-1")

    assert response.status_code == 200


def test_stream_job_anonymous_mode_works_with_no_token() -> None:
    anon_settings = Settings(user_db_enabled=False)
    r = FakeAsyncRedis(decode_responses=True)
    store = JobStore(r, anon_settings)
    asyncio.run(_seed_job(store, "job-1", user_id="user-1"))
    client = _build_app(anon_settings, store)

    with client.stream("GET", "/v1/jobs/job-1/stream") as response:
        assert response.status_code == 200
        body = response.read().decode()

    assert "event: done" in body


def test_stream_job_returns_429_past_cap(settings: Settings) -> None:
    capped_settings = settings.model_copy(update={"max_job_streams_per_user": 1})
    r = FakeAsyncRedis(decode_responses=True)
    store = JobStore(r, capped_settings)
    asyncio.run(_seed_job(store, "job-1", user_id=USER_A, status="running"))

    async def _occupy() -> None:
        assert await store.acquire_job_stream_slot(USER_A, 1) is True

    asyncio.run(_occupy())

    client = _build_app(capped_settings, store)
    response = client.get(
        "/v1/jobs/job-1/stream",
        headers=auth_header(capped_settings.supabase_jwt_secret, sub=USER_A),
    )

    assert response.status_code == 429


def test_stream_job_releases_slot_on_abrupt_disconnect(settings: Settings) -> None:
    r = FakeAsyncRedis(decode_responses=True)
    store = JobStore(r, settings)
    asyncio.run(_seed_job(store, "job-1", user_id=USER_A, status="running"))
    client = _build_app(settings, store)

    with client.stream(
        "GET",
        "/v1/jobs/job-1/stream",
        headers=auth_header(settings.supabase_jwt_secret, sub=USER_A),
    ) as response:
        assert response.status_code == 200
        # Consume one chunk like a client that connected then vanished mid-stream.
        next(response.iter_lines())

    from deepfake_backend.redis_store import _job_stream_count_key

    assert asyncio.run(r.get(_job_stream_count_key(USER_A))) is None
