# #91 verification — Redis health-check/retry + quota day-boundary rollover

Wave 3 ("spend chain"), first of the strictly-serial #91 -> #89 -> #90 sequence.
Local stack: `redis:7-alpine` via `scripts/start.sh` (auto-managed container
`deepfake-final-redis`), agent on :8002 with a placeholder `GEMINI_API_KEY`
(no real Gemini calls needed for this issue's acceptance criteria), backend on
:8003 with `CHECK_FIRST_ENABLED=false` / `USER_DB_ENABLED=false` (no Postgres
needed).

## Test counts

Backend suite on unmodified `dev` (tip `eabb4f8`), no local `.env`:
**154 passed, 16 skipped** (16 skipped, all `TEST_DATABASE_URL not set` —
higher than the domain README's stated 8-skip baseline because waves 1-2 added
`test_migrations.py` and `test_session_scan_binding.py`, both Postgres-only;
noted the same drift already flagged in `evidence/97-wave2-verification-81.md`).

After implementing #91: **161 passed, 16 skipped** (+7, the two new test files
below; zero regressions, zero skips added/removed).

## TDD: both new test files confirmed failing against unmodified `dev` first

With only the implementation files (`config.py`, `job_runner.py`,
`redis_store.py`) stashed back to `dev` and the two new test files in place:

```
$ uv run pytest tests/test_redis_resilience.py tests/test_quota_day_rollover.py -q
ERROR collecting tests/test_redis_resilience.py
ImportError: cannot import name '_redis_resilience_kwargs' from 'deepfake_backend.redis_store'
...
FAILED tests/test_quota_day_rollover.py::test_reservation_and_reconciliation_share_the_reservations_day_key
FAILED tests/test_quota_day_rollover.py::test_process_job_captures_quota_day_once_and_reuses_it
FAILED tests/test_quota_day_rollover.py::test_adjust_gemini_quota_floors_at_zero
FAILED tests/test_quota_day_rollover.py::test_adjust_gemini_quota_never_goes_negative_across_repeated_reconciliations
4 failed in 0.20s
```

`test_redis_resilience.py` fails at collection (`ImportError`) because its
tests are written directly against the helper the implementation introduces
(`_redis_resilience_kwargs`) and the pre-#91 bare `try_acquire_gemini_quota()`
/`adjust_gemini_quota()` signatures reject the new `day` argument with a
`TypeError`, and `job_runner` has no `datetime` import yet (`AttributeError`)
pre-fix. All 7 new tests pass once the implementation lands; re-running the
full suite (implementation restored) shows 161 passed / 16 skipped, confirmed
above.

## Acceptance criterion 1 — kill/restart local Redis, backend stays up, next request recovers

Real `docker kill` / `docker start` against the actual container the running
backend was talking to, backend never restarted (same PID throughout).
Verified by two independent signals: the `curl -i` transcript below, and the
backend's own uvicorn access log (which shows the exact `200 -> 503 -> 200`
sequence against one continuous process).

```
$ date -u; curl -sS -i http://127.0.0.1:8003/health
2026-09-08T02:48:00Z
HTTP/1.1 200 OK
{"status":"ok"}

$ docker kill deepfake-final-redis
deepfake-final-redis

$ date -u; curl -sS -i http://127.0.0.1:8003/health
2026-09-08T02:48:05Z
HTTP/1.1 503 Service Unavailable
{"status":"error","detail":"redis: Error 61 connecting to 127.0.0.1:6379. Connection refused."}

$ docker start deepfake-final-redis
deepfake-final-redis

$ sleep 1; date -u; curl -sS -i http://127.0.0.1:8003/health
2026-09-08T02:48:13Z
HTTP/1.1 200 OK
{"status":"ok"}
```

Backend process identity, unchanged across the whole sequence (`ps aux`
before stopping the stack):

```
sou-hardo  1559  ...  8:47AM  .../backend/.venv/bin/deepfake-backend
```

Backend's own log (`scripts/start.sh` foreground output), same continuous
process:

```
INFO:     Uvicorn running on http://0.0.0.0:8003 (Press CTRL+C to quit)
INFO:     127.0.0.1:53666 - "GET /health HTTP/1.1" 200 OK
INFO:     127.0.0.1:53740 - "GET /health HTTP/1.1" 200 OK
INFO:     127.0.0.1:53777 - "GET /health HTTP/1.1" 503 Service Unavailable
INFO:     127.0.0.1:53848 - "GET /health HTTP/1.1" 200 OK
```

Note on what this actually exercises: `/health`'s own request happens *after*
the container comes back, so this transcript directly proves `/health` fails
loud while Redis is down and recovers on the next request once Redis is back
-- the acceptance criterion as literally stated. It does not, by itself, prove
one single in-flight pooled connection was transparently resurrected by
`retry`/`retry_on_error` mid-request (a `docker kill` between requests tears
the pool's existing connections down entirely; the next request opens a fresh
one against the now-live container, which would have recovered even without
#91's retry config, since a fresh connect always succeeds once the container
is back). The *transparent-mid-command* recovery -- the actual "stale pooled
connection surfaces a hard error on the next real command" failure mode #91
was filed for -- is what `test_health_recovers_from_simulated_stale_connection`
in `backend/tests/test_redis_resilience.py` proves deterministically: a
connection whose first command attempt raises `ConnectionError` (built by
constructing the exact `retry`/`retry_on_error` policy `JobStore.connect` uses
against fakeredis's own connection class -- see that test's docstring for why
`FakeAsyncRedis(**kwargs)` can't be used directly, a real fakeredis limitation
found along the way) still returns `200` from the *same* request, proving the
retry actually re-issued the command rather than the caller getting lucky.
Both together (this live kill/restart, plus that deterministic unit test) are
the full proof for this criterion; a live Memorystore-style "drop an idle
connection out from under a running process without severing the whole
container" isn't reproducible with a local Docker Redis, which is exactly why
the deterministic fakeredis test exists.

