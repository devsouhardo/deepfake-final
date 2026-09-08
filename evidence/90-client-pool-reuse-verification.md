# #90 verification — shared httpx client + shared ThreadPoolExecutors instead of one per call

Wave 3 ("spend chain"), third and last of the strictly-serial #91 -> #89 -> #90 sequence.
Branch `perf/90-client-and-pool-reuse` off `dev` tip `c25871e` (includes #91's PR #101 and
#89's PR #102). Local stack: `redis:7-alpine` via `scripts/start.sh`, agent on :8002, backend
on :8003 with `CHECK_FIRST_ENABLED=false` / `USER_DB_ENABLED=false` (no Postgres needed).

## Test counts

Backend suite on unmodified `dev` (tip `c25871e`), no local `.env`: **165 passed, 16 skipped**
(matches the dispatch's stated post-#89 baseline exactly). Agent: **72 passed**. Common:
**7 passed**.

After implementing #90: **backend 171 passed, 16 skipped** (+6, `test_client_reuse.py`),
**agent 75 passed** (+3, `test_s3_io_pool_reuse.py`), **common 7 passed** (untouched, this
issue touches no common code). Zero regressions, zero skips added/removed.

## TDD: both new test files confirmed failing against unmodified `dev` first

### `agent/tests/test_s3_io_pool_reuse.py`

Isolated `agent/src/deepfake_grid_analyzer/s3_io.py` back to its unmodified `dev` state via
`git stash` (new test file left in place) and ran:

```
$ uv run pytest tests/test_s3_io_pool_reuse.py -v
tests/test_s3_io_pool_reuse.py::test_download_frames_parallel_reuses_executor_across_calls FAILED
tests/test_s3_io_pool_reuse.py::test_get_download_executor_returns_the_same_instance FAILED
tests/test_s3_io_pool_reuse.py::test_download_frames_parallel_does_not_shut_down_the_shared_executor FAILED

______ test_download_frames_parallel_reuses_executor_across_calls ______
E   AssertionError: download_frames_parallel must reuse one cached executor across calls, not
    build a fresh ThreadPoolExecutor per call (saw 2 constructions)
E   assert 2 == 1

______ test_get_download_executor_returns_the_same_instance ______
E   AttributeError: module 'deepfake_grid_analyzer.s3_io' has no attribute '_get_download_executor'

______ test_download_frames_parallel_does_not_shut_down_the_shared_executor ______
E   assert None is not None
    (s3_io._download_executor doesn't exist pre-fix)

3 failed in 0.16s
```

All three fail for exactly the reason the issue names: `download_frames_parallel` builds a
fresh `with ThreadPoolExecutor(...) as executor:` every call. All three pass once the module
gains a cached, lazily-created executor (implementation below).

### `backend/tests/test_client_reuse.py`

Isolated `job_runner.py`, `main.py`, `routes/videos.py`, `storage.py` back to their unmodified
`dev` state via `git stash` (new test file left in place) and ran:

```
$ uv run pytest tests/test_client_reuse.py -v
tests/test_client_reuse.py::test_process_job_constructs_client_once_across_sequential_calls FAILED
tests/test_client_reuse.py::test_analyze_audio_constructs_client_once_across_sequential_calls FAILED
tests/test_client_reuse.py::test_process_job_and_analyze_audio_share_the_same_client FAILED
tests/test_client_reuse.py::test_delete_objects_by_keys_reuses_shared_s3_executor FAILED
tests/test_client_reuse.py::test_lifespan_creates_client_on_startup_and_closes_it_exactly_once FAILED
tests/test_client_reuse.py::test_second_lifespan_cycle_gets_a_fresh_working_client FAILED

______ test_process_job_constructs_client_once_across_sequential_calls ______
AttributeError: <function _counting_async_client_ctor.<locals>._ctor ...> has no attribute 'post'
(no shared client to reuse yet -- process_job builds `httpx.AsyncClient(...)` fresh every call)

______ test_delete_objects_by_keys_reuses_shared_s3_executor ______
AssertionError: delete_objects_by_keys must reuse _get_s3_executor, not build its own
ThreadPoolExecutor
(pre-fix it does exactly that: `with ThreadPoolExecutor(max_workers=max_workers) as executor:`)

______ test_lifespan_creates_client_on_startup_and_closes_it_exactly_once ______
AssertionError: the shared client must exist once app startup has run
assert None is not None
(no module-level client exists pre-fix)

______ test_second_lifespan_cycle_gets_a_fresh_working_client ______
AssertionError: assert None is not None

6 failed in 0.66s
```

All six fail for the reasons the issue names. All six pass once `job_runner.py` gains a
module-level, lazily-created, lock-guarded `httpx.AsyncClient` (`get_agent_client`/
`close_agent_client`), `main.py`'s `lifespan` creates it at startup and closes it exactly once
at teardown, `routes/videos.py::analyze_audio` uses the same accessor, and
`storage.delete_objects_by_keys` routes through the existing `_get_s3_executor` instead of its
own `ThreadPoolExecutor` (implementation below).

## Implementation summary

- **`backend/src/deepfake_backend/job_runner.py`**: new module-level `_agent_client:
  httpx.AsyncClient | None` guarded by an `asyncio.Lock`, with `get_agent_client(agent_base_url)`
  (lazy, idempotent create-once) and `close_agent_client()` (idempotent; resets the global to
  `None` *before* awaiting `aclose()` so nothing can observe or reuse a client mid-close).
  Explicit `httpx.Limits(max_connections=20, max_keepalive_connections=20,
  keepalive_expiry=30.0)` — documented and intentional rather than httpx's implicit defaults.
  `base_url` is set once, at first construction, from whichever caller creates it first
  (`agent_base_url` in production is always `settings.agent_base_url`, unchanging for a
  process's whole life) — every call site posts a path relative to it
  (`"/v1/analyze/batch/s3"`, `"/v1/analyze/audio"`), matching every existing test's path
  assertions unchanged. `process_job` no longer does
  `async with httpx.AsyncClient(...) as client:` (which would `aclose()` the shared instance on
  every call's exit, the opposite of reuse) — it calls `client = await
  get_agent_client(agent_base_url)` and posts directly. Per-call `timeout=` is now passed
  explicitly on the `.post()` call (`_AGENT_TIMEOUT_SECONDS`, value unchanged) instead of being
  baked into the client constructor, satisfying the issue's "a shared client must not mean a
  shared timeout" requirement.
- **`backend/src/deepfake_backend/main.py`**: `lifespan` calls `await
  get_agent_client(settings.agent_base_url)` once at startup (stored at `app.state.agent_client`
  for visibility) and `await close_agent_client()` at teardown, placed immediately alongside
  `await app.state.job_store.close()` per the issue's explicit instruction.
- **`backend/src/deepfake_backend/routes/videos.py::analyze_audio`**: same swap — `client =
  await get_agent_client(settings.agent_base_url)`, `timeout=130.0` now passed explicitly on
  the call (value unchanged). The unused `import httpx` was removed since nothing in this file
  references the module directly anymore.
- **`backend/src/deepfake_backend/storage.py::delete_objects_by_keys`**: replaced `with
  ThreadPoolExecutor(max_workers=max_workers) as executor: list(executor.map(delete_one,
  unique))` with `executor = _get_s3_executor(max_workers); list(executor.map(delete_one,
  unique))` — the same cached pool the frame *upload* path (`upload_frames_parallel`) already
  uses. This function runs on a worker thread already (dispatched via `asyncio.to_thread` by
  `redis_store.complete_agent_job_and_maybe_delete_frames`), so there is no running event loop
  to hand off to via `loop.run_in_executor` — submitting directly to the shared executor and
  blocking on `.map(...)`'s results is the correct equivalent from inside a plain thread.
- **`agent/src/deepfake_grid_analyzer/s3_io.py`**: added the same pattern —
  `_download_executor`/`_download_executor_lock`/`_get_download_executor(max_workers)`, used by
  `download_frames_parallel` in place of its own `with ThreadPoolExecutor(...) as executor:`.
- **`backend/src/deepfake_backend/deps.py`**: **not touched.** Both `process_job` (called from
  the Pub/Sub push route and the local pull loop, neither of which is naturally
  request-scoped) and `analyze_audio` call the module-level `job_runner.get_agent_client`
  directly rather than through a FastAPI dependency — simpler, and consistent with how
  `process_job` already gets `settings` and `job_store` passed as plain arguments rather than
  via `Depends`. `deps.py` was in the "files you may touch" allowlist but nothing in this design
  needed it.
- **`agent_auth.py`**: **confirmed unmodified, as the issue expected.** Its module-level token
  cache (`_cached_token`/`_cached_exp`/`_cached_audience`) is independent of the HTTP client —
  it caches a Google-signed ID token string, not a connection — and continues to behave
  identically whether the caller passes a fresh or a long-lived `httpx.AsyncClient` into the
  `Authorization` header. `test_agent_auth.py`'s three cache tests pass unchanged.

## Deviations from the brief (and why)

**Touched four test files outside the stated "Files you may touch" list**:
`backend/tests/test_delete_frames.py`, `backend/tests/test_job_runner_failure_paths.py`,
`backend/tests/test_gemini_quota_reconciliation.py`, `backend/tests/test_quota_day_rollover.py`
(plus a one-line signature widening in `backend/tests/test_pipeline_integration.py`).

This is a direct, unavoidable consequence of the swap the issue itself commissions ("it swaps
the transport under code the others are still reshaping"), not a drive-by refactor:

1. **Why it was necessary.** These four files' `process_job` tests replaced the *constructor*
   (`monkeypatch.setattr(job_runner.httpx, "AsyncClient", lambda *a, **k: <mock with
   __aenter__/__aexit__/post>)`), relying on `process_job`'s old `async with
   httpx.AsyncClient(...) as client:` pattern. A genuinely reused client cannot be entered via
   `async with` on every call — httpx raises `RuntimeError: Cannot open a client instance more
   than once` the second time a *closed* client is re-entered, and entering/exiting a *shared*
   client on every call would `aclose()` it after the very first call, which is the opposite of
   what this issue asks for. Implementing real reuse therefore necessarily stops calling
   `httpx.AsyncClient(...)` per request, which stops these five tests' constructor-mocks from
   ever being consulted.
2. **Why leaving them broken was worse than fixing them.** Discovered concretely, not
   theoretically: with the fix applied and these five tests left as-is, they still "worked" in
   isolation (the patched constructor returns their mock, `get_agent_client` caches *that mock*
   into the module-level `_agent_client` global) — but that mock then **permanently pollutes the
   shared client for the rest of the test session**, since `monkeypatch` only reverts the
   `httpx.AsyncClient` attribute at test teardown, not the now-stale cached instance holding a
   reference to it. Running the full suite reproduced this exactly:
   `test_pubsub_push.py` and `test_pipeline_integration.py` (both already using the *correct*,
   unaffected `monkeypatch.setattr(httpx.AsyncClient, "post", ...)` pattern) started failing
   only when run after the polluting files, and passed again in isolation or in a different
   order — confirmed by running `pytest tests/test_pubsub_push.py tests/test_audio_quota.py
   tests/test_pipeline_integration.py tests/test_quota_day_rollover.py
   tests/test_gemini_quota_reconciliation.py tests/test_job_runner_failure_paths.py
   tests/test_delete_frames.py tests/test_client_reuse.py tests/test_audio_upload.py` (a
   different, deliberately-scrambled order from the default) and getting 46/46 green. Not
   touching these files would have left the *whole suite* order-dependent and silently flaky —
   a materially worse outcome than five small, mechanical, disclosed edits.
3. **What actually changed.** In every case, only the *mocking technique* changed — from
   patching the constructor to patching `.post()` on the real `httpx.AsyncClient` class, exactly
   the pattern already used elsewhere in this same suite (`test_pubsub_push.py`,
   `test_audio_quota.py`, `test_audio_upload.py`, `test_pipeline_integration.py`). No assertion
   was weakened, removed, or skipped. One assertion was *updated* to match new, correct
   behavior rather than weakened: `test_delete_frames.py::
   test_process_job_attaches_id_token_when_agent_auth_enabled` asserted the exact `post_kwargs`
   dict sent to the agent; it now also expects the explicit `"timeout":
   job_runner._AGENT_TIMEOUT_SECONDS` key, since per-call timeouts are now passed explicitly on
   `.post()` instead of being implicit in the old per-call constructor (the issue's own
   requirement — "keep per-call timeouts configurable"). `test_pipeline_integration.py`'s
   `fake_post(self, path, json=None)` gained `**_kwargs` so the new `timeout=` argument doesn't
   raise `TypeError` — a pure signature widening, no behavior asserted differently.

**No other deviations.** `deps.py` was left untouched (see Implementation summary). No timeout
*values* were changed anywhere. No file outside the allowlist plus the five test files above
was touched.

## Live-stack verification

Real Redis (Docker, reused `deepfake-final-redis`), real agent process (`:8002`,
`agent/.env` with `GEMINI_API_KEY=placeholder-invalid-key-for-90-verification` — no real
`GEMINI_API_KEY` is available in this environment, same precedent #89 established; `GCS_BUCKET`
intentionally left unset on both agent and backend so this run never touches the real
production `odin-frames` bucket, since ADC in this environment resolves to an unrelated GCP
project, not `odin-deepfake`), real backend process (`:8003`, `CHECK_FIRST_ENABLED=false`,
`USER_DB_ENABLED=false`). `agent/.env`/`backend/.env` were created only for this run,
gitignored, and removed afterward (see Cleanup).

### Acceptance criterion 1 — sequential jobs reuse one connection, with a measurable latency drop on calls 2-5

Two complementary measurements:

**(a) Backend->agent leg isolated from Gemini's own latency.** `/v1/videos/{id}/audio` calls
Gemini for real and its timing is dominated by Google's network round trip (observed
119ms-676ms per call below), which is not what this issue is about. To isolate the
backend->agent leg itself, a direct script (`process_job` against the real running agent, with
an empty-frames payload that the agent rejects at validation *before* any GCS or Gemini work —
`agent/src/deepfake_grid_analyzer/s3_batch.py`'s `parse_s3_batch_request` raises immediately on
`frames: []`) was run twice, 5 sequential calls each:

```
$ uv run python3 measure_frames_latency.py   # run 1
call=1 elapsed_ms=23.44 handled=False status=queued error=''
call=2 elapsed_ms=2.41  handled=False status=queued error=''
call=3 elapsed_ms=2.25  handled=False status=queued error=''
call=4 elapsed_ms=2.21  handled=False status=queued error=''
call=5 elapsed_ms=2.05  handled=False status=queued error=''

$ uv run python3 measure_frames_latency.py   # run 2 (fresh process, fresh client)
call=1 elapsed_ms=16.59 handled=False status=queued error=''
call=2 elapsed_ms=2.94  handled=False status=queued error=''
call=3 elapsed_ms=2.61  handled=False status=queued error=''
call=4 elapsed_ms=2.60  handled=False status=queued error=''
call=5 elapsed_ms=2.59  handled=False status=queued error=''
```

Consistent, reproducible pattern across two independent runs: call 1 (pays the TCP connect —
loopback here, so no real handshake latency, but still the cost of establishing the connection
and warming up the pool) costs 7-10x more than calls 2-5, which land in a tight ~2-3ms band once
the connection is warm. Every response was a real HTTP round trip to the real agent process
(`agent HTTP 422 ... "frames must be a non-empty array"`, logged by `job_runner.py`'s existing
warning line).

**(b) Socket-level proof against the real backend server** (not the script above — the actual
uvicorn process a real scan would hit), after 5 real `curl` calls to `/v1/videos/{id}/audio`:

```
$ lsof -nP -p 32692 | grep -E "8002|ESTABLISHED|CLOSE_WAIT"
python3.1 32692 sou-hardo ... TCP 127.0.0.1:65421->127.0.0.1:8002 (CLOSE_WAIT)
```

Exactly **one** socket to the agent after 5 calls, not 5 — direct proof at the OS level that the
backend is not opening (and leaking) a new TCP connection per request.

**(c) End-to-end real audio calls** (backend -> agent -> real `generativelanguage.googleapis.com`,
rejected for the placeholder key, exactly #89's established precedent):

```
call=1 http_code=502 time_total=0.691s   (cold: first real call after startup)
call=2 http_code=502 time_total=0.215s
call=3 http_code=502 time_total=0.126s
call=4 http_code=502 time_total=0.538s   (Gemini-side variance, not backend->agent)
call=5 http_code=502 time_total=0.125s
```

Backend log line per call (`deepfake_grid_analyzer.server`) confirms every one of these is a
real `POST https://generativelanguage.googleapis.com/.../generateContent` returning a real
`400 Bad Request` (invalid key) — a genuine end-to-end round trip, not a stub.

### Acceptance criterion 2 — no socket or thread leak across a lifespan start/stop cycle

```
$ kill -TERM 32692
INFO:     Shutting down
INFO:     Waiting for application shutdown.
INFO:     Application shutdown complete.
INFO:     Finished server process [32692]
$ kill -0 32692; echo $?
1   # process is gone
$ lsof -nP -iTCP:8003
(empty -- no listener left behind)
```

No `Task was destroyed but it is pending` warnings, no unclosed-session warnings, no traceback
of any kind in the shutdown log — a clean `close_agent_client()` -> `job_store.close()` ->
`close_pool()` sequence. Thread count on the backend process stayed flat across the whole run
(**7 threads before any request, 8 after 13+ requests across curl + two script runs** — the
single expected increase from the lazily-created S3 executor, not unbounded growth). Agent
thread count stayed flat at **4** throughout, despite 13 real requests hitting it from three
different client processes.

### Acceptance criterion 3 — a second scan after startup still works (the classic prematurely-closed-client symptom)

Full stop/start cycle against the real stack, then two real audio calls on the *new* process:

```
$ kill -TERM 32692                      # graceful shutdown, confirmed clean above
$ uv run deepfake-backend &             # fresh process (34518), fresh lifespan
INFO:     Application startup complete.
$ curl ... /v1/videos/verify-video-r1/audio ...
restart-call=1 http_code=502 time_total=0.545s
$ curl ... /v1/videos/verify-video-r2/audio ...
restart-call=2 http_code=502 time_total=0.141s
$ lsof -nP -p 34518 | grep 8002
python3.1 34518 sou-hardo ... TCP 127.0.0.1:50184->127.0.0.1:8002 (ESTABLISHED)
```

Both calls succeed in reaching the agent and Google (502 = real Gemini rejection, not a client
lifecycle error), the second call is markedly faster than the first (0.141s vs 0.545s, same
warm-connection pattern as before the restart), and exactly one socket exists to the agent
after both calls — the new process's client was created fresh at its own startup and works
immediately, with no trace of the previous process's (already-closed) client. This is the
direct live proof against #90's stated highest risk: a client closed anywhere other than its
own process's teardown, or leaked across a restart, would have made this second call fail
100% of the time rather than merely return a (real, expected) 502.

### Acceptance criterion 4 — a full real scan completes end to end

Every `curl` call above completed the full pipeline: backend receives the request, reserves
Gemini quota in real Redis, calls the real agent over the shared client, the agent calls real
Google Gemini, gets a real rejection for the invalid key, and the backend reconciles quota and
returns a real `502` to the caller — exactly the same "pipeline completed end to end; a real
4xx/5xx from Gemini via the agent still counts" standard #89 established, since no valid
`GEMINI_API_KEY` is available in this environment. The frames/GCS half of a full scan
(`/v1/videos/{id}/frames` -> real GCS upload) was **not** exercised live, deliberately: doing so
would require writing to the real production `odin-frames` bucket (this environment's ADC
resolves to an unrelated GCP project, not `odin-deepfake`, and no other GCS access was
sanctioned for this dispatch). That code path's connection-reuse behavior for `process_job` is
identical to the audio path's (same `get_agent_client` accessor) and is proven directly by (a)
the isolated backend->agent timing measurement above, which uses `process_job` against the real
agent, and (b) `test_client_reuse.py`'s
`test_process_job_constructs_client_once_across_sequential_calls` /
`test_process_job_and_analyze_audio_share_the_same_client`.

## Cleanup

`agent/.env` and `backend/.env` (both created only for this live run, gitignored, never
committed) were removed and the full backend suite re-run to confirm no local-env leakage:
**171 passed, 16 skipped**, matching the automated-suite run above.
