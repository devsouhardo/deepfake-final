from __future__ import annotations

import base64
import json
from unittest.mock import AsyncMock, MagicMock

import httpx
import pytest
from fakeredis import FakeAsyncRedis
from fastapi.testclient import TestClient

from deepfake_backend import pubsub_client
from deepfake_backend.config import Settings
from deepfake_backend.main import create_app, get_settings
from deepfake_backend.redis_store import JobStore

PUSH_AUDIENCE = "https://backend.example.test/v1/jobs/push"
DEAD_LETTER_AUDIENCE = "https://backend.example.test/v1/jobs/push/dead-letter"
PUSH_SERVICE_ACCOUNT = "pubsub-invoker@odin-deepfake.iam.gserviceaccount.com"


@pytest.fixture
def push_settings() -> Settings:
    return Settings(
        redis_url="redis://fake",
        gcs_bucket="frames",
        agent_base_url="http://127.0.0.1:8002",
        pubsub_project_id="odin-deepfake",
        pubsub_push_audience=PUSH_AUDIENCE,
        pubsub_push_dead_letter_audience=DEAD_LETTER_AUDIENCE,
        pubsub_push_service_account=PUSH_SERVICE_ACCOUNT,
    )


def _envelope(job_id: str) -> dict:
    return {"message": {"data": base64.b64encode(job_id.encode()).decode(), "messageId": "m1"}}


def _client(push_settings: Settings, store: JobStore) -> TestClient:
    app = create_app(push_settings)
    app.state.job_store = store
    app.dependency_overrides[get_settings] = lambda: push_settings
    return TestClient(app)


def _fake_verify_ok(_token: str, _request: object, audience: str) -> dict:
    assert audience == PUSH_AUDIENCE
    return {"email": PUSH_SERVICE_ACCOUNT, "email_verified": True}


def _fake_verify_matching_audience(token: str, _request: object, audience: str) -> dict:
    """Mirrors real verify_oauth2_token: a token minted for one audience fails
    against any other. `token` is `f"token-for:{minted_audience}"`."""
    if token != f"token-for:{audience}":
        raise ValueError("Token has wrong audience")
    return {"email": PUSH_SERVICE_ACCOUNT, "email_verified": True}


async def _queued_store(push_settings: Settings, job_id: str = "job-1") -> JobStore:
    r = FakeAsyncRedis(decode_responses=True)
    store = JobStore(r, push_settings)
    await r.hset(
        f"df:job:{job_id}",
        mapping={
            "job_id": job_id,
            "user_id": "user-1",
            "video_id": "video-1",
            "scan_id": "scan-1",
            "batch_index": "0",
            "status": "queued",
            "agent_payload": json.dumps({"frames": [{"object_key": "k1"}]}),
            "error": "",
            "agent_response": "",
        },
    )
    return store


@pytest.mark.asyncio
async def test_push_happy_path_runs_job_and_acks(
    monkeypatch: pytest.MonkeyPatch, push_settings: Settings
) -> None:
    monkeypatch.setattr(pubsub_client.google_id_token, "verify_oauth2_token", _fake_verify_ok)
    monkeypatch.setattr("deepfake_backend.redis_store.delete_objects_by_keys", lambda *_a, **_k: None)

    agent_body = {"batch_verdict": "authentic", "confidence": 10, "status": "ok"}
    calls: list[str] = []

    async def fake_post(self, path: str, **kwargs: object) -> MagicMock:
        calls.append(path)
        resp = MagicMock()
        resp.status_code = 200
        resp.text = json.dumps(agent_body)
        return resp

    monkeypatch.setattr(httpx.AsyncClient, "post", fake_post)

    store = await _queued_store(push_settings)
    client = _client(push_settings, store)

    response = client.post(
        "/v1/jobs/push",
        headers={"Authorization": "Bearer valid-token"},
        json=_envelope("job-1"),
    )

    assert response.status_code == 204
    assert calls == ["/v1/analyze/batch/s3"]
    data = await store.get_job("job-1")
    assert data["status"] == "completed"


