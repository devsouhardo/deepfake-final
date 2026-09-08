"""#91: the Redis client must configure health-checking and bounded retry, and
that retry must transparently recover a stale/dropped connection on the /health
path -- without swallowing a genuine outage.

FakeAsyncRedis subclasses redis.asyncio.client.Redis directly and does not
override _send_command_parse_response (the method execute_command wraps in
conn.retry.call_with_retry), so patching that one method to fail on demand
exercises the *real* redis-py retry wiring configured by
_redis_resilience_kwargs/JobStore.connect -- not a hand-rolled substitute.
"""

from __future__ import annotations

import redis.asyncio as redis
from redis.asyncio.connection import ConnectionPool
from redis.asyncio.retry import Retry

import pytest
from fakeredis import FakeAsyncRedis, FakeServer
from fakeredis.aioredis import FakeAsyncRedisConnection
from fastapi.testclient import TestClient

from deepfake_backend.config import Settings
from deepfake_backend.main import create_app
from deepfake_backend.redis_store import JobStore, _redis_resilience_kwargs


@pytest.fixture
def settings() -> Settings:
    return Settings(
        backend_host="127.0.0.1",
        backend_port=8003,
        redis_url="redis://127.0.0.1:6399/0",  # never actually dialed in these tests
        redis_socket_connect_timeout=1.0,
        redis_socket_timeout=1.0,
        redis_health_check_interval=30,
        redis_retry_attempts=3,
        redis_max_connections=100,
        job_result_ttl_seconds=3600,
        gcs_bucket="b",
        agent_base_url="http://127.0.0.1:8002",
        gemini_rpd_limit=10_000,
        pubsub_project_id="test-project",
    )


def _build_app(settings: Settings, store: JobStore) -> TestClient:
    app = create_app(settings)
    app.state.job_store = store
    return TestClient(app)


def _fake_redis_with_resilience(settings: Settings) -> redis.Redis:
    """A FakeRedis client whose connections actually carry retry/retry_on_error.

    FakeAsyncRedis(**kwargs) silently drops `retry` and `retry_on_error`:
    fakeredis.aioredis.FakeRedisMixin.__init__ pre-builds its own ConnectionPool
    from a fixed allow-list of kwarg names that does not include either one, so
    passing them straight to FakeAsyncRedis(...) has no effect on the
    connections it hands out (verified directly: a patched command that always
    raises ConnectionError is *not* retried when constructed that way, only
    when the pool is built by hand as below). Building the ConnectionPool
    ourselves with fakeredis's own connection class -- and handing that pool to
    FakeRedis -- is the only way to get its connections to carry the same
    retry policy production's real redis.from_url client uses (see
    _redis_resilience_kwargs).

    health_check_interval is forced to 0 (disabled) independent of settings:
    fakeredis's fake connection cannot support it at all -- even a bare
    `FakeAsyncRedis(health_check_interval=30)` with no custom retry logic fails
    its very first command ("Bad response from PING health check"), because
    on_connect's CLIENT SETINFO handshake triggers check_health() before the
    fake connection can answer a PING the way redis-py's health check expects.
    That is a fakeredis/redis-py incompatibility unrelated to this issue's
    retry logic; health_check_interval's wiring is proven separately, against a
    real (never-dialed) redis.asyncio.Redis client, in
    test_connect_configures_health_check_and_bounded_retry above.
    """
    kwargs = _redis_resilience_kwargs(settings)
    kwargs["health_check_interval"] = 0
    server = FakeServer()
    pool = ConnectionPool(
        connection_class=FakeAsyncRedisConnection,
        server=server,
        connected=True,
        decode_responses=True,
        **kwargs,
    )
    return FakeAsyncRedis(connection_pool=pool)


@pytest.mark.asyncio
async def test_connect_configures_health_check_and_bounded_retry(settings: Settings) -> None:
    """JobStore.connect must wire up health_check_interval, retry_on_error
    (covering both ConnectionError and TimeoutError) and a bounded Retry policy,
    all settings-driven -- not the bare redis.from_url call with none of this
    that #91 found. redis.from_url is lazy (no socket opens here), so this never
    touches the network despite pointing at a port nothing is listening on.
    """
    store = await JobStore.connect(settings)
    try:
        kwargs = store._r.connection_pool.connection_kwargs
        assert kwargs["health_check_interval"] == settings.redis_health_check_interval
        assert kwargs["health_check_interval"] > 0

        assert redis.ConnectionError in kwargs["retry_on_error"]
        assert redis.TimeoutError in kwargs["retry_on_error"]

        retry = kwargs["retry"]
        assert isinstance(retry, Retry)
        assert retry._retries == settings.redis_retry_attempts
        assert settings.redis_retry_attempts > 0

        # max_connections is consumed by the pool itself, not threaded into the
        # per-connection kwargs dict.
        assert store._r.connection_pool.max_connections == settings.redis_max_connections
    finally:
        await store.close()


@pytest.mark.asyncio
async def test_health_recovers_from_simulated_stale_connection(
    settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Simulates Memorystore having silently dropped an idle pooled connection:
    the first command attempt raises ConnectionError, exactly what a dead socket
    looks like to redis-py. With retry configured (as JobStore.connect wires it
    up), /health must transparently recover on the same request rather than
    503ing -- today (pre-#91), with no retry_on_error/retry configured, this
    single failure was fatal.
    """
    r = _fake_redis_with_resilience(settings)
    store = JobStore(r, settings)

    original = redis.Redis._send_command_parse_response
    calls = {"n": 0}

    async def flaky(self: object, conn: object, *args: object, **kwargs: object) -> object:
        calls["n"] += 1
        if calls["n"] == 1:
            raise redis.ConnectionError("simulated stale connection: Memorystore dropped idle socket")
        return await original(self, conn, *args, **kwargs)

    monkeypatch.setattr(type(r), "_send_command_parse_response", flaky)

    client = _build_app(settings, store)
    response = client.get("/health")

    assert response.status_code == 200
    assert response.json()["status"] == "ok"
    # Prove recovery actually happened via retry, not a lucky first attempt.
    assert calls["n"] >= 2


@pytest.mark.asyncio
async def test_health_still_503s_when_redis_is_genuinely_down(
    settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Retry must not swallow a real outage: if every attempt fails (Redis is
    actually unreachable, not just one stale connection), /health must still
    503 -- Cloud Run should not keep routing traffic to a dead instance.
    """
    r = _fake_redis_with_resilience(settings)
    store = JobStore(r, settings)

    async def always_down(self: object, conn: object, *args: object, **kwargs: object) -> object:
        raise redis.ConnectionError("redis is actually unreachable")

    monkeypatch.setattr(type(r), "_send_command_parse_response", always_down)

    client = _build_app(settings, store)
    response = client.get("/health")

    assert response.status_code == 503
    body = response.json()
    assert body["status"] == "error"
    assert "redis" in body["detail"].lower()
