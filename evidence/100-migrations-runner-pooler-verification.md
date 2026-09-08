# #100 — migrations/run.py can't connect to production DATABASE_URL

## Fix

`backend/migrations/run.py`'s `run()` now calls
`asyncpg.connect(database_url, statement_cache_size=0)` unconditionally, instead of the bare
`asyncpg.connect(database_url)` it used before. This mirrors what `db.py`'s pool already does
conditionally on `DATABASE_USE_TRANSACTION_POOLER` (`kwargs["statement_cache_size"] = 0`), but
applies it unconditionally per the issue's own suggested alternative: a migration runner doing a
handful of one-off DDL statements gets no benefit from asyncpg's prepared-statement caching
regardless of whether the target is pooled, so there's no tradeoff in always disabling it.

## Unit test (TDD, seen failing first)

Added `test_runner_connects_with_statement_caching_disabled` to `backend/tests/test_migrations.py`,
mocking `asyncpg.connect` to capture its kwargs. Confirmed failing against unmodified `dev`:

```
$ uv run pytest tests/test_migrations.py -q
...
E       AssertionError: assert None == 0
1 failed, 3 passed, 4 skipped in 0.10s
```

Passing after the fix:

```
$ uv run pytest tests/test_migrations.py -q
....ssss
4 passed, 4 skipped in 0.08s
```

## Full backend suite

Baseline (unmodified `dev`, `USER_DB_ENABLED=false` to work around the documented local-`.env`
footgun — see `docs/local-env-breaks-backend-tests.md`):

```
1 failed, 181 passed, 16 skipped in 96.44s
```

That one failure (`test_thumbnails.py::test_history_row_to_item_no_thumbnail_url_without_gcs_bucket`)
is pre-existing and unrelated to this issue — confirmed identical on unmodified `dev` before
touching anything (same assertion, same value leaking in from this environment's local
`THUMBNAIL_CDN_BASE`, same class of local-env test pollution as the documented `USER_DB_ENABLED`
footgun, just a different field). Not touched.

After the fix:

```
1 failed, 182 passed, 16 skipped in 96.67s
```

Net +1 passed (the new test), zero regressions, same pre-existing unrelated failure.

## Real Postgres (previously-skipped runner tests)

Spun up a throwaway local `postgres:16-alpine` container (matching CI's own service exactly),
ran with `TEST_DATABASE_URL` set:

```
$ docker run -d --name odin-test-pg -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=testdb -p 55432:5432 postgres:16-alpine
$ TEST_DATABASE_URL="postgresql://postgres:postgres@localhost:55432/testdb" USER_DB_ENABLED=false uv run pytest tests/test_migrations.py -q
........
8 passed in 0.46s
$ docker rm -f odin-test-pg
```

All 8 tests pass (4 previously skipped without a real Postgres), confirming
`statement_cache_size=0` is a no-op against a plain (non-pooled) Postgres — no behavior change
for the direct-connection case CI already exercises.

## Real production (the actual bug's environment)

Ran the checked-in runner exactly as documented — `uv run python -m migrations.run` with
`DATABASE_URL` from Doppler's `prd` config — against the real production database, which is
confirmed pointed at Supabase's transaction-mode pgbouncer:

```
$ doppler run --project odin-deepfake --config prd -- python3 -c "..."
host: aws-1-us-west-2.pooler.supabase.com:6543
```

With the fix:

```
$ doppler run --project odin-deepfake --config prd -- uv run python -m migrations.run
No pending migrations.
```

The runner connects and completes cleanly — no `DuplicatePreparedStatementError`. "No pending
migrations" is the correct, idempotent result: all 9 non-excluded migrations were already
adopted into `schema_migrations` during #97's #92 verification
([[97-wave1-verification-92]]), so this run is a read-only no-op, safe to run as many times as
needed.

**Honest gap:** re-running the *unmodified* runner against the same production pooler
immediately afterward (via `git stash`) did not reproduce `DuplicatePreparedStatementError` this
time — it also printed "No pending migrations." The collision this issue documents
(`asyncpg`'s client-side prepared-statement name colliding with a different backend connection's
statement of the same name under pgbouncer transaction mode) is a race that depends on what else
is concurrently sharing the pooler at that instant; it isn't guaranteed to fire on every
single-shot invocation, which is exactly why it's a bug and not a deterministic error. The
original failure is still solidly evidenced by the issue's own error text/hint (copied directly
from a real run) and by [[97-wave1-verification-92]], which hit it live and had to work around it
with an out-of-band script. `statement_cache_size=0` is the fix asyncpg's own error hint
recommends, and it's the exact same fix `db.py` already applies for this exact pooler — this
isn't a novel or speculative fix, it's applying the codebase's own established answer to its one
remaining unpatched code path. The acceptance criterion — "the checked-in runner, run as
documented, works against production" — is directly proven above regardless of whether the race
re-triggered on demand.

## Acceptance criteria

- [x] `migrations/run.py`, run as documented, connects successfully to production's
      `DATABASE_URL` (Supabase transaction-mode pgbouncer) — proven live above.
- [x] No regression against a direct (non-pooled) Postgres — CI's own `postgres:16-alpine`
      equivalent, all 8 migration tests green.
- [x] No regression anywhere else in the backend suite (182 passed vs. 181 baseline + 1 new
      test, same pre-existing unrelated failure both before and after).
