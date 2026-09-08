"""#91: the daily Gemini quota counter must not race the UTC day boundary.

try_acquire_gemini_quota and adjust_gemini_quota used to each independently
compute "today" at call time. A job that reserves at 23:59:59 UTC and
reconciles at 00:00:01 UTC would decrement *tomorrow's* fresh counter instead
of releasing the reservation it actually took on the old day -- leaking the
reservation on the old day and (since adjust_gemini_quota was a bare INCRBY
with no floor) driving the new day's counter negative, granting free calls
above the daily budget.

These tests freeze/advance a fake `datetime` the same way
test_check_first_concurrency.py does (this repo has no freezegun dependency),
monkeypatching the `datetime` name imported into each module under test.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

import httpx
import pytest
from fakeredis import FakeAsyncRedis

import deepfake_backend.job_runner as job_runner
import deepfake_backend.redis_store as redis_store
from deepfake_backend.config import Settings
from deepfake_backend.job_runner import process_job
from deepfake_backend.redis_store import KEY_RPD_DAY, JobStore

DAY_BEFORE = "2026-01-05"
DAY_AFTER = "2026-01-06"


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
async def test_reservation_and_reconciliation_share_the_reservations_day_key(
    settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Reserve with a frozen clock at 23:59:59 UTC, then let the clock roll over
    to 00:00:01 UTC the next day before reconciling. The reconciliation must
    still land on the *reservation's* day key (threaded through explicitly),
    and the new day's counter -- untouched by this reservation -- must stay
    absent/zero rather than being created or decremented by the reconcile.
    """
    r = FakeAsyncRedis(decode_responses=True)
    store = JobStore(r, settings)

    frozen = datetime(2026, 1, 5, 23, 59, 59, tzinfo=UTC)

    class _FixedDatetime(datetime):
        @classmethod
        def now(cls, tz: Any = None) -> datetime:
            return frozen

    monkeypatch.setattr(redis_store, "datetime", _FixedDatetime)

    day_at_reservation = _FixedDatetime.now(tz=UTC).strftime("%Y-%m-%d")
    assert day_at_reservation == DAY_BEFORE

    reserved = await store.try_acquire_gemini_quota(day_at_reservation)
    assert reserved is True
    assert await r.get(KEY_RPD_DAY.format(day=DAY_BEFORE)) == "1"

    # Clock crosses the UTC day boundary before this job's reconciliation runs
    # (e.g. a slow agent call straddling midnight). A caller that recomputed
    # "today" here would hit DAY_AFTER instead of the day it actually reserved.
    frozen = datetime(2026, 1, 6, 0, 0, 1, tzinfo=UTC)

    await store.adjust_gemini_quota(-1, day_at_reservation)

    assert await r.get(KEY_RPD_DAY.format(day=DAY_BEFORE)) == "0"
    assert await r.get(KEY_RPD_DAY.format(day=DAY_AFTER)) is None


@pytest.mark.asyncio
async def test_process_job_captures_quota_day_once_and_reuses_it(
    settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    """End-to-end through job_runner.process_job: the day key must be read from
    the wall clock exactly once (at reservation), not recomputed at every
    adjust_gemini_quota call site. A second read of the clock here raises,
    which would fail this test if a future change reintroduced independent
    recomputation.
    """
    call_count = {"n": 0}
    frozen = datetime(2026, 1, 5, 23, 59, 59, tzinfo=UTC)

    class _CallOnceDatetime(datetime):
        @classmethod
        def now(cls, tz: Any = None) -> datetime:
            call_count["n"] += 1
            if call_count["n"] > 1:
                raise AssertionError(
                    "job_runner must capture the quota day exactly once, at "
                    "reservation time, and thread it through -- not recompute "
                    "it at each adjust_gemini_quota call (#91)"
                )
            return frozen

    monkeypatch.setattr(job_runner, "datetime", _CallOnceDatetime)

    r = FakeAsyncRedis(decode_responses=True)
    store = JobStore(r, settings)
    await store._r.hset(
        "df:job:job-1",
        mapping={
            "job_id": "job-1",
            "status": "queued",
            "video_id": "video-1",
            "scan_id": "scan-1",
            "batch_index": "0",
            "agent_payload": "{\"frames\": []}",
        },
    )

    class _Resp:
        status_code = 200
        text = '{"status": "ok", "batch_verdict": "authentic", "gemini_call_count": 1}'

    # #90: process_job now posts through a shared, process-wide httpx.AsyncClient
    # rather than constructing (and entering/exiting) a fresh one per call, so
    # this patches the .post *method* on the real class -- unaffected by
    # whether the underlying instance is fresh or cached.
    async def fake_post(self: httpx.AsyncClient, path: str, **kwargs: object) -> _Resp:
        return _Resp()

    monkeypatch.setattr(httpx.AsyncClient, "post", fake_post)
    monkeypatch.setattr("deepfake_backend.redis_store.delete_objects_by_keys", lambda *_a, **_k: None)

    handled = await process_job(store, "job-1", agent_base_url=settings.agent_base_url, settings=settings)

    assert handled is True
    assert call_count["n"] == 1
    # The whole reservation+reconciliation round trip must land on the day
    # captured at reservation, not "today" per any later clock read.
    assert await r.get(KEY_RPD_DAY.format(day=DAY_BEFORE)) == "1"
    assert await r.get(KEY_RPD_DAY.format(day=DAY_AFTER)) is None


@pytest.mark.asyncio
async def test_adjust_gemini_quota_floors_at_zero(settings: Settings) -> None:
    """A reconciliation whose negative delta exceeds the counter's current
    value must clamp at zero, never go negative -- a negative counter would
    grant free calls above the daily budget once real usage catches back up.
    """
    r = FakeAsyncRedis(decode_responses=True)
    store = JobStore(r, settings)
    day = "2026-01-05"
    key = KEY_RPD_DAY.format(day=day)

    await store.try_acquire_gemini_quota(day)  # counter is now 1
    await store.adjust_gemini_quota(-10, day)  # far more negative than current value

    assert await r.get(key) == "0"


@pytest.mark.asyncio
async def test_adjust_gemini_quota_never_goes_negative_across_repeated_reconciliations(
    settings: Settings,
) -> None:
    """Simulates duplicate/overlapping reconciliations for the same day (e.g. a
    redelivered message whose earlier attempt's release already landed): the
    running total must never dip below zero at any point, not just at the end.
    """
    r = FakeAsyncRedis(decode_responses=True)
    store = JobStore(r, settings)
    day = "2026-01-05"
    key = KEY_RPD_DAY.format(day=day)

    await store.try_acquire_gemini_quota(day)  # counter is now 1

    for _ in range(5):
        await store.adjust_gemini_quota(-1, day)
        current = await r.get(key)
        assert current is not None
        assert int(current) >= 0

    assert await r.get(key) == "0"
