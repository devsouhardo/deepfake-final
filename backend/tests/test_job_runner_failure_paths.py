from __future__ import annotations

import json
from datetime import UTC, datetime
from unittest.mock import AsyncMock

import httpx
import pytest
from fakeredis import FakeAsyncRedis

from deepfake_backend.config import Settings
from deepfake_backend.job_runner import process_job
from deepfake_backend.redis_store import KEY_RPD_DAY, JobStore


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


async def _queued_job(store: JobStore, job_id: str, *, agent_payload: str | None = "") -> None:
    mapping = {
        "job_id": job_id,
        "status": "queued",
        "video_id": "video-1",
        "scan_id": "scan-1",
        "batch_index": "0",
    }
    if agent_payload is not None:
        mapping["agent_payload"] = agent_payload
    await store._r.hset(f"df:job:{job_id}", mapping=mapping)


class _FakeResponse:
    def __init__(self, status_code: int, body: str) -> None:
        self.status_code = status_code
        self.text = body


def _patch_agent_post(monkeypatch: pytest.MonkeyPatch, responses: list[_FakeResponse]) -> list[dict]:
    """Patch httpx.AsyncClient.post to return the given responses in order,
    recording every call so a test can assert the agent was hit exactly once.

    #90: process_job now posts through a shared, process-wide httpx.AsyncClient
    rather than constructing (and entering/exiting) a fresh one per call, so
    this patches the .post *method* on the real class -- unaffected by whether
    the underlying instance is fresh or cached."""
    calls: list[dict] = []

    async def fake_post(self: httpx.AsyncClient, path: str, **kwargs: object) -> _FakeResponse:
        calls.append(kwargs)
        return responses.pop(0)

    monkeypatch.setattr(httpx.AsyncClient, "post", fake_post)
    return calls


