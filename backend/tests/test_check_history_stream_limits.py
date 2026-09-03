from __future__ import annotations

import asyncio

import pytest
from fakeredis import FakeAsyncRedis
from fastapi.testclient import TestClient

from deepfake_backend.auth import AuthUser
from deepfake_backend.config import Settings
from deepfake_backend.main import create_app
from deepfake_backend.redis_store import JobStore, _check_history_stream_count_key
from deepfake_backend.routes.account import stream_check_history_events
from fakes import FakeSessionsStore, auth_header


@pytest.fixture
def settings() -> Settings:
    return Settings(
        supabase_jwt_secret="events-test-jwt-secret",
        supabase_url="https://example.supabase.co",
        user_db_enabled=True,
        check_first_enabled=False,
        database_url="",
    )


@pytest.mark.asyncio
async def test_acquire_check_history_stream_slot_caps_concurrent_streams(settings: Settings) -> None:
    r = FakeAsyncRedis(decode_responses=True)
    store = JobStore(r, settings)

    assert await store.acquire_check_history_stream_slot("user-1", 2) is True
    assert await store.acquire_check_history_stream_slot("user-1", 2) is True
    # Third stream for the same user exceeds the cap.
    assert await store.acquire_check_history_stream_slot("user-1", 2) is False

    # The rejected attempt must not have left the counter incremented.
    assert await r.get(_check_history_stream_count_key("user-1")) == "2"


@pytest.mark.asyncio
async def test_release_check_history_stream_slot_frees_capacity(settings: Settings) -> None:
    r = FakeAsyncRedis(decode_responses=True)
    store = JobStore(r, settings)

    assert await store.acquire_check_history_stream_slot("user-1", 1) is True
    assert await store.acquire_check_history_stream_slot("user-1", 1) is False

    await store.release_check_history_stream_slot("user-1")

    assert await r.get(_check_history_stream_count_key("user-1")) is None
    assert await store.acquire_check_history_stream_slot("user-1", 1) is True


@pytest.mark.asyncio
async def test_iter_check_history_events_terminates_at_configured_deadline(settings: Settings) -> None:
    short_settings = settings.model_copy(update={"check_history_stream_seconds": 1})
    r = FakeAsyncRedis(decode_responses=True)
    store = JobStore(r, short_settings)

    loop = asyncio.get_event_loop()
    start = loop.time()

    kinds = []
    async for kind, _payload in store.iter_check_history_events("user-1"):
        kinds.append(kind)

    elapsed = loop.time() - start
    # Must return on its own, well before it would time out the test.
    assert elapsed < 5
    assert all(kind == "heartbeat" for kind in kinds)

    # The pubsub connection must be released, not left dangling.
    assert await r.pubsub_channels() == []


@pytest.mark.asyncio
async def test_iter_check_history_events_still_delivers_a_published_event(settings: Settings) -> None:
    long_settings = settings.model_copy(update={"check_history_stream_seconds": 5})
    r = FakeAsyncRedis(decode_responses=True)
    store = JobStore(r, long_settings)

    gen = store.iter_check_history_events("user-1")

    async def publish_soon() -> None:
        await asyncio.sleep(0.05)
        await store.publish_check_history_event("user-1", {"id": "abc"})

    publisher = asyncio.create_task(publish_soon())
    try:
        found = None
        for _ in range(200):
            kind, payload = await asyncio.wait_for(gen.__anext__(), timeout=5)
            if kind == "event":
                found = payload
                break
        assert found == {"id": "abc"}
    finally:
        await publisher
        await gen.aclose()


def test_stream_check_history_events_returns_429_past_cap(settings: Settings) -> None:
    capped_settings = settings.model_copy(update={"max_check_history_streams_per_user": 1})
    r = FakeAsyncRedis(decode_responses=True)
    store = JobStore(r, capped_settings)

    async def _occupy() -> None:
        assert await store.acquire_check_history_stream_slot("11111111-1111-1111-1111-111111111111", 1) is True

    asyncio.run(_occupy())

    app = create_app(capped_settings)
    app.state.job_store = store
    app.state.user_accounts_store = None
    app.state.user_video_checks_store = FakeSessionsStore(checks=[])
    app.state.check_first_store = None
    app.state.stripe_service = None

    client = TestClient(app)
    response = client.get(
        "/v1/me/checks/events",
        headers=auth_header(capped_settings.supabase_jwt_secret),
    )

    assert response.status_code == 429


@pytest.mark.asyncio
async def test_generate_releases_slot_on_abrupt_disconnect(settings: Settings) -> None:
    long_settings = settings.model_copy(update={"check_history_stream_seconds": 30})
    r = FakeAsyncRedis(decode_responses=True)
    store = JobStore(r, long_settings)

    user = AuthUser(user_id="user-1", email=None, phone=None, user_metadata={}, claims={})

    response = await stream_check_history_events(user=user, job_store=store, settings=long_settings)

    # Slot is taken as soon as the route accepts the connection.
    assert await r.get(_check_history_stream_count_key("user-1")) == "1"

    body_iterator = response.body_iterator
    # Consume the first chunk, like a client that connected and got one event...
    await body_iterator.__anext__()
    # ...then vanishes. Starlette closes the generator the same way on a real disconnect.
    await body_iterator.aclose()

    assert await r.get(_check_history_stream_count_key("user-1")) is None
    assert await r.pubsub_channels() == []