## Acceptance criterion 2 — day-boundary case proven with a frozen clock; counter can never go negative

This is a pure Redis-internals correctness fix (the same file, `redis_store.py`,
computing a UTC day-key string) with no user-facing surface of its own --
nothing in the extension, API contract, or a manual scan exercises "what day
key did the quota reservation use." Per this dispatch's instructions, that is
reported honestly here rather than manufacturing an artificial live scenario:
there is no additional live repro beyond the automated frozen-clock proof.

The frozen-clock proof itself (`backend/tests/test_quota_day_rollover.py`):

- `test_reservation_and_reconciliation_share_the_reservations_day_key`: reserves
  with a frozen clock at `2026-01-05T23:59:59Z`, advances the frozen clock to
  `2026-01-06T00:00:01Z`, then reconciles with the day key captured at
  reservation time. Asserts the *old* day's counter (`df:quota:gemini:rpd:2026-01-05`)
  reflects the reconciliation and the *new* day's counter
  (`df:quota:gemini:rpd:2026-01-06`) is never created/touched.
- `test_process_job_captures_quota_day_once_and_reuses_it`: end-to-end through
  `job_runner.process_job`, with a fake `datetime.now()` that raises if called
  more than once -- proving the day key is captured exactly once, at
  reservation, and threaded through every `adjust_gemini_quota` call site
  rather than any of them recomputing "today" independently.
- `test_adjust_gemini_quota_floors_at_zero` and
  `test_adjust_gemini_quota_never_goes_negative_across_repeated_reconciliations`:
  prove the WATCH/MULTI compare-and-set floor holds under both a single
  oversized negative delta and repeated reconciliations against the same key.

## Acceptance criterion 3 — /health still 503s when Redis is genuinely unreachable

Proven live above (the middle `curl` in the kill/restart transcript: real
`docker kill`, real connection-refused, real 503) and proven at the retry-
boundary level by `test_health_still_503s_when_redis_is_genuinely_down`
(every attempt fails -> retry exhausts -> 503, not a silent 200).

## Deviations from the brief (and why)

- **`try_acquire_gemini_quota` / `adjust_gemini_quota` gained an optional
  `day: str | None = None` parameter instead of changing their return
  type/signature more invasively.** The brief's files-you-may-touch list
  excludes `test_redis_store.py`, `test_delete_frames.py`, and
  `test_gemini_quota_reconciliation.py`, all of which call or mock
  `try_acquire_gemini_quota()` expecting a plain `bool` return (one asserts
  `is True`/`is False` directly). An optional trailing parameter, defaulting
  to the old "recompute today" behavior when omitted, keeps every existing
  caller and mock byte-for-byte compatible while letting `job_runner.py`
  (an allowed file) capture the day once and thread it through explicitly --
  this is the literal mechanism the issue asks for ("capture the key at
  reservation time and thread it through"), just implemented as an explicit
  parameter rather than a hidden per-instance/per-job side channel (which
  would have been unsafe under concurrent job processing on one `JobStore`).
- **`adjust_gemini_quota` switched from a bare pipelined `INCRBY` to a
  WATCH/MULTI compare-and-set** to implement the zero-floor, per golden rule
  #3 (no Lua/`EVAL`, fakeredis doesn't implement it) -- the brief's "Files you
  may touch" already anticipated this by listing `redis_store.py`, and the
  90000s TTL is still refreshed on every adjustment (via `SET ... EX 90000`
  replacing the old `INCRBY` + `EXPIRE` pair), preserving the "keep
  `KEY_RPD_DAY`'s 90000s expiry semantics intact" requirement.
- **A fakeredis limitation, found while writing `test_redis_resilience.py`,
  needed a workaround confined to the test file:** `FakeAsyncRedis(retry=...,
  retry_on_error=...)` silently drops both kwargs (`fakeredis.aioredis.
  FakeRedisMixin.__init__` pre-builds its own `ConnectionPool` from a fixed
  allow-list of kwarg names that excludes them), so the two tests that need a
  fakeredis connection to actually honor the retry policy build the
  `ConnectionPool` by hand instead of calling `FakeAsyncRedis(**kwargs)`
  directly. Separately, `FakeAsyncRedis(health_check_interval>0)` fails its
  very first command outright regardless of retry configuration (fakeredis's
  fake connection can't answer the health-check PING `on_connect`'s `CLIENT
  SETINFO` handshake triggers), so the fakeredis-backed tests run with
  `health_check_interval=0`; `health_check_interval`'s wiring into the real
  client is proven separately, against a real (never-dialed)
  `redis.asyncio.Redis` instance, in
  `test_connect_configures_health_check_and_bounded_retry`. Neither of these
  is a change to production code -- both are documented in the test file's
  docstrings.
