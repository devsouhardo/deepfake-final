"""Regression tests for #83: job results attach to the session that created them.

Real-Postgres tests, like #48's test_check_first_concurrency.py -- keying
find_latest_session on scan_id (rather than "latest non-failed row for
user+video") only matters once two real rows with real timestamps can
collide, which fakeredis/mocked stores can't reproduce. Skipped entirely
when TEST_DATABASE_URL is unset.
"""

from __future__ import annotations

import os
import uuid
from typing import Any

import asyncpg
import pytest

from deepfake_backend.user_accounts_store import UserAccountsStore
from deepfake_backend.user_sync import sync_user_tables_after_job
from deepfake_backend.user_video_checks_store import UserVideoChecksStore

TEST_DATABASE_URL = os.environ.get("TEST_DATABASE_URL")

pytestmark = pytest.mark.skipif(
    not TEST_DATABASE_URL,
    reason="TEST_DATABASE_URL not set; #83's session-binding tests need a real Postgres instance",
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


@pytest.fixture(autouse=True)
def _bind_stores_to_test_pool(pg_pool: asyncpg.Pool, monkeypatch: pytest.MonkeyPatch) -> None:
    """sync_user_tables_after_job builds its stores via from_settings(), which
    reaches for the global connection pool -- point that at the test pool
    instead of skipping the sync as a no-op (settings.user_db_enabled is
    irrelevant here; we want the real store classes, just wired to pg_pool).
    """
    monkeypatch.setattr(
        UserAccountsStore, "from_settings", classmethod(lambda cls, settings=None: UserAccountsStore(pg_pool))
    )
    monkeypatch.setattr(
        UserVideoChecksStore,
        "from_settings",
        classmethod(lambda cls, settings=None: UserVideoChecksStore(pg_pool)),
    )


async def _seed_ready_account(conn: asyncpg.Connection, user_id: str) -> None:
    await conn.execute("INSERT INTO auth.users (id) VALUES ($1)", uuid.UUID(user_id))
    await conn.execute(
        """
        INSERT INTO public.user_accounts (
            user_id, onboarding_status, access_status, payment_status,
            trial_started_at, trial_ends_at, usage_date, videos_checked_today
        ) VALUES ($1, 'ready', 'trial', 'trialing', NOW(), NOW() + INTERVAL '7 days', CURRENT_DATE, 0)
        """,
        uuid.UUID(user_id),
    )


async def _seed_check_first(conn: asyncpg.Connection, video_uuid: str) -> None:
    await conn.execute(
        """
        INSERT INTO public.check_first (video_uuid, analysis_status, search_count, first_checked_at, last_checked_at, last_searched_at)
        VALUES ($1, 'pending', 1, NOW(), NOW(), NOW())
        ON CONFLICT (video_uuid) DO NOTHING
        """,
        video_uuid,
    )


class _FakeJobStore:
    """Minimal job_store stand-in: returns canned job data, no-ops the rest."""

    def __init__(self, jobs: dict[str, dict[str, Any]]) -> None:
        self._jobs = jobs
        self.published: list[tuple[str, dict[str, Any]]] = []

    async def get_job(self, job_id: str) -> dict[str, Any] | None:
        return self._jobs.get(job_id)

    async def invalidate_user_check_history_cache(self, user_id: str) -> None:
        return None

    async def publish_check_history_event(self, user_id: str, payload: dict[str, Any]) -> None:
        self.published.append((user_id, payload))


def _completed_check_first_row(video_uuid: str) -> dict[str, Any]:
    return {
        "video_uuid": video_uuid,
        "final_status": "Real",
        "coverage_status": "full",
        "analysis_status": "completed",
        "checked_ranges": [{"start_seconds": 0.0, "end_seconds": 30.0}],
        "deepfake_found_at_second": None,
    }


@pytest.mark.asyncio
async def test_stale_batch_from_first_scan_updates_first_session_not_second(
    pg_pool: asyncpg.Pool,
) -> None:
    """Two scans of the same video: a batch tagged with scan A's scan_id
    must update session A even though session B (a later, unrelated scan)
    is now the most recent row -- the exact bug #83 describes.
    """
    sessions = UserVideoChecksStore(pg_pool)
    user_id = str(uuid.uuid4())
    raw_video_id = f"vid-{uuid.uuid4().hex[:8]}"
    video_uuid = f"youtube:{raw_video_id}"

    async with pg_pool.acquire() as conn:
        await _seed_ready_account(conn, user_id)
        await _seed_check_first(conn, video_uuid)

    session_a = await sessions.create_session(
        user_id=user_id, video_uuid=video_uuid, checked_from_second=0.0, scan_id="scan-A"
    )
    session_b = await sessions.create_session(
        user_id=user_id, video_uuid=video_uuid, checked_from_second=0.0, scan_id="scan-B"
    )
    assert session_b["id"] != session_a["id"]

    job_store = _FakeJobStore(
        {
            "job-a-1": {
                "user_id": user_id,
                "video_id": raw_video_id,
                "scan_id": "scan-A",
                "batch_index": "0",
            }
        }
    )

    await sync_user_tables_after_job(
        job_store, "job-a-1", check_first_row=_completed_check_first_row(video_uuid)
    )

    updated_a = await sessions.get_history_row_by_session_id(int(session_a["id"]))
    updated_b = await sessions.get_history_row_by_session_id(int(session_b["id"]))
    assert updated_a is not None and updated_a["session_status"] == "completed"
    assert updated_a["result_shown"] == "Real"
    assert updated_b is not None and updated_b["session_status"] == "started"
    assert updated_b["result_shown"] is None


@pytest.mark.asyncio
async def test_redelivered_job_resolves_to_the_same_session_both_times(
    pg_pool: asyncpg.Pool,
) -> None:
    """Pub/Sub delivers at-least-once; a redelivered completion for the same
    scan_id must land on the same session both times, not drift onto
    whatever row happens to sort latest by then.
    """
    sessions = UserVideoChecksStore(pg_pool)
    user_id = str(uuid.uuid4())
    raw_video_id = f"vid-{uuid.uuid4().hex[:8]}"
    video_uuid = f"youtube:{raw_video_id}"

    async with pg_pool.acquire() as conn:
        await _seed_ready_account(conn, user_id)
        await _seed_check_first(conn, video_uuid)

    session = await sessions.create_session(
        user_id=user_id, video_uuid=video_uuid, checked_from_second=0.0, scan_id="scan-X"
    )

    job_store = _FakeJobStore(
        {
            "job-x-1": {
                "user_id": user_id,
                "video_id": raw_video_id,
                "scan_id": "scan-X",
                "batch_index": "0",
            }
        }
    )

    await sync_user_tables_after_job(
        job_store, "job-x-1", check_first_row=_completed_check_first_row(video_uuid)
    )
    await sync_user_tables_after_job(
        job_store, "job-x-1", check_first_row=_completed_check_first_row(video_uuid)
    )

    async with pg_pool.acquire() as conn:
        count = await conn.fetchval(
            "SELECT COUNT(*) FROM public.user_video_checks WHERE user_id = $1 AND video_uuid = $2",
            uuid.UUID(user_id),
            video_uuid,
        )
    assert count == 1, "redelivery must not create or attach to a second session"

    row = await sessions.get_history_row_by_session_id(int(session["id"]))
    assert row is not None and row["session_status"] == "completed"


@pytest.mark.asyncio
async def test_null_scan_id_row_still_resolves_via_fallback(pg_pool: asyncpg.Pool) -> None:
    """A row predating the scan_id column (NULL) must still resolve when the
    job carries a scan_id that matches nothing -- the backward-compat path.
    """
    sessions = UserVideoChecksStore(pg_pool)
    user_id = str(uuid.uuid4())
    raw_video_id = f"vid-{uuid.uuid4().hex[:8]}"
    video_uuid = f"youtube:{raw_video_id}"

    async with pg_pool.acquire() as conn:
        await _seed_ready_account(conn, user_id)
        await _seed_check_first(conn, video_uuid)

    session = await sessions.create_session(
        user_id=user_id, video_uuid=video_uuid, checked_from_second=0.0, scan_id=None
    )

    job_store = _FakeJobStore(
        {
            "job-legacy-1": {
                "user_id": user_id,
                "video_id": raw_video_id,
                "scan_id": "scan-unseen-by-any-row",
                "batch_index": "0",
            }
        }
    )

    result = await sync_user_tables_after_job(
        job_store, "job-legacy-1", check_first_row=_completed_check_first_row(video_uuid)
    )

    assert result is not None, "NULL scan_id row must still resolve via the fallback query"
    row = await sessions.get_history_row_by_session_id(int(session["id"]))
    assert row is not None and row["session_status"] == "completed"


@pytest.mark.asyncio
async def test_result_counters_increment_exactly_once_against_the_correct_session(
    pg_pool: asyncpg.Pool,
) -> None:
    """record_result_counters must fire once, against scan A's session --
    never against scan B, and never twice for one completed scan."""
    accounts = UserAccountsStore(pg_pool)
    sessions = UserVideoChecksStore(pg_pool)
    user_id = str(uuid.uuid4())
    raw_video_id = f"vid-{uuid.uuid4().hex[:8]}"
    video_uuid = f"youtube:{raw_video_id}"

    async with pg_pool.acquire() as conn:
        await _seed_ready_account(conn, user_id)
        await _seed_check_first(conn, video_uuid)

    session_a = await sessions.create_session(
        user_id=user_id, video_uuid=video_uuid, checked_from_second=0.0, scan_id="scan-A"
    )
    await sessions.create_session(
        user_id=user_id, video_uuid=video_uuid, checked_from_second=0.0, scan_id="scan-B"
    )

    job_store = _FakeJobStore(
        {
            "job-a-1": {
                "user_id": user_id,
                "video_id": raw_video_id,
                "scan_id": "scan-A",
                "batch_index": "0",
            }
        }
    )

    await sync_user_tables_after_job(
        job_store, "job-a-1", check_first_row=_completed_check_first_row(video_uuid)
    )

    account = await accounts.get_account(user_id)
    assert account is not None
    assert account["total_real_found"] == 1
    assert account["real_found_today"] == 1

    row_a = await sessions.get_history_row_by_session_id(int(session_a["id"]))
    assert row_a is not None and row_a["result_shown"] == "Real"