def test_push_rejects_missing_authorization(push_settings: Settings) -> None:
    store = MagicMock()
    client = _client(push_settings, store)

    response = client.post("/v1/jobs/push", json=_envelope("job-1"))

    assert response.status_code == 401


def test_push_rejects_invalid_token(monkeypatch: pytest.MonkeyPatch, push_settings: Settings) -> None:
    def _fake_verify_fail(_token: str, _request: object, audience: str) -> dict:
        raise ValueError("bad token")

    monkeypatch.setattr(pubsub_client.google_id_token, "verify_oauth2_token", _fake_verify_fail)
    store = MagicMock()
    client = _client(push_settings, store)

    response = client.post(
        "/v1/jobs/push",
        headers={"Authorization": "Bearer forged-token"},
        json=_envelope("job-1"),
    )

    assert response.status_code == 401


def test_push_rejects_wrong_principal(monkeypatch: pytest.MonkeyPatch, push_settings: Settings) -> None:
    def _fake_verify_other(_token: str, _request: object, audience: str) -> dict:
        return {"email": "someone-else@example.com", "email_verified": True}

    monkeypatch.setattr(pubsub_client.google_id_token, "verify_oauth2_token", _fake_verify_other)
    store = MagicMock()
    client = _client(push_settings, store)

    response = client.post(
        "/v1/jobs/push",
        headers={"Authorization": "Bearer someone-elses-token"},
        json=_envelope("job-1"),
    )

    assert response.status_code == 401


def test_push_not_configured_without_audience_and_service_account() -> None:
    settings = Settings(redis_url="redis://fake", gcs_bucket="frames")
    store = MagicMock()
    client = _client(settings, store)

    response = client.post(
        "/v1/jobs/push",
        headers={"Authorization": "Bearer whatever"},
        json=_envelope("job-1"),
    )

    assert response.status_code == 503


@pytest.mark.asyncio
async def test_redelivery_of_completed_job_is_idempotent(
    monkeypatch: pytest.MonkeyPatch, push_settings: Settings
) -> None:
    """A redelivered Pub/Sub message for an already-completed job must not
    call the agent again (double Gemini charge) or touch scan progress twice."""
    monkeypatch.setattr(pubsub_client.google_id_token, "verify_oauth2_token", _fake_verify_ok)
    monkeypatch.setattr("deepfake_backend.redis_store.delete_objects_by_keys", lambda *_a, **_k: None)

    agent_body = {"batch_verdict": "authentic", "confidence": 10, "status": "ok"}
    call_count = {"n": 0}

    async def fake_post(self, path: str, **kwargs: object) -> MagicMock:
        call_count["n"] += 1
        resp = MagicMock()
        resp.status_code = 200
        resp.text = json.dumps(agent_body)
        return resp

    monkeypatch.setattr(httpx.AsyncClient, "post", fake_post)

    store = await _queued_store(push_settings)
    client = _client(push_settings, store)
    envelope = _envelope("job-1")
    headers = {"Authorization": "Bearer valid-token"}

    first = client.post("/v1/jobs/push", headers=headers, json=envelope)
    second = client.post("/v1/jobs/push", headers=headers, json=envelope)

    assert first.status_code == 204
    assert second.status_code == 204
    assert call_count["n"] == 1, "agent must only be called once across redeliveries"


@pytest.mark.asyncio
async def test_concurrent_delivery_only_claims_once(push_settings: Settings) -> None:
    """Two concurrent deliveries of the same queued job: only one may claim it."""
    store = await _queued_store(push_settings)

    first = await store.claim_job("job-1")
    second = await store.claim_job("job-1")

    assert first is True
    assert second is False


