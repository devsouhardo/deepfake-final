"""Small migration runner over backend/migrations/*.sql. No framework (see #92).

Applies pending files in numeric order and records each in a schema_migrations
tracking table. Every file this runner applies is written with IF NOT EXISTS /
OR REPLACE / IF EXISTS guards (verified file by file for #92, and enforced by
test_migrations.py's idempotency-guard check), so re-applying an
already-applied file -- which is exactly what happens the first time this runs
against a database that had migrations applied by hand before this runner
existed -- is a no-op rather than a duplicate-data event. That backfill is
this runner's adoption strategy: it does not need to know a file was already
applied, only that applying it again is always safe.
"""

from __future__ import annotations

import asyncio
import os
import re
from pathlib import Path

import asyncpg

MIGRATIONS_DIR = Path(__file__).resolve().parent

# Deliberate exclusions, with reasons. Anything not in this set is expected to
# be applied by the runner; test_migrations.py fails the build if a file is
# neither applied nor listed here.
EXCLUDED = {
    "004": "Supabase-managed row level security; policies don't apply outside Supabase.",
    "005": "Supabase-managed auth trigger (on new user signup); doesn't apply outside Supabase.",
    "009": "check_first partitioning migration; not yet applied to production, stays excluded until scheduled.",
}

_VERSION_RE = re.compile(r"^(\d{3})_")


def migration_files() -> list[Path]:
    return sorted(MIGRATIONS_DIR.glob("*.sql"), key=lambda p: p.name)


def version_of(path: Path) -> str:
    match = _VERSION_RE.match(path.name)
    if not match:
        raise ValueError(f"migration file without a numeric prefix: {path.name}")
    return match.group(1)


def pending_files() -> list[Path]:
    return [f for f in migration_files() if version_of(f) not in EXCLUDED]


async def run(database_url: str) -> list[str]:
    """Apply pending migrations in order. Returns the filenames applied this call."""
    # statement_cache_size=0 unconditionally: production's DATABASE_URL is Supabase's
    # transaction-mode pgbouncer, which doesn't support asyncpg's prepared-statement
    # caching (see #100). A migration runner doing a handful of one-off DDL statements
    # gets no benefit from that caching regardless of pooler, so there's no tradeoff in
    # disabling it for every target -- this mirrors db.py's pool, which does the same
    # thing conditionally on DATABASE_USE_TRANSACTION_POOLER.
    conn = await asyncpg.connect(database_url, statement_cache_size=0)
    try:
        await conn.execute(
            """
            CREATE TABLE IF NOT EXISTS public.schema_migrations (
                version TEXT PRIMARY KEY,
                filename TEXT NOT NULL,
                applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
            """
        )
        already_applied = {
            row["version"] for row in await conn.fetch("SELECT version FROM public.schema_migrations")
        }

        newly_applied: list[str] = []
        for path in pending_files():
            version = version_of(path)
            if version in already_applied:
                continue
            async with conn.transaction():
                await conn.execute(path.read_text())
                await conn.execute(
                    "INSERT INTO public.schema_migrations (version, filename) VALUES ($1, $2)",
                    version,
                    path.name,
                )
            newly_applied.append(path.name)
        return newly_applied
    finally:
        await conn.close()


def main() -> None:
    database_url = os.environ.get("DATABASE_URL") or os.environ.get("TEST_DATABASE_URL")
    if not database_url:
        raise SystemExit("Set DATABASE_URL (or TEST_DATABASE_URL) to point the runner at a database.")
    applied = asyncio.run(run(database_url))
    print(f"Applied {len(applied)} migration(s): {', '.join(applied)}" if applied else "No pending migrations.")


if __name__ == "__main__":
    main()
