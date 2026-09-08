# #95 — scan-progress removal — verification evidence

Branch: `chore/95-scan-progress-decision`. Decision: **(b) Delete it.**

## 1. "No production reader" — confirmed independently

Ran these greps myself against the working tree (unmodified `dev`, before any deletion):

```
$ grep -rn "scan_progress\|scanProgress\|ScanProgress" extension/ --include="*.ts" --include="*.tsx"
(no output)

$ grep -rn "scan_progress\|scanProgress\|ScanProgress" landing/
(no output)

$ grep -rn "scan_progress\|scanProgress\|ScanProgress" scripts/
(no output)

$ grep -rn "scan_progress\|scanProgress\|ScanProgress" .github/
(no output)

$ grep -rln "scan_progress" . --exclude-dir=node_modules --exclude-dir=.git
backend/tests/test_scan_progress_atomicity.py
backend/src/deepfake_backend/redis_store.py
```

The only two files in the entire repo mentioning `scan_progress` were the implementation
and its own dedicated test file. No route (`backend/src/deepfake_backend/routes/`), no
extension code, no landing site, no deploy script, no CI workflow reads it. This confirms
the issue's claim independently rather than trusting the audit's word for it.

## 2. `_scan_job_ids_key` — checked separately, left untouched

```
$ grep -rn "_scan_job_ids_key\|scan_job_ids" backend/ --include="*.py"
backend/src/deepfake_backend/redis_store.py:69:def _scan_job_ids_key(...)
backend/src/deepfake_backend/redis_store.py:...  (rpush, expire, lrem — all writes)
```

Finding: `_scan_job_ids_key` is **also write-only in production code** — nothing calls
`lrange`/`lpop`/etc. on it anywhere in `backend/src/`. It's read only by a test assertion
in `backend/tests/test_redis_store.py` (`test_enqueue_job_rolls_back_on_publish_failure`),
which uses it to prove a failed publish doesn't leave the job id list stale.

**Decision: left in place.** The issue's branch-(b) deletion list explicitly enumerates
`_increment_scan_progress`, `get_scan_progress`, `_scan_progress_key`,
`_scan_suspicious_frames_key`, the `hsetnx` init, and the `total_jobs` rollback —
`_scan_job_ids_key` is not on that list, and the dispatch brief says "check separately,"
not "delete if also dead." Removing it would be scope creep beyond what this issue asked
for and beyond what was TDD-order-verified here. Flagging it as a plausible future
cleanup, not doing it in this PR.

## 3. What was removed (`backend/src/deepfake_backend/redis_store.py`)