@pytest.mark.asyncio
async def test_non_json_agent_body_fails_job_and_redelivery_is_noop(
    settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A 200 with a body that never parses as JSON means the agent already made
    its real Gemini call(s) -- the job must end 'failed' (surfacing immediately),
    never 'running', and never 'queued' (queued would make Pub/Sub redeliver and
    call the agent a second time for the same frames)."""
    r = FakeAsyncRedis(decode_responses=True)
    store = JobStore(r, settings)
    await _queued_job(store, "job-1", agent_payload=json.dumps({"frames": []}))

    calls = _patch_agent_post(monkeypatch, [_FakeResponse(200, "not json")])

    handled = await process_job(store, "job-1", agent_base_url=settings.agent_base_url, settings=settings)

    assert handled is True
    status = await r.hget("df:job:job-1", "status")
    assert status == "failed"
    assert status != "running"
    # The 1-call reservation already accounts for the real call the agent made;
    # a body that can't be inspected for gemini_call_count must not inflate it.
    assert await r.get(_today_rpd_key()) == "1"

    # Simulate Pub/Sub redelivering the same message id: must be a clean no-op,
    # not a second agent call.
    handled_again = await process_job(store, "job-1", agent_base_url=settings.agent_base_url, settings=settings)
    assert handled_again is True
    assert len(calls) == 1
    assert await r.get(_today_rpd_key()) == "1"


@pytest.mark.asyncio
async def test_completion_failure_after_agent_success_fails_job_not_requeue(
    settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    """If mark_job_completed raises after a real 200 agent response, the job
    must NOT be reverted to 'queued': the agent already ran for these frames,
    so a revert would make redelivery call it a second time at full Gemini
    cost. It must end 'failed' instead, and redelivery must be a no-op that
    never calls the agent again."""
    r = FakeAsyncRedis(decode_responses=True)
    store = JobStore(r, settings)
    await _queued_job(store, "job-1", agent_payload=json.dumps({"frames": []}))

    calls = _patch_agent_post(
        monkeypatch,
        [_FakeResponse(200, json.dumps({"status": "ok", "batch_verdict": "authentic", "gemini_call_count": 1}))],
    )
    monkeypatch.setattr(store, "mark_job_completed", AsyncMock(side_effect=ConnectionError("redis blip")))

    handled = await process_job(store, "job-1", agent_base_url=settings.agent_base_url, settings=settings)

    assert handled is True
    status = await r.hget("df:job:job-1", "status")
    assert status == "failed"
    assert status != "running"
    assert status != "queued"
    assert await r.get(_today_rpd_key()) == "1"

    # Prove against the quota counter: redelivery of the same job id must not
    # produce a second agent call.
    handled_again = await process_job(store, "job-1", agent_base_url=settings.agent_base_url, settings=settings)
    assert handled_again is True
    assert len(calls) == 1
    assert await r.get(_today_rpd_key()) == "1"


@pytest.mark.asyncio
async def test_gemini_call_count_accumulates_across_a_failed_then_successful_attempt(
    settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    """#111: the Redis quota counter already reconciles real Gemini calls correctly
    on every outcome (see the other tests in this file), but the job's own record
    used to only ever reflect the *last* attempt's agent_response.gemini_call_count
    -- calls burned by an earlier failed/redelivered attempt were invisible via
    GET /v1/jobs/{id}, only recoverable from the agent's own Cloud Run logs.
    total_gemini_call_count must accumulate across every attempt, not just the
    final one."""
    r = FakeAsyncRedis(decode_responses=True)
    store = JobStore(r, settings)
    await _queued_job(store, "job-1", agent_payload=json.dumps({"frames": []}))

    # First attempt: a non-200 that still reports 2 real Gemini calls burned
    # before failing (e.g. exhausting model/fallback retries) -- job_runner
    # already reconciles this into the quota counter; it must also accumulate
    # into the job's own total.
    responses = [_FakeResponse(500, json.dumps({"gemini_call_count": 2}))]
    _patch_agent_post(monkeypatch, responses)
    handled = await process_job(store, "job-1", agent_base_url=settings.agent_base_url, settings=settings)
    assert handled is False
    status = await r.hget("df:job:job-1", "status")
    assert status == "queued"
    assert await r.hget("df:job:job-1", "total_gemini_call_count") == "2"

    # Second attempt (simulating Pub/Sub redelivery): succeeds with 1 more real call.
    responses.append(
        _FakeResponse(200, json.dumps({"status": "ok", "batch_verdict": "authentic", "gemini_call_count": 1}))
    )
    handled_again = await process_job(store, "job-1", agent_base_url=settings.agent_base_url, settings=settings)
    assert handled_again is True
    status = await r.hget("df:job:job-1", "status")
    assert status == "completed"

    # The total must be the SUM across both attempts (2 + 1 = 3), not just the
    # last successful attempt's count (1) that agent_response alone would show.
    assert await r.hget("df:job:job-1", "total_gemini_call_count") == "3"
    agent_response = json.loads(await r.hget("df:job:job-1", "agent_response"))
    assert agent_response["gemini_call_count"] == 1


@pytest.mark.asyncio
async def test_gemini_call_count_stays_zero_when_no_real_agent_call_happens(
    settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A job that never reaches the agent (poison payload here; the claim-race
    and network-failure paths are the same code shape) must report 0, never
    negative and never fabricated."""
    r = FakeAsyncRedis(decode_responses=True)
    store = JobStore(r, settings)
    await _queued_job(store, "job-1", agent_payload=None)

    _patch_agent_post(monkeypatch, [])

    await process_job(store, "job-1", agent_base_url=settings.agent_base_url, settings=settings)

    assert await r.hget("df:job:job-1", "total_gemini_call_count") in (None, "0")


@pytest.mark.asyncio
async def test_missing_agent_payload_fails_job_without_calling_agent(
    settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A job hash missing agent_payload (or holding unparsable JSON) is poison
    data that will never succeed on retry -- it must end 'failed' immediately
    rather than 500ing and leaving the job at 'running', and it must not call
    the agent at all (no real call was ever made, so quota is fully released)."""
    r = FakeAsyncRedis(decode_responses=True)
    store = JobStore(r, settings)
    await _queued_job(store, "job-1", agent_payload=None)

    calls = _patch_agent_post(monkeypatch, [])

    handled = await process_job(store, "job-1", agent_base_url=settings.agent_base_url, settings=settings)

    assert handled is True
    status = await r.hget("df:job:job-1", "status")
    assert status == "failed"
    assert status != "running"
    assert len(calls) == 0
    # No real agent call happened, so the pre-call reservation must be fully released.
    assert await r.get(_today_rpd_key()) == "0"
