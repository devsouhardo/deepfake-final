from __future__ import annotations

import asyncio

import pytest
import redis.asyncio as redis
from fakeredis import FakeAsyncRedis, FakeServer

from deepfake_backend.config import Settings
from deepfake_backend.redis_store import JobStore, _scan_progress_key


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


def _force_concurrent_reads(monkeypatch: pytest.MonkeyPatch, parties: int) -> None:
    """Force the first `parties` HGETALL calls process-wide to block until all
    of them have been issued, then release them together.

    This reproduces the worst case for a read-modify-write race: every writer
    reads the pre-update state before any of them writes. `Redis.hgetall` is
    the same bound function object on `Redis` and `Pipeline` (Pipeline
    subclasses Redis's command mixins), so patching it here intercepts both
    the old code's direct `self._r.hgetall(key)` and the new code's
    `pipe.hgetall(key)` inside a WATCH/MULTI block.

    Gating is a simple call counter, not "first call per client": a
    WATCH/MULTI retry issues a second HGETALL from the same pipeline object,
    and a post-assertion read issues one from a client that never raced at
    all — keying off identity would make one of those wait on a barrier whose
    other party never arrives. Capping by count means exactly the first
    `parties` calls rendezvous and everything after proceeds immediately.
    """
    barrier = asyncio.Barrier(parties)
    lock = asyncio.Lock()
    count = 0
    original_hgetall = redis.Redis.hgetall

    async def gated_hgetall(self: object, *args: object, **kwargs: object) -> object:
        nonlocal count
        result = await original_hgetall(self, *args, **kwargs)
        async with lock:
            should_wait = count < parties
            count += 1
        if should_wait:
            await barrier.wait()
        return result

    monkeypatch.setattr(redis.Redis, "hgetall", gated_hgetall)


@pytest.mark.asyncio
async def test_increment_scan_progress_atomic_across_two_job_store_instances(
    settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Two separate JobStore instances (simulating two Cloud Run instances)
    sharing one Redis both complete a batch for the same scan at once.

    Before the fix, `_increment_scan_progress` serialized updates with a
    per-process `asyncio.Lock`, which does not exist across two JobStore
    instances — this reproduces the lost update from #43 and fails on that
    code. After the fix (WATCH/MULTI compare-and-set), it passes.
    """
    server = FakeServer()
    r1 = FakeAsyncRedis(server=server, decode_responses=True)
    r2 = FakeAsyncRedis(server=server, decode_responses=True)
    store1 = JobStore(r1, settings)
    store2 = JobStore(r2, settings)

    key = _scan_progress_key("v1", "s1")
    await r1.hset(
        key,
        mapping={
            "completed_jobs": "0",
            "failed_jobs": "0",
            "total_jobs": "2",
            "verdict": "pending",
            "max_confidence": "0",
        },
    )

    _force_concurrent_reads(monkeypatch, parties=2)

    response1 = {"batch_verdict": "authentic", "confidence": 10, "suspicious_frame_numbers": [1, 2]}
    response2 = {"batch_verdict": "authentic", "confidence": 55, "suspicious_frame_numbers": [2, 3]}

    await asyncio.gather(
        store1._increment_scan_progress("v1", "s1", success=True, response=response1),
        store2._increment_scan_progress("v1", "s1", success=True, response=response2),
    )

    progress = await store1.get_scan_progress("v1", "s1")
    assert progress is not None
    assert progress["completed_jobs"] == 2
    assert progress["failed_jobs"] == 0
    # Higher of the two concurrent confidences wins.
    assert progress["max_confidence"] == 55
    # Union of both responses' suspicious frames survives.
    assert progress["suspicious_frame_numbers"] == [1, 2, 3]
    assert progress["verdict"] == "authentic"


@pytest.mark.asyncio
async def test_scan_reaches_terminal_verdict_under_concurrent_completions(
    settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    """N batches for one scan complete at once across several JobStore
    instances; the scan must always reach a terminal verdict, never stay
    stuck on 'pending' because a lost update kept completed+failed < total.
    """
    server = FakeServer()
    n = 5
    stores = [JobStore(FakeAsyncRedis(server=server, decode_responses=True), settings) for _ in range(n)]

    key = _scan_progress_key("v2", "s2")
    await stores[0]._r.hset(
        key,
        mapping={
            "completed_jobs": "0",
            "failed_jobs": "0",
            "total_jobs": str(n),
            "verdict": "pending",
            "max_confidence": "0",
        },
    )

    _force_concurrent_reads(monkeypatch, parties=n)

    responses = [{"batch_verdict": "authentic", "confidence": i, "suspicious_frame_numbers": []} for i in range(n)]

    await asyncio.gather(
        *(
            store._increment_scan_progress("v2", "s2", success=True, response=response)
            for store, response in zip(stores, responses, strict=True)
        )
    )

    progress = await stores[0].get_scan_progress("v2", "s2")
    assert progress is not None
    assert progress["completed_jobs"] == n
    assert progress["completed_jobs"] + progress["failed_jobs"] == progress["total_jobs"]
    assert progress["verdict"] != "pending"
    assert progress["verdict"] == "authentic"


def test_scan_progress_lock_attributes_removed(settings: Settings) -> None:
    """The per-process lock protected nothing across instances; it's gone,
    not just unused, so it can't be mistaken for real cross-instance safety.
    """
    store = JobStore(FakeAsyncRedis(decode_responses=True), settings)
    assert not hasattr(store, "_scan_lock")
    assert not hasattr(store, "_scan_progress_locks")
