"""Regression tests for #92: migration file discipline and the runner it adds.

Static checks (no duplicate numeric prefixes, every file applied-or-excluded
with a reason, every applied file is idempotency-guarded) run unconditionally.
The runner-behavior tests need a real Postgres -- unlike the rest of the
suite (fakeredis, mocked stores) -- and are skipped like #48's concurrency
tests (test_check_first_concurrency.py) when TEST_DATABASE_URL is unset.
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

import asyncpg
import pytest

BACKEND_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND_DIR))

from migrations.run import EXCLUDED, migration_files, pending_files, run, version_of  # noqa: E402

MIGRATIONS_DIR = BACKEND_DIR / "migrations"
TEST_DATABASE_URL = os.environ.get("TEST_DATABASE_URL")

needs_postgres = pytest.mark.skipif(
    not TEST_DATABASE_URL,
    reason="TEST_DATABASE_URL not set; #92's runner tests need a real Postgres instance",
)


def test_no_two_migrations_share_a_numeric_prefix() -> None:
    versions = [version_of(f) for f in migration_files()]
    duplicates = {v for v in versions if versions.count(v) > 1}
    assert not duplicates, f"duplicate migration numbers: {sorted(duplicates)}"


def test_every_migration_is_applied_or_excluded_with_a_reason() -> None:
    applied_versions = {version_of(f) for f in pending_files()}
    for f in migration_files():
        v = version_of(f)
        assert v in applied_versions or v in EXCLUDED, (
            f"{f.name} is neither applied by the runner nor on the documented "
            "exclusion list in migrations/run.py -- add it to one"
        )
    for v, reason in EXCLUDED.items():
        assert reason.strip(), f"exclusion {v} has no documented reason"


def test_applied_migrations_are_idempotency_guarded() -> None:
    """Every file the runner applies must tolerate being re-run.

    This is what makes it safe for the runner to backfill schema_migrations by
    re-applying a migration that was actually already applied by hand (see
    migrations/run.py's module docstring) -- verified file by file for #92.
    """
    guards = ("IF NOT EXISTS", "OR REPLACE", "IF EXISTS")
    for f in pending_files():
        text = f.read_text().upper()
        assert any(g in text for g in guards), (
            f"{f.name} is applied by the runner but has no IF NOT EXISTS / OR "
            "REPLACE / IF EXISTS guard, so re-running it against an "
            "already-applied database is not provably safe"
        )


class _FakeTransaction:
    async def __aenter__(self) -> None:
        return None

    async def __aexit__(self, *exc_info: object) -> None:
        return None


class _FakeConnection:
    async def execute(self, *args: object, **kwargs: object) -> None:
        return None

    async def fetch(self, *args: object, **kwargs: object) -> list:
        return []

    async def close(self) -> None:
        return None

    def transaction(self) -> _FakeTransaction:
        return _FakeTransaction()


@pytest.mark.asyncio
async def test_runner_connects_with_statement_caching_disabled(monkeypatch: pytest.MonkeyPatch) -> None:
    """#100: production's DATABASE_URL is Supabase's transaction-mode pgbouncer, which
    doesn't support asyncpg's default prepared-statement caching (DuplicatePreparedStatementError
    on the very first query). db.py already disables it for the app's pool; the standalone
    runner must too, unconditionally -- a handful of one-off DDL statements gets no benefit
    from statement caching regardless of pooler.
    """
    captured_kwargs: dict[str, object] = {}

    async def fake_connect(dsn: str, **kwargs: object) -> _FakeConnection:
        captured_kwargs.update(kwargs)
        return _FakeConnection()

    monkeypatch.setattr("migrations.run.asyncpg.connect", fake_connect)

    await run("postgresql://fake-dsn-not-actually-connected-to")

    assert captured_kwargs.get("statement_cache_size") == 0


@pytest.fixture
async def pg_conn():
    conn = await asyncpg.connect(TEST_DATABASE_URL)
    await conn.execute("DROP SCHEMA public CASCADE; CREATE SCHEMA public;")
    await conn.execute("DROP SCHEMA IF EXISTS auth CASCADE; CREATE SCHEMA auth;")
    await conn.execute("CREATE TABLE auth.users (id UUID PRIMARY KEY);")
    try:
        yield conn
    finally:
        await conn.close()


@needs_postgres
@pytest.mark.asyncio
async def test_runner_applies_every_pending_migration(pg_conn: asyncpg.Connection) -> None:
    applied = await run(TEST_DATABASE_URL)

    assert set(applied) == {f.name for f in pending_files()}
    rows = await pg_conn.fetch("SELECT version FROM public.schema_migrations")
    assert {r["version"] for r in rows} == {version_of(f) for f in pending_files()}


@needs_postgres
@pytest.mark.asyncio
async def test_runner_is_idempotent(pg_conn: asyncpg.Connection) -> None:
    await run(TEST_DATABASE_URL)

    second_run = await run(TEST_DATABASE_URL)

    assert second_run == []


@needs_postgres
@pytest.mark.asyncio
async def test_runner_adopts_a_hand_applied_migration(pg_conn: asyncpg.Connection) -> None:
    """Simulate 001 having been applied by hand before this runner existed."""
    hand_applied_sql = (MIGRATIONS_DIR / "001_check_first.sql").read_text()
    await pg_conn.execute(hand_applied_sql)
    await pg_conn.execute(
        "INSERT INTO public.check_first (video_uuid) VALUES ('hand-applied-row')"
    )

    await run(TEST_DATABASE_URL)

    table_count = await pg_conn.fetchval(
        "SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_name='check_first'"
    )
    assert table_count == 1, "adoption must not create a duplicate/renamed table"

    row_count = await pg_conn.fetchval(
        "SELECT count(*) FROM public.check_first WHERE video_uuid = 'hand-applied-row'"
    )
    assert row_count == 1, "adoption must not duplicate or lose data from the hand-applied migration"

    version_rows = await pg_conn.fetch(
        "SELECT filename FROM public.schema_migrations WHERE version = '001'"
    )
    assert len(version_rows) == 1
    assert version_rows[0]["filename"] == "001_check_first.sql"

    assert await run(TEST_DATABASE_URL) == [], "must be a no-op once adopted"


@needs_postgres
@pytest.mark.asyncio
async def test_full_run_creates_stripe_webhook_events_table(pg_conn: asyncpg.Connection) -> None:
    await run(TEST_DATABASE_URL)

    columns = {
        r["column_name"]
        for r in await pg_conn.fetch(
            "SELECT column_name FROM information_schema.columns "
            "WHERE table_schema='public' AND table_name='stripe_webhook_events'"
        )
    }
    assert {"event_id", "event_type", "processed_at"} <= columns