@pytest.mark.asyncio
async def test_dead_letter_route_marks_job_failed(
    monkeypatch: pytest.MonkeyPatch, push_settings: Settings
) -> None:
    monkeypatch.setattr(pubsub_client.google_id_token, "verify_oauth2_token", _fake_verify_matching_audience)
    store = await _queued_store(push_settings)
    client = _client(push_settings, store)

    response = client.post(
        "/v1/jobs/push/dead-letter",
        headers={"Authorization": f"Bearer token-for:{DEAD_LETTER_AUDIENCE}"},
        json=_envelope("job-1"),
    )

    assert response.status_code == 204
    data = await store.get_job("job-1")
    assert data["status"] == "failed"
    assert "dead-lettered" in data["error"]


@pytest.mark.asyncio
async def test_push_route_accepts_only_push_audience(
    monkeypatch: pytest.MonkeyPatch, push_settings: Settings
) -> None:
    monkeypatch.setattr(pubsub_client.google_id_token, "verify_oauth2_token", _fake_verify_matching_audience)
    monkeypatch.setattr("deepfake_backend.redis_store.delete_objects_by_keys", lambda *_a, **_k: None)

    agent_body = {"batch_verdict": "authentic", "confidence": 10, "status": "ok"}

    async def fake_post(self, path: str, **kwargs: object) -> MagicMock:
        resp = MagicMock()
        resp.status_code = 200
        resp.text = json.dumps(agent_body)
        return resp

    monkeypatch.setattr(httpx.AsyncClient, "post", fake_post)

    store = await _queued_store(push_settings)
    client = _client(push_settings, store)

    ok = client.post(
        "/v1/jobs/push",
        headers={"Authorization": f"Bearer token-for:{PUSH_AUDIENCE}"},
        json=_envelope("job-1"),
    )
    rejected = client.post(
        "/v1/jobs/push",
        headers={"Authorization": f"Bearer token-for:{DEAD_LETTER_AUDIENCE}"},
        json=_envelope("job-1"),
    )

    assert ok.status_code == 204
    assert rejected.status_code == 401


class _FakePublisherClient:
    instances: list["_FakePublisherClient"] = []

    def __init__(self) -> None:
        _FakePublisherClient.instances.append(self)

    def topic_path(self, project: str, topic: str) -> str:
        return f"projects/{project}/topics/{topic}"

    def publish(self, topic_path: str, data: bytes) -> MagicMock:
        future = MagicMock()
        future.result.return_value = "message-id"
        return future


@pytest.mark.asyncio
async def test_publisher_client_is_cached_across_publish_calls(
    monkeypatch: pytest.MonkeyPatch, push_settings: Settings
) -> None:
    """`_publisher_client()` must not open a new gRPC channel per published job."""
    pubsub_client._publisher_client.cache_clear()
    _FakePublisherClient.instances.clear()
    monkeypatch.setattr("google.cloud.pubsub_v1.PublisherClient", _FakePublisherClient)

    await pubsub_client.publish_job("job-a", push_settings)
    await pubsub_client.publish_job("job-b", push_settings)

    assert len(_FakePublisherClient.instances) == 1
    assert pubsub_client._publisher_client() is pubsub_client._publisher_client()


@pytest.mark.asyncio
async def test_dead_letter_route_accepts_only_dead_letter_audience(
    monkeypatch: pytest.MonkeyPatch, push_settings: Settings
) -> None:
    monkeypatch.setattr(pubsub_client.google_id_token, "verify_oauth2_token", _fake_verify_matching_audience)
    store = await _queued_store(push_settings)
    client = _client(push_settings, store)

    rejected = client.post(
        "/v1/jobs/push/dead-letter",
        headers={"Authorization": f"Bearer token-for:{PUSH_AUDIENCE}"},
        json=_envelope("job-1"),
    )
    ok = client.post(
        "/v1/jobs/push/dead-letter",
        headers={"Authorization": f"Bearer token-for:{DEAD_LETTER_AUDIENCE}"},
        json=_envelope("job-1"),
    )

    assert rejected.status_code == 401
    assert ok.status_code == 204
