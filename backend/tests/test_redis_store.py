from __future__ import annotations

import json
from unittest.mock import patch

import pytest
from fakeredis import FakeAsyncRedis

from deepfake_backend.config import Settings
from deepfake_backend.redis_store import _FAIR_DEQUEUE_LUA, JobStore


def _make_lua_eval_stub(r: FakeAsyncRedis):
    """Return an async callable that reimplements _FAIR_DEQUEUE_LUA in Python.

    fakeredis does not support EVAL, so tests patch r.eval with this stub to
    exercise fair_dequeue_job_id without a real Redis instance.
    """

    async def stub(script: str, numkeys: int, *args: str):
        assert script is _FAIR_DEQUEUE_LUA
        key_active, key_cursor = args[0], args[1]
        jobs_prefix, jobs_suffix = args[2], args[3]

        users = sorted(await r.smembers(key_active))
        if not users:
            return None
        cursor_raw = await r.get(key_cursor)
        cursor = int(cursor_raw) if cursor_raw is not None else 0
        n = len(users)
        for i in range(n):
            idx = (cursor + i) % n
            uid = users[idx]
            jobs_key = jobs_prefix + uid + jobs_suffix
            job_id = await r.lpop(jobs_key)
            if job_id:
                await r.set(key_cursor, str((idx + 1) % n))
                if await r.llen(jobs_key) == 0:
                    await r.srem(key_active, uid)
                return job_id
        await r.delete(key_cursor)
        return None

    return stub


@pytest.fixture
def settings() -> Settings:
    return Settings(
        backend_host="127.0.0.1",
        backend_port=8003,
        redis_url="redis://fake",
        redis_socket_connect_timeout=1.0,
        redis_socket_timeout=1.0,
        job_result_ttl_seconds=3600,
        supabase_s3_endpoint="http://localhost",
        supabase_s3_region="us-east-1",
        supabase_s3_bucket="b",
        supabase_s3_access_key_id="",
        supabase_s3_secret_access_key="",
        agent_base_url="http://127.0.0.1:8002",
        worker_concurrency=2,
        worker_poll_interval_ms=50,
        gemini_rpm_limit=100,
        gemini_tpm_limit=1_000_000,
        gemini_rpd_limit=10_000,
        gemini_estimated_tokens_per_job=100,
    )


@pytest.mark.asyncio
async def test_fair_dequeue_round_robin(settings: Settings) -> None:
    r = FakeAsyncRedis(decode_responses=True)
    store = JobStore(r, settings)

    async def enqueue(user: str, jid: str) -> None:
        await r.hset(
            f"df:job:{jid}",
            mapping={
                "job_id": jid,
                "user_id": user,
                "video_id": "v",
                "scan_id": "s",
                "batch_index": "0",
                "status": "queued",
                "agent_payload": "{}",
                "error": "",
                "agent_response": "",
            },
        )
        await r.rpush(f"df:user:{user}:jobs", jid)
        await r.sadd("df:users:active", user)

    await enqueue("alice", "j1")
    await enqueue("bob", "j2")
    await enqueue("alice", "j3")

    with patch.object(r, "eval", _make_lua_eval_stub(r)):
        a = await store.fair_dequeue_job_id()
        b = await store.fair_dequeue_job_id()
        c = await store.fair_dequeue_job_id()
    assert sorted([a, b, c]) == sorted(["j1", "j2", "j3"])


@pytest.mark.asyncio
async def test_try_acquire_rpm_limit(settings: Settings) -> None:
    r = FakeAsyncRedis(decode_responses=True)
    tight = settings.model_copy(update={"gemini_rpm_limit": 2, "gemini_estimated_tokens_per_job": 1})
    store = JobStore(r, tight)
    assert await store.try_acquire_gemini_quota() is True
    assert await store.try_acquire_gemini_quota() is True
    assert await store.try_acquire_gemini_quota() is False
