from __future__ import annotations

import json
from unittest.mock import AsyncMock

import pytest
from fakeredis import FakeAsyncRedis

from deepfake_backend.config import Settings
from deepfake_backend.job_runner import process_job
from deepfake_backend.redis_store import KEY_RPD_DAY, JobStore
from datetime import UTC, datetime


def _today_rpd_key() -> str:
    return KEY_RPD_DAY.format(day=datetime.now(tz=UTC).strftime("%Y-%m-%d"))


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


async def _queued_job(store: JobStore, job_id: str, *, frames: list[dict] | None = None) -> None:
    await store._r.hset(
        f"df:job:{job_id}",
        mapping={
            "job_id": job_id,
            "status": "queued",
            "video_id": "video-1",
            "scan_id": "scan-1",
            "batch_index": "0",
            "agent_payload": json.dumps({"frames": frames or []}),
        },
    )


class _FakeResponse:
    def __init__(self, status_code: int, body: dict | str) -> None:
        self.status_code = status_code
        self.text = body if isinstance(body, str) else json.dumps(body)


def _patch_agent_post(monkeypatch: pytest.MonkeyPatch, responses: list[_FakeResponse]) -> list[dict]:
    """Patch httpx.AsyncClient.post to return the given responses in order."""
    import deepfake_backend.job_runner as job_runner

    calls: list[dict] = []

    class _Client:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return None

        async def post(self, path, **kwargs):
            calls.append(kwargs)
            return responses.pop(0)

    monkeypatch.setattr(job_runner.httpx, "AsyncClient", lambda *a, **k: _Client())
    monkeypatch.setattr("deepfake_backend.redis_store.delete_objects_by_keys", lambda *_a, **_k: None)
    return calls


@pytest.mark.asyncio
async def test_quota_not_leaked_on_downstream_failure_retry(
    settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A downstream agent failure (network exception) reverts the job to queued
    and must fully release the pre-call reservation, or a run of transient
    failures would exhaust the daily budget with zero real Gemini usage (#51)."""
    r = FakeAsyncRedis(decode_responses=True)
    store = JobStore(r, settings)
    await _queued_job(store, "job-1")

    import deepfake_backend.job_runner as job_runner

    async def _boom(*_a, **_k):
        raise ConnectionError("agent unreachable")

    class _Client:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return None

        post = staticmethod(_boom)

    monkeypatch.setattr(job_runner.httpx, "AsyncClient", lambda *a, **k: _Client())

    handled = await process_job(store, "job-1", agent_base_url=settings.agent_base_url, settings=settings)

    assert handled is False
    assert await r.hget("df:job:job-1", "status") == "queued"
    # The reservation try_acquire_gemini_quota() took must be fully released.
    assert await r.get(_today_rpd_key()) == "0"


@pytest.mark.asyncio
async def test_quota_not_leaked_across_multiple_retries(
    settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Repeated Pub/Sub redelivery of the same failing job must not accumulate
    counter growth beyond real usage: each acquire is paired with a release."""
    r = FakeAsyncRedis(decode_responses=True)
    store = JobStore(r, settings)

    import deepfake_backend.job_runner as job_runner

    async def _fail(*_a, **_k):
        raise TimeoutError("agent timed out")

    class _Client:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return None

        post = staticmethod(_fail)

    monkeypatch.setattr(job_runner.httpx, "AsyncClient", lambda *a, **k: _Client())

    for _ in range(5):
        await _queued_job(store, "job-retry")
        handled = await process_job(store, "job-retry", agent_base_url=settings.agent_base_url, settings=settings)
        assert handled is False

    assert await r.get(_today_rpd_key()) == "0"


@pytest.mark.asyncio
async def test_quota_released_when_claim_loses_race(
    settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    """If a redelivered/concurrent message loses the claim_job compare-and-set
    (another delivery already claimed the job between this call's get_job and
    claim_job), no agent call happens on this path -- the reservation this
    call's try_acquire_gemini_quota took must be released."""
    r = FakeAsyncRedis(decode_responses=True)
    store = JobStore(r, settings)
    await _queued_job(store, "job-1")
    monkeypatch.setattr(store, "claim_job", AsyncMock(return_value=False))

    handled = await process_job(store, "job-1", agent_base_url=settings.agent_base_url, settings=settings)

    assert handled is True
    assert await r.get(_today_rpd_key()) == "0"


@pytest.mark.asyncio
async def test_quota_reconciles_to_real_multi_call_count_on_success(
    settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The agent reports how many real Gemini calls one request actually made
    (model fallback + response-repair round trips); the daily counter must end
    up reflecting that real count, not a flat 1-per-job assumption (#51)."""
    r = FakeAsyncRedis(decode_responses=True)
    store = JobStore(r, settings)
    await _queued_job(store, "job-1")

    _patch_agent_post(
        monkeypatch,
        [_FakeResponse(200, {"status": "ok", "batch_verdict": "authentic", "gemini_call_count": 4})],
    )

    handled = await process_job(store, "job-1", agent_base_url=settings.agent_base_url, settings=settings)

    assert handled is True
    assert await r.hget("df:job:job-1", "status") == "completed"
    # try_acquire_gemini_quota reserved 1 up front; the agent's real usage of 4
    # calls must be reflected, i.e. reconciled up by 3 more.
    assert await r.get(_today_rpd_key()) == "4"


@pytest.mark.asyncio
async def test_quota_reconciles_down_when_agent_reports_single_call(
    settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The common case (no fallback, no repair) makes exactly one real call --
    the counter should settle at 1, matching the original reservation."""
    r = FakeAsyncRedis(decode_responses=True)
    store = JobStore(r, settings)
    await _queued_job(store, "job-1")

    _patch_agent_post(
        monkeypatch,
        [_FakeResponse(200, {"status": "ok", "batch_verdict": "authentic", "gemini_call_count": 1})],
    )

    handled = await process_job(store, "job-1", agent_base_url=settings.agent_base_url, settings=settings)

    assert handled is True
    assert await r.get(_today_rpd_key()) == "1"


@pytest.mark.asyncio
async def test_quota_reconciles_failed_agent_response_that_burned_real_calls(
    settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Even a job the agent ultimately fails on (e.g. exhausted its own model
    fallback retries) may have burned several real Gemini calls before failing;
    those must still count toward the daily budget even though the job retries."""
    r = FakeAsyncRedis(decode_responses=True)
    store = JobStore(r, settings)
    await _queued_job(store, "job-1")

    _patch_agent_post(
        monkeypatch,
        [
            _FakeResponse(
                500,
                {"status": "error", "error_code": "internal_error", "message": "boom", "gemini_call_count": 6},
            )
        ],
    )

    handled = await process_job(store, "job-1", agent_base_url=settings.agent_base_url, settings=settings)

    assert handled is False
    assert await r.hget("df:job:job-1", "status") == "queued"
    assert await r.get(_today_rpd_key()) == "6"


@pytest.mark.asyncio
async def test_quota_falls_back_to_reservation_when_count_missing(
    settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    """An older agent build or malformed body without gemini_call_count must
    not silently release quota that may correspond to a real call -- it should
    reconcile to a no-op (keep the original 1-call reservation)."""
    r = FakeAsyncRedis(decode_responses=True)
    store = JobStore(r, settings)
    await _queued_job(store, "job-1")

    _patch_agent_post(
        monkeypatch,
        [_FakeResponse(200, {"status": "ok", "batch_verdict": "authentic"})],
    )

    handled = await process_job(store, "job-1", agent_base_url=settings.agent_base_url, settings=settings)

    assert handled is True
    assert await r.get(_today_rpd_key()) == "1"
