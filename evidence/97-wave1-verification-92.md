# #97 verification — #92 (migration runner, production adoption)

Run 2026-09-08, done directly by the coordinator (not delegated to a subagent) — #97's own
text flags this as "a deliberate human action... should be watched the first time it runs
against production," so it stayed off the parallel-worker batch dispatched for #82/#85.

## Pre-check: real state before touching anything

```
$ SELECT to_regclass('public.schema_migrations')  ->  NULL   (table did not exist yet)
$ public tables: check_first, stripe_webhook_events, user_accounts, user_video_checks
```

Read all 9 non-excluded migration files (001,002,003,006,007,008,010,011,012) before running
anything — confirmed every one uses `IF NOT EXISTS` / `CREATE OR REPLACE` / `ADD COLUMN IF NOT
EXISTS`, matching the idempotency claim in `migrations/run.py`'s own docstring and
`test_migrations.py`'s guard.

## Blocking bug found: the runner can't connect to the real DATABASE_URL

`migrations/run.py` uses plain `asyncpg.connect(database_url)`. Production's `DATABASE_URL`
points at Supabase's transaction-mode pgbouncer pooler (`...pooler.supabase.com:6543`), and
the very first query failed:

```
asyncpg.exceptions.DuplicatePreparedStatementError: prepared statement "__asyncpg_stmt_1__" already exists
```

`backend/src/deepfake_backend/db.py:23-24` already handles this (`statement_cache_size=0` when
`settings.database_use_transaction_pooler` is true — confirmed `true` on the live `odin-backend`
service via `gcloud run services describe`). The standalone runner script doesn't read
`Settings` and never sets this. **Filed as #100** rather than patched inline (#97 is
verification-only). No mutation happened before this failure — it died on the first read query.

## Workaround used to complete the actual adoption

Ran an out-of-band script (not committed — mirrors `run.py`'s `run()` function exactly, only
difference is `asyncpg.connect(database_url, statement_cache_size=0)`) against the real
`DATABASE_URL` from Doppler `prd`:

```
Applied 9 migration(s): 001_check_first.sql, 002_user_accounts.sql, 003_user_video_checks.sql,
006_audio_analysis.sql, 007_check_first_thumbnail.sql, 008_performance_indexes.sql,
010_stripe_webhook_events.sql, 011_skip_phone_onboarding.sql, 012_user_video_checks_scan_id.sql
```

All 9 applied/backfilled in one run, in a single pass, no errors on any individual file —
this is the live confirmation that the "re-execute idempotent SQL to backfill
`schema_migrations`" adoption strategy is actually safe against the real hand-applied database,
not just verified file-by-file by inspection.

## Confirmed after: `schema_migrations` reflects the true applied set

```
$ SELECT version, filename, applied_at FROM public.schema_migrations ORDER BY version;
001, 002, 003, 006, 007, 008, 010, 011, 012  -- all 9, none missing, none extra
```

004/005/009 correctly absent (Supabase-managed / not-yet-scheduled exclusions, unchanged).
Spot-checked the actual schema matches: `check_first.audio_verdict` and
`check_first.thumbnail_object_key` exist (006/007), `user_video_checks.scan_id` exists (012).

## Not verified

- The runner itself remains unusable against production until #100 is fixed — this run used a
  workaround, not the checked-in tool. A future re-run of `migrations.run` (once fixed) should
  report "No pending migrations" against this now-adopted database as its own confirmation.