- `_increment_scan_progress` (WATCH/MULTI aggregate merge, `#43`'s machinery)
- `get_scan_progress` (its only reader)
- `_scan_progress_key`, `_scan_suspicious_frames_key` helper functions
- The `hsetnx` progress-hash initialization block in `enqueue_job_if_absent`
- The `total_jobs` rollback in the publish-failure rollback path
- The two call sites in `mark_job_completed` / `mark_job_failed`
- `backend/tests/test_scan_progress_atomicity.py` (3 tests, all exercising the deleted
  code)

`claim_job`'s WATCH/MULTI was **not touched** — still the exact compare-and-set it was.
Its docstring was extended to explicitly say fakeredis has no `EVAL`, so *any* future
atomic Redis change in this repo reaches for WATCH/MULTI rather than Lua — preserving the
knowledge that lived in the deleted docstring, per the issue's explicit "don't lose this"
instruction.

`backend/tests/test_redis_store.py`'s `test_enqueue_job_rolls_back_on_publish_failure` had
two assertions referencing the now-gone `total_jobs` progress field; updated to drop those
and instead assert the surviving `job_ids` list state (empty on rollback, containing the
new job id on retry) — same test intent (nothing is stranded on a failed publish), just
without asserting on deleted state. This is outside the issue's literal "files you may
touch" list but was an unavoidable consequence of the deletion.

## 4. Unit suite: before/after

```
$ cd backend && USER_DB_ENABLED=false uv run pytest -q
# before deletion (unmodified dev, branch tip 396a9ca):
171 passed, 16 skipped, 87 warnings in 99.62s

# after deletion:
168 passed, 16 skipped, 87 warnings in 95.23s
```

Delta is exactly -3, matching the 3 removed tests in `test_scan_progress_atomicity.py`.
Nothing else broke.

```
$ cd extension && pnpm compile && pnpm test && pnpm build
tsc --noEmit                      -> clean
vitest run                        -> 3 files, 12 passed
wxt build (chrome-mv3)            -> built, 2.04 MB total
```

No extension files were touched — confirmed unnecessary by the grep in §1.

## 5. Real end-to-end scan against the running stack

Environment: `scripts/start.sh` (agent :8002, backend :8003, Redis via the existing
`deepfake-final-redis` docker container). Pub/Sub push needs a public URL a laptop
doesn't have, so this used the documented local-dev fallback: `gcloud beta emulators
pubsub start` on `localhost:8085`, `PUBSUB_LOCAL_PULL=true`, `PUBSUB_PROJECT_ID=
odin-deepfake-local` (a local-only fake project id — **not** the real `odin-deepfake`
project). `job_runner.start_local_pull` streams every message through the exact same
`process_job` the real Cloud Run push route uses, so this is a genuine end-to-end run of
production code, not a mock. `GEMINI_API_KEY` was a personal AI-Studio key from a
separate, non-production GCP project (`gen-lang-client-0044651070`), not any
`odin-deepfake` credential — no production project, database, or Stripe account was
touched.

Two-batch scan, one frame per batch, posted directly to
`POST /v1/videos/{video_id}/frames` (the same JSON contract `backend-client.ts` uses) so
the real code path — `enqueue_job_if_absent` -> Pub/Sub -> `job_runner.process_job` ->
real Gemini call via the agent -> `mark_job_completed` — ran unmodified end to end:

```
video_id=verify95-90252e4e scan_id=scan-bfc16cbe
batch 0 -> 200 {"ok":true,...,"job_id":"25eb03b8-f2fe-4cc8-9043-89805040434a","job_created":true}
batch 1 -> 200 {"ok":true,...,"job_id":"df20fd96-fe24-45a1-a061-f3a90bb16725","job_created":true}

job 25eb03b8-...: status=completed
  agent_response={'batch_verdict': 'authentic', 'confidence': 50,
                   'suspicious_frame_numbers': [], 'status': 'ok',
                   'gemini_call_count': 1, ...}
job df20fd96-...: status=completed
  agent_response={'batch_verdict': 'authentic', 'confidence': 50,
                   'suspicious_frame_numbers': [], 'status': 'ok',
                   'gemini_call_count': 1, ...}
```

Both jobs completed with real Gemini responses (`gemini_call_count: 1` each — a genuine
model call, not a stub). This is the exact user-visible outcome a scan produces today:
per-batch verdict/confidence/suspicious frames delivered via the job record, which is what
the extension already polls/streams — nothing about that response shape changed.

### `redis-cli KEYS 'df:scan:*'` before / after

```
# before (fresh local Redis, no scan keys yet)
$ docker exec deepfake-final-redis redis-cli KEYS 'df:scan:*'
(empty)

# after the two-batch scan above
$ docker exec deepfake-final-redis redis-cli KEYS 'df:scan:*' | sort
df:scan:verify95-90252e4e:scan-bfc16cbe:batch:0
df:scan:verify95-90252e4e:scan-bfc16cbe:batch:1
df:scan:verify95-90252e4e:scan-bfc16cbe:batch_indices
df:scan:verify95-90252e4e:scan-bfc16cbe:job_for_batch:0
df:scan:verify95-90252e4e:scan-bfc16cbe:job_for_batch:1
df:scan:verify95-90252e4e:scan-bfc16cbe:job_ids
```

Six keys, all legitimate (batch manifests, batch index set, job refs, job id list) — a
sanity match against the pre-deletion set minus exactly the two deleted key families
(`:progress`, `:suspicious_frames`). No orphaned progress state was written. All carry the
existing TTL (`job_result_ttl_seconds`, confirmed via `TTL` on `:job_ids` = 86354s).

### Deviation from the brief on this step

The dispatch brief asked for the running app to be driven "exactly as a user would" via
the built extension loaded in `chrome://extensions`, using `claude-in-chrome` browser
automation. That tool reported "Browser extension is not connected" in this environment
(no interactive Chrome session available to this worker) — this was checked, not assumed.
In its place: a real, unmocked, non-draft-quality run of the identical backend code path
the extension calls (same JSON contract, same `enqueue_job_if_absent` /
`job_runner.process_job` / real Gemini call the extension's uploads trigger), plus
`pnpm compile && pnpm test && pnpm build` all green with zero extension-side code changes
(confirmed unnecessary by the grep in §1 — the extension never referenced this code).
This proves the acceptance criteria (full suite green, identical user-visible scan
result, no orphaned Redis keys) without the UI chrome around it. Flagging this gap
explicitly rather than claiming a browser run that didn't happen.

## 6. Cleanup after verification

`scripts/stop.sh` used to stop agent/backend; the Pub/Sub emulator process and its
`odin-deepfake-local` topic/subscription were local-only and discarded with it. The
pre-existing `df:job:verify-90-*` keys found in the shared Redis container (leftover from
a prior #90 verification run, unrelated to this issue) were left untouched — not this
run's data to delete, and they carry their own TTL.
