# #111 — gemini_call_count unobservable via GET /v1/jobs/{id} for a failed/redelivered attempt

## Fix

- `JobStore` (`backend/src/deepfake_backend/redis_store.py`): job creation now initializes
  `total_gemini_call_count: "0"` on the job hash. A new `record_gemini_calls(job_id, count)`
  method does an atomic `HINCRBY` to add to it — a pure additive counter, no `WATCH`/`MULTI`
  needed since there's no read-modify-write invariant to protect (unlike `adjust_gemini_quota`'s
  floor-at-zero).
- `job_runner.py::process_job` now calls `record_gemini_calls` at all three points where it
  already computes a real per-attempt call count from the agent's response — the 429 path, the
  non-200 path, and the success path — so the total accumulates regardless of whether the job
  ends up requeued, failed, or completed.
- `contracts.py::JobStatusResponse` gained `total_gemini_call_count: int = 0`; `job_helpers.py`
  parses it off the Redis hash (defaulting to `0` for job hashes written before this shipped).

This is distinct from `agent_response.gemini_call_count`, which only ever reflects the *last*
attempt. `total_gemini_call_count` is the lifetime sum across every attempt, successful or not.

## TDD (seen failing first)

Added `test_gemini_call_count_accumulates_across_a_failed_then_successful_attempt` to
`backend/tests/test_job_runner_failure_paths.py`: a job's first attempt returns 500 with
`gemini_call_count: 2`, gets requeued; the second (simulated redelivery) succeeds with
`gemini_call_count: 1`. Confirmed failing against unmodified `dev`:

```
AssertionError: assert None == '2'
```

Also added a zero-calls-stays-zero test in the same file, and three tests in
`backend/tests/test_contracts.py` covering the Pydantic default, parsing a real value, and
defaulting to 0 for a hash with no `total_gemini_call_count` field at all (backward compat with
job hashes that predate this fix). All pass after the fix.

## Full backend suite

```
$ USER_DB_ENABLED=false uv run pytest -q
187 passed, 1 pre-existing unrelated failure (test_thumbnails.py, local-env THUMBNAIL_CDN_BASE
pollution, same as documented for #100), 16 skipped
```

Baseline before this change (post-#100): 182 passed. Net +5 (2 in `test_job_runner_failure_paths.py`,
3 in `test_contracts.py`), zero regressions.

One deviation, disclosed here: two hand-rolled `MagicMock()` job-store fixtures in
`backend/tests/test_delete_frames.py` needed `store.record_gemini_calls = AsyncMock()` added
(same pattern the file already uses for `revert_job_to_queued`/`adjust_gemini_quota`) — without
it, `process_job`'s new call to a method the mock never stubbed raised
`TypeError: object MagicMock can't be used in 'await' expression`. No assertion changed.

## Lint / types

```
$ uv run ruff check .
All checks passed!
$ uv run mypy src
Success: no issues found in 32 source files
```

## Live verification (real Redis, real FastAPI app — no GCS/Stripe/Supabase touched)

This change is entirely internal to Redis + the job route; it doesn't touch GCS, Stripe, or
Supabase, so verification was scoped to what it actually touches rather than bringing up the
full `scripts/start.sh` stack against production-shaped `.env` (which would have required
pointing at real Supabase/Stripe for no reason).

Spun up a throwaway local Redis (`docker run redis:7-alpine`) and a tiny local fake-agent HTTP
server (stdlib `http.server`, no real Gemini call) simulating exactly the acceptance scenario:
first call returns `500` with `gemini_call_count: 2`, second call (simulated Pub/Sub redelivery)
returns `200` with `gemini_call_count: 1`.

**Internal-function level** — the real `enqueue_job_if_absent` → `process_job` → `get_job` →
`job_status_from_redis_hash` code path (the exact functions the real routes call), against real
Redis:

```
enqueued real job via the real enqueue path: job_id=... created=True
attempt 1 (expect False, retryable): handled=False
after attempt 1: status=queued total_gemini_call_count=2
attempt 2 (expect True, terminal): handled=True
after attempt 2: status=completed total_gemini_call_count=3 agent_response={"status": "ok", ..., "gemini_call_count": 1}
job_status_from_redis_hash: total_gemini_call_count=3
```

`total_gemini_call_count == 3` (2 + 1), not `1` — proving the accumulation, not just the last
attempt's count that `agent_response` alone would show.

**Real HTTP-route level** — the real `create_app(settings)` FastAPI app, its own lifespan
connecting its own `JobStore` to the same real Redis, a real `GET /v1/jobs/{id}` request/response
round trip (not the internal function calls above):

```
real GET /v1/jobs/{id} response: total_gemini_call_count=3
```

Confirms the field survives Pydantic serialization and the actual route wiring, not just the
Python-level function calls.

## Acceptance criteria (from #111)

- [x] A job whose first attempt fails after N real calls, then succeeds on retry with M more,
      reports `total_gemini_call_count == N + M` via `GET /v1/jobs/{id}` — proven live above
      (2 + 1 = 3).
- [x] A job that never makes a real agent call reports `total_gemini_call_count == 0`, never
      negative, never inflated — `test_gemini_call_count_stays_zero_when_no_real_agent_call_happens`.
- [x] No change to the existing Redis quota-counter reconciliation behavior — `adjust_gemini_quota`
      untouched; all of its existing tests (`test_gemini_quota_reconciliation.py`,
      `test_quota_day_rollover.py`, etc.) still pass unchanged.
- [x] Full backend suite passes unchanged elsewhere (187 passed vs. 182 baseline + 5 new tests,
      same one pre-existing unrelated failure before and after).
