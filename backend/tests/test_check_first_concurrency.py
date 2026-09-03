"""Genuine-concurrency regression tests for #48.

These exercise real Postgres row locking, so they need an actual database —
unlike the rest of the suite (fakeredis, mocked stores). Point
TEST_DATABASE_URL at a scratch Postgres with migrations 001-003, 006, 007
applied (see the migrations/ directory; 004/005 are Supabase RLS/triggers
that don't apply outside Supabase, and 009 is an unrelated, not-yet-applied
partitioning migration) and a minimal `auth.users(id uuid primary key)`
stand-in for the FK target. Skipped entirely when that env var is unset, so
the rest of the suite is unaffected.
"""

from __future__ import annotations

import asyncio
import logging
import os
import time
import uuid
from datetime import UTC, date, datetime
from typing import Any

import asyncpg
import pytest

from deepfake_backend import check_start_service, user_accounts_store
from deepfake_backend.auth import AuthUser
from deepfake_backend.check_first_store import CheckFirstStore, sync_check_first_after_job
from deepfake_backend.check_start_service import execute_check_start
from deepfake_backend.config import Settings
from deepfake_backend.user_accounts_store import UserAccountsStore

TEST_DATABASE_URL = os.environ.get("TEST_DATABASE_URL")

pytestmark = pytest.mark.skipif(
    not TEST_DATABASE_URL,
    reason="TEST_DATABASE_URL not set; #48's concurrency tests need a real Postgres instance",
)


@pytest.fixture
async def pg_pool() -> Any:
    pool = await asyncpg.create_pool(TEST_DATABASE_URL, min_size=2, max_size=10)
    try:
        yield pool
    finally:
        await pool.close()


@pytest.fixture(autouse=True)
async def _clean_tables(pg_pool: asyncpg.Pool) -> Any:
    async with pg_pool.acquire() as conn:
        await conn.execute(
            "TRUNCATE public.user_video_checks, public.check_first, public.user_accounts, auth.users RESTART IDENTITY CASCADE"
        )
    yield


@pytest.fixture
def settings() -> Settings:
    return Settings(
        backend_host="127.0.0.1",
        backend_port=8003,
        gcs_bucket="b",
        agent_base_url="http://127.0.0.1:8002",
        phone_verification_required=False,
        check_first_enabled=True,
        user_db_enabled=True,
    )


def _manifest(*, batch_index: int, start: float, end: float, video_total_seconds: float = 60.0) -> dict[str, Any]:
    return {
        "metadata": {"batch_index": batch_index, "video_total_seconds": video_total_seconds},
        "frames": [
            {"sequence_id": batch_index * 100, "timestamp_seconds": start},
            {"sequence_id": batch_index * 100 + 1, "timestamp_seconds": end},
        ],
    }


async def _seed_ready_account(conn: asyncpg.Connection, user_id: str, *, videos_checked_today: int = 0) -> None:
    await conn.execute("INSERT INTO auth.users (id) VALUES ($1)", uuid.UUID(user_id))
    await conn.execute(
        """
        INSERT INTO public.user_accounts (
            user_id, onboarding_status, access_status, payment_status,
            trial_started_at, trial_ends_at, usage_date, videos_checked_today
        ) VALUES ($1, 'ready', 'trial', 'trialing', NOW(), NOW() + INTERVAL '7 days', CURRENT_DATE, $2)
        """,
        uuid.UUID(user_id),
        videos_checked_today,
    )


@pytest.mark.asyncio
async def test_upsert_from_batch_concurrent_new_video_keeps_both_batches(pg_pool: asyncpg.Pool) -> None:
    """Two batches for a video nobody has scanned before complete at once.

    Before the fix, `FOR UPDATE` on a `SELECT` that finds no row locks
    nothing, so both batches see `existing is None` and both INSERT; the
    loser's `ON CONFLICT DO NOTHING` silently discards its checked_ranges
    contribution. After the fix (INSERT-to-materialise, then
    `SELECT ... FOR UPDATE`, then UPDATE), both ranges survive.
    """
    store = CheckFirstStore(pg_pool)
    video_id = f"vid-{uuid.uuid4().hex[:8]}"

    manifest_a = _manifest(batch_index=0, start=0.0, end=9.0)
    manifest_b = _manifest(batch_index=1, start=20.0, end=29.0)
    response = {"batch_verdict": "authentic", "confidence": 40, "suspicious_frame_numbers": []}

    await asyncio.gather(
        store.upsert_from_batch(video_id=video_id, uid=None, manifest=manifest_a, agent_response=response),
        store.upsert_from_batch(video_id=video_id, uid=None, manifest=manifest_b, agent_response=response),
    )

    row = await store.get_by_video_uuid(f"youtube:{video_id}", increment_search=False)
    assert row is not None
    ranges = sorted(row["checked_ranges"], key=lambda r: r["start_seconds"])
    assert len(ranges) == 2, f"expected both batches' ranges to survive, got {ranges}"
    assert ranges[0]["start_seconds"] == 0.0
    assert ranges[1]["start_seconds"] == 20.0


@pytest.mark.asyncio
async def test_execute_check_start_concurrent_same_new_video_both_succeed(
    pg_pool: asyncpg.Pool, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Two users pressing check on the same brand-new video at once must not
    500. Before the fix, the loser's bare INSERT (no ON CONFLICT) raised
    UniqueViolationError, uncaught by routes/check.py, surfacing as a 500.
    """
    monkeypatch.setattr(check_start_service, "get_pool", lambda: pg_pool)
    video_uuid = f"youtube:vid-{uuid.uuid4().hex[:8]}"

    async with pg_pool.acquire() as conn:
        user_a = str(uuid.uuid4())
        user_b = str(uuid.uuid4())
        await _seed_ready_account(conn, user_a)
        await _seed_ready_account(conn, user_b)

    auth_a = AuthUser(user_id=user_a, email="a@example.com", phone=None, user_metadata={}, claims={})
    auth_b = AuthUser(user_id=user_b, email="b@example.com", phone=None, user_metadata={}, claims={})

    results = await asyncio.gather(
        execute_check_start(
            auth_user=auth_a,
            settings=settings,
            video_uuid=video_uuid,
            url="https://youtube.com/watch?v=x",
            platform_name="youtube",
            channel_id="ch",
            video_length_seconds=60.0,
            checked_from_second=0.0,
        ),
        execute_check_start(
            auth_user=auth_b,
            settings=settings,
            video_uuid=video_uuid,
            url="https://youtube.com/watch?v=x",
            platform_name="youtube",
            channel_id="ch",
            video_length_seconds=60.0,
            checked_from_second=0.0,
        ),
        return_exceptions=True,
    )

    for result in results:
        assert not isinstance(result, BaseException), f"execute_check_start raised: {result!r}"

    session_ids = {result[2] for result in results}  # type: ignore[index]
    assert len(session_ids) == 2, "both callers should get their own session"


@pytest.mark.asyncio
async def test_prepare_for_check_start_concurrent_same_new_video_no_error(pg_pool: asyncpg.Pool) -> None:
    """Same bare-insert race as execute_check_start, in the store-fallback
    path (`prepare_for_check_start`, used when the pool-based fast path is
    unavailable). Must not raise UniqueViolationError.
    """
    store = CheckFirstStore(pg_pool)
    video_uuid = f"youtube:vid-{uuid.uuid4().hex[:8]}"

    results = await asyncio.gather(
        store.prepare_for_check_start(
            video_uuid=video_uuid,
            url="https://youtube.com/watch?v=y",
            platform_name="youtube",
            channel_id="ch",
            video_length_seconds=60.0,
        ),
        store.prepare_for_check_start(
            video_uuid=video_uuid,
            url="https://youtube.com/watch?v=y",
            platform_name="youtube",
            channel_id="ch",
            video_length_seconds=60.0,
        ),
        return_exceptions=True,
    )

    for result in results:
        assert not isinstance(result, BaseException), f"prepare_for_check_start raised: {result!r}"
        assert result["video_uuid"] == video_uuid


@pytest.mark.asyncio
async def test_prepare_for_check_start_concurrent_new_video_counts_both_searches(
    pg_pool: asyncpg.Pool,
) -> None:
    """Two concurrent `prepare_for_check_start` calls for a video nobody has
    searched before must both land their search_count increment.

    Before the fix, both callers see no existing row, both INSERT with
    `search_count = 1`, and `ON CONFLICT (video_uuid) DO NOTHING` silently
    discards the loser's increment: search_count ends at 1 instead of 2.
    The atomic `INSERT ... ON CONFLICT DO UPDATE SET search_count =
    check_first.search_count + 1` closes that gap.
    """
    store = CheckFirstStore(pg_pool)
    video_uuid = f"youtube:vid-{uuid.uuid4().hex[:8]}"

    results = await asyncio.gather(
        store.prepare_for_check_start(
            video_uuid=video_uuid,
            url="https://youtube.com/watch?v=z",
            platform_name="youtube",
            channel_id="ch",
            video_length_seconds=60.0,
        ),
        store.prepare_for_check_start(
            video_uuid=video_uuid,
            url="https://youtube.com/watch?v=z",
            platform_name="youtube",
            channel_id="ch",
            video_length_seconds=60.0,
        ),
        return_exceptions=True,
    )

    for result in results:
        assert not isinstance(result, BaseException), f"prepare_for_check_start raised: {result!r}"

    row = await store.get_by_video_uuid(video_uuid, increment_search=False)
    assert row is not None
    assert row["search_count"] == 2, f"expected both concurrent searches to be counted, got {row['search_count']}"


@pytest.mark.asyncio
async def test_prepare_for_check_start_null_url_does_not_blank_existing_url(
    pg_pool: asyncpg.Pool,
) -> None:
    """A later call with url=None (e.g. a lookup-only path) must not wipe out
    a url recorded by an earlier call. The upsert's ON CONFLICT DO UPDATE
    COALESCEs against the existing row, matching the pre-rewrite UPDATE
    branch's COALESCE($3, url) semantics.
    """
    store = CheckFirstStore(pg_pool)
    video_uuid = f"youtube:vid-{uuid.uuid4().hex[:8]}"

    first = await store.prepare_for_check_start(
        video_uuid=video_uuid,
        url="https://youtube.com/watch?v=keep-me",
        platform_name="youtube",
        channel_id="ch",
        video_length_seconds=60.0,
    )
    assert first["url"] == "https://youtube.com/watch?v=keep-me"

    second = await store.prepare_for_check_start(
        video_uuid=video_uuid,
        url=None,
        platform_name=None,
        channel_id=None,
        video_length_seconds=None,
    )
    assert second["url"] == "https://youtube.com/watch?v=keep-me"
    assert second["platform_name"] == "youtube"
    assert second["channel_id"] == "ch"
    assert second["video_length_seconds"] == 60.0
    assert second["search_count"] == 2


@pytest.mark.asyncio
async def test_user_accounts_daily_reset_uses_utc_date_not_container_local_date(
    pg_pool: asyncpg.Pool, monkeypatch: pytest.MonkeyPatch
) -> None:
    """`UserAccountsStore._maybe_reset_daily` must key off UTC "today", not
    whatever date the container's local timezone happens to be showing —
    the same bug #48 fixed in check_start_service's copy of this logic, left
    open here because this class method wasn't named in that issue.

    Mirrors `test_daily_reset_uses_utc_date_not_container_local_date`: the
    account's usage_date is stale under UTC "today" (a new UTC day has
    started) but not stale under a container-local date that still reads
    the previous day. A `date.today()`-based bug would see the stale local
    date and skip the reset; the persisted `videos_checked_today` staying
    nonzero is directly observable here (unlike check_start_service, this
    store persists the reset unconditionally, not only in-memory before a
    gate check).
    """
    usage_date_seed = date(2026, 6, 14)
    utc_now = datetime(2026, 6, 15, 2, 0, tzinfo=UTC)  # a new day has started, in UTC
    local_today = date(2026, 6, 14)  # container's local wall clock: still "yesterday"

    class _FixedDatetime(datetime):
        @classmethod
        def now(cls, tz: Any = None) -> datetime:
            return utc_now if tz is not None else utc_now.replace(tzinfo=None)

    class _FixedDate(date):
        @classmethod
        def today(cls) -> date:
            return local_today

    monkeypatch.setattr(user_accounts_store, "datetime", _FixedDatetime)
    monkeypatch.setattr(user_accounts_store, "date", _FixedDate)

    # Also point the container's actual TZ away from UTC, so a regression
    # back to a local-time call (date.today() / datetime.now() without tz)
    # would be exercised against a real non-UTC offset, not just the mock.
    original_tz = os.environ.get("TZ")
    os.environ["TZ"] = "Pacific/Kiritimati"  # UTC+14
    time.tzset()

    try:
        user_id = str(uuid.uuid4())
        async with pg_pool.acquire() as conn:
            await conn.execute("INSERT INTO auth.users (id) VALUES ($1)", uuid.UUID(user_id))
            await conn.execute(
                """
                INSERT INTO public.user_accounts (
                    user_id, onboarding_status, access_status, payment_status,
                    trial_started_at, trial_ends_at, usage_date, videos_checked_today
                ) VALUES ($1, 'ready', 'trial', 'trialing', NOW(), NOW() + INTERVAL '7 days', $2, 5)
                """,
                uuid.UUID(user_id),
                usage_date_seed,
            )

        store = UserAccountsStore(pg_pool)
        account = await store.get_account(user_id)
        assert account is not None
        assert account["videos_checked_today"] == 0, (
            "reset should have fired based on UTC 'today' crossing usage_date, "
            f"got videos_checked_today={account['videos_checked_today']}"
        )
        assert account["usage_date"] == utc_now.date().isoformat()
    finally:
        if original_tz is None:
            os.environ.pop("TZ", None)
        else:
            os.environ["TZ"] = original_tz
        time.tzset()


@pytest.mark.asyncio
async def test_daily_reset_uses_utc_date_not_container_local_date(
    pg_pool: asyncpg.Pool, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    """`_maybe_reset_daily`'s caller must key off UTC midnight, not whatever
    date the container's local timezone happens to be showing.

    The account is seeded already *at* its daily limit, with a usage_date
    that is stale under UTC "today" (a new UTC day has started) but not
    stale under a container-local date that still reads the previous day
    (e.g. a timezone west of UTC late in the UTC day). Correct UTC-based
    reset logic zeroes the counter in-memory before the daily-limit gate
    runs, so the call succeeds. A `date.today()`-based bug sees the local
    date, concludes no day has turned over, and the gate raises on the
    stale at-limit counter — this is the part of the old code's behavior
    that's actually observable (the reset itself is only ever applied
    in-memory before the gate check; the persisted counter is untouched
    either way, so asserting on it can't tell the two paths apart).
    """
    monkeypatch.setattr(check_start_service, "get_pool", lambda: pg_pool)

    usage_date_seed = date(2026, 6, 14)
    utc_now = datetime(2026, 6, 15, 2, 0, tzinfo=UTC)  # a new day has started, in UTC
    local_today = date(2026, 6, 14)  # container's local wall clock: still "yesterday"

    class _FixedDatetime(datetime):
        @classmethod
        def now(cls, tz: Any = None) -> datetime:
            return utc_now if tz is not None else utc_now.replace(tzinfo=None)

    class _FixedDate(date):
        @classmethod
        def today(cls) -> date:
            return local_today

    monkeypatch.setattr(check_start_service, "datetime", _FixedDatetime)
    monkeypatch.setattr(check_start_service, "date", _FixedDate)

    user_id = str(uuid.uuid4())
    async with pg_pool.acquire() as conn:
        await conn.execute("INSERT INTO auth.users (id) VALUES ($1)", uuid.UUID(user_id))
        await conn.execute(
            """
            INSERT INTO public.user_accounts (
                user_id, onboarding_status, access_status, payment_status,
                trial_started_at, trial_ends_at, usage_date, videos_checked_today
            ) VALUES ($1, 'ready', 'trial', 'trialing', NOW(), NOW() + INTERVAL '7 days', $2, $3)
            """,
            uuid.UUID(user_id),
            usage_date_seed,
            settings.daily_limit_trial,  # already sitting at today's (pre-reset) limit
        )

    auth_user = AuthUser(user_id=user_id, email="c@example.com", phone=None, user_metadata={}, claims={})

    # Must not raise: per UTC, usage_date is from a prior day, so the daily
    # counter resets in-memory before the limit gate is checked.
    account, _check_first, _session_id = await execute_check_start(
        auth_user=auth_user,
        settings=settings,
        video_uuid=f"youtube:vid-{uuid.uuid4().hex[:8]}",
        url=None,
        platform_name=None,
        channel_id=None,
        video_length_seconds=None,
        checked_from_second=0.0,
    )
    assert account is not None


@pytest.mark.asyncio
async def test_sync_check_first_after_job_logs_error_with_job_id(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """A failure inside user-table sync must be logged with the job id, not
    swallowed by a bare `except Exception: return None`.
    """

    class _StubJobStore:
        async def get_job(self, job_id: str) -> dict[str, Any]:
            return {"video_id": "v1", "scan_id": "s1", "batch_index": "0", "user_id": "u1"}

        async def get_batch_manifest(self, video_id: str, scan_id: str, batch_index: int) -> dict[str, Any]:
            return _manifest(batch_index=batch_index, start=0.0, end=1.0)

    class _StubCheckFirstStore:
        async def upsert_from_batch(self, **kwargs: Any) -> dict[str, Any]:
            return {"video_uuid": "v1"}

    monkeypatch.setattr(
        "deepfake_backend.check_first_store.CheckFirstStore.from_settings",
        classmethod(lambda cls, settings=None: _StubCheckFirstStore()),
    )

    async def _boom(*args: Any, **kwargs: Any) -> None:
        raise RuntimeError("user sync exploded")

    monkeypatch.setattr("deepfake_backend.user_sync.sync_user_tables_after_job", _boom)

    with caplog.at_level(logging.ERROR):
        result = await sync_check_first_after_job(_StubJobStore(), "job-race-123")

    assert result is None
    assert "job-race-123" in caplog.text
    assert any(rec.levelno == logging.ERROR for rec in caplog.records)
