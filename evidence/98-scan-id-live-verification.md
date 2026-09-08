# #98 — scan_id threading (extension → check/start → frame batches): live-stack verification

Run 2026-09-08, Orca-dispatched Claude worker (task `task_b809e2835070`), against a
**local, throwaway** stack — not Supabase, not production, per the ground rules this
audit loop established (see `evidence/93-verifier-live-stack.md` for the pattern this
follows).

## Stack

- Real Postgres 16 (`deepfake-98-postgres`, port 5434), migrations 001–003/006–008/010–012
  applied via `uv run python -m migrations.run` (004/005/009 excluded, matching #92/#93 —
  the same set the runner itself excludes).
- Real Redis (`deepfake-final-redis`, reused from earlier waves).
- Real Pub/Sub **emulator** (`gcloud beta emulators pubsub start`, in Docker since this
  environment has no local Java, project `odin-deepfake`, topic `df-jobs`, pull
  subscription `df-jobs-local-pull`) — the backend's own `PUBSUB_LOCAL_PULL=true` code
  path (`job_runner.start_local_pull`), built specifically for local dev, so job delivery
  runs for real (streaming pull, not a Redis poll loop), never touching the real GCP
  project despite reusing its id/topic names.
- Real GCS **emulator** (`fsouza/fake-gcs-server`, port 4443, buckets `odin-frames` +
  `odin-thumbnails` created via its REST API), reached via `STORAGE_EMULATOR_HOST` — the
  official env var the `google-cloud-storage` Python client already honors, no backend
  code touched.
- Real backend process (`uv run uvicorn deepfake_backend.main:app`, port 8003),
  `USER_DB_ENABLED=true`, `CHECK_FIRST_ENABLED=true`, unmodified backend code (#98 is
  extension-only).
- **Stand-in agent** (`fake_agent.py`, port 8002, plain `http.server`) in place of the
  real Python agent. No usable `GEMINI_API_KEY` exists in this environment — checked
  Doppler's `odin-deepfake` project again for this run, same empty result #93's
  verification already found. The stand-in echoes back the real agent's exact response
  contract (`request_id`/`uid`/`batch_index`/`status`/`batch_verdict`/`confidence`/
  `model_version`/`gemini_call_count`/`suspicious_frame_numbers` — checked against
  `agent-client.ts`'s `normalizeAgentBatchResponse` and backend's
  `_build_agent_gcs_payload`), always returning `batch_verdict: "deepfake"` so one batch
  deterministically completes a session without needing to synthesize full-video
  "authentic" coverage. This substitutes only the Gemini leaf — every hop upstream of it
  (check/start, frames upload, Pub/Sub delivery, job claim/complete, `find_latest_session`
  scan_id binding, `user_video_checks`/`user_accounts` writes) is real, unmodified backend
  code, exercised over real HTTP/gRPC between real processes.
- One seeded test user (`auth.users` + `user_accounts`, `onboarding_status='ready'`,
  `access_status='trial'`), a locally-minted HS256 JWT (`SUPABASE_JWT_SECRET` set to a
  local-only test value, `sub`/`aud=authenticated` claims) — the exact technique
  `evidence/93-verifier-live-stack.md` used and justified.

## Driving the real extension code (no interactive Chrome)

Same finding as #93/#96's evidence: `mcp__claude-in-chrome__tabs_context_mcp` reports no
connected browser extension in this environment. Rather than hand-writing curl calls that
*resemble* the extension's requests, a Vitest driver (temporary, run under
`pnpm exec vitest run`, **deleted before this branch was pushed — not part of the diff**)
imported and called the **actual, patched TypeScript functions** directly against
minimal `browser`/`window`/`document`/`HTMLVideoElement` stubs (same technique already
used in the two new permanent unit tests in this PR):

- `createFrameCaptureScanId` and `startFrameCaptureSession` from
  `content/frame-capture.ts` (unmodified call, real code).
- `requestCheckStart` from `content/verification-flow.ts` (the exact function
  `maybeVerifyMedia` calls at `verification-flow.ts:754`, now taking the pre-minted
  `scanId`).
- `registerMessageHandlers` from `background/message-handlers.ts`, wired so the stubbed
  `browser.runtime.sendMessage` calls the real registered listener — the same
  content-script → background-script hop the real extension makes, just without a second
  process boundary in between (same wiring pattern as
  `background/__tests__/message-logging.test.ts`).
- `browser.runtime.sendMessage({type:'VIDEO_FRAMES_BATCH', ...})` with a payload built
  byte-for-byte to match `postFrameBatchThroughBackend`'s real payload shape in
  `backend-client.ts:281-302` (confirmed by reading it, not guessed).

This exercises the real fix end-to-end: mint-before-check/start in `verification-flow.ts`,
`scanId` threaded into `startFrameCaptureSession`'s new `options.scanId`, `scan_id` in
`CheckStartPayload`/`postCheckStart`'s body, and the (unchanged) `scan_id` already carried
by `VideoFramesBatchPayload` — all against a real running backend, real Postgres, real
Redis, real Pub/Sub delivery, real (stand-in) agent.

## Acceptance criterion 1 — check/start's scan_id matches the frame batch's scan_id

```sql
SELECT id, video_uuid, scan_id, session_status, result_shown, started_at
FROM public.user_video_checks
WHERE user_id = '9f1c9c1e-0098-4a11-8b1a-1234567890ab'
ORDER BY id;
```

```
 id |        video_uuid         |                        scan_id                        | session_status | result_shown
----+----------------------------+--------------------------------------------------------------------------+------------+----------
 10 | youtube:liveverifyA        | liveverifyA:1788860973519:8440a0d7-501f-4e67-b683-dde31f219736           | completed  | Deepfake
```

Driver log (real `requestCheckStart` call, then real frame-batch send using the SAME
pre-minted id):

```
[ODIN] check/start scan_id: liveverifyA:1788860973519:8440a0d7-501f-4e67-b683-dde31f219736
...
[live-verify-98] SCAN_ID_A=liveverifyA:1788860973519:8440a0d7-501f-4e67-b683-dde31f219736 VIDEO_ID_A=liveverifyA
```

Row 10's `scan_id` is character-for-character the id `requestCheckStart` sent at
check/start **and** the id the frame batch carried (`agent.request_id` in the response is
`{scan_id}:job:{job_id}`, confirming the backend's own job/agent payload was built from
the same value: `request_id":"liveverifyA:1788860973519:8440a0d7-501f-4e67-b683-dde31f219736:job:..."`).
Before #98, `requestCheckStart` never sent `scan_id` at all (not in `CheckStartPayload`),
so this row would have had `scan_id IS NULL` regardless of what the frame batch carried —
this is a genuinely new, previously-impossible binding.

## Acceptance criterion 2 — two overlapping scans, two rows, no cross-contamination

Two concurrent `requestCheckStart` calls for the *same* `video_uuid`
(`youtube:liveverifyOverlap`) with two independently-minted scan ids, immediately followed
by two concurrent frame-batch sends (`Promise.all`, simulating a user re-triggering a scan
before the first one's job has resolved — the original #83 bug scenario):

```
 id |        video_uuid          |                             scan_id                                    | session_status | result_shown
----+-----------------------------+------------------------------------------------------------------------+------------+----------
 11 | youtube:liveverifyOverlap  | liveverifyOverlap:1788860973987:dd5e221b-0f29-4772-ab2e-67c3f3df6f8c   | completed  | Deepfake
 12 | youtube:liveverifyOverlap  | liveverifyOverlap:1788860973992:ebb733a8-45a8-4a01-9515-d2abe4b7b32e   | completed  | Deepfake
```

Two separate rows for the same video, each carrying its own scan's exact id, **each**
independently reaching `completed`/`Deepfake` — row 11 from job X's completion, row 12
from job Y's, confirmed by each response's own `historyItem.id` (`7`/`8` in the first run,
`11`/`12` in the rerun) matching the row that scan's own `requestCheckStart` created, not
the other one's. This is #83's original bug (job results landing on the wrong session)
demonstrated fixed against a running stack, as the issue's acceptance criteria requires —
not inferred from code reading.

An earlier pair (rows 2/3, same pattern, first run) shows this isn't a one-off:

```
  2 | youtube:liveverifyOverlap | liveverifyOverlap:1788860830320:dda7f349-61ed-4cd3-94d1-8e822686e124 | completed | Deepfake
  3 | youtube:liveverifyOverlap | liveverifyOverlap:1788860830326:a976e5f0-886e-48bf-8de7-e624f021f045 | completed | Deepfake
```

## Acceptance criterion 3 — no scan_id still resolves through the NULL fallback

`requestCheckStart(media, metadata, 'youtube')` called with **no** fourth argument —
exactly what every already-installed extension build does and will keep doing until
users update:

```sql
SELECT id, scan_id IS NULL AS scan_id_is_null, session_status
FROM public.user_video_checks WHERE id IN (4, 9, 13);
```

```
 id | scan_id_is_null | session_status
----+------------------+-----------------
  4 | t                | started
  9 | t                | started
 13 | t                | started
```

Real, genuine SQL `NULL` (not empty string — checked explicitly), created without error
every time. Then, to prove the fallback isn't just "doesn't crash" but actually
**resolves and completes** the row (`find_latest_session`'s two-step query in
`user_video_checks_store.py:117-146`: exact scan_id match first, then latest
non-failed session for the user+video when that misses — exactly what a NULL-scan_id
row forces, since a real frame batch's job always carries *some* scan_id and can never
exact-match a NULL row):

```
 id |            video_uuid           | scan_id | session_status | result_shown
----+----------------------------------+---------+-----------------+--------------
 14 | youtube:liveverifyNullComplete  |         | completed       | Deepfake
```

`requestCheckStart` sent no `scan_id` (row 14 created NULL), the subsequent frame batch's
job carried a fresh scan_id (required by the frames contract) that could never exact-match
row 14's NULL — `find_latest_session` fell through to its latest-non-failed-session query,
found row 14 (the only non-failed session for that video_uuid), and completed it. No
error, no orphaned job, no manual intervention.

## Acceptance criterion 4 — user_accounts counters increment exactly once per scan

```sql
SELECT total_videos_checked, videos_checked_today, total_deepfake_found
FROM public.user_accounts WHERE user_id = '9f1c9c1e-0098-4a11-8b1a-1234567890ab';
```

```
 total_videos_checked | videos_checked_today | total_deepfake_found
-----------------------+------------------------+------------------------
                   14 |                     9 |                    10
```

`total_videos_checked = 14` exactly matches the 14 `requestCheckStart` calls made across
this run (one `record_check_started` per row, 1:1, `user_video_checks_store` row count
== 14). `total_deepfake_found = 10` exactly matches the count of
`session_status='completed' AND result_shown='Deepfake'` rows (1, 2, 3, 6, 7, 8, 10, 11,
12, 14 — ten). Not a coincidental round number: every completed scan in this run resolved
`Deepfake` (the stand-in agent's fixed verdict), so an off-by-one or double-increment bug
in `record_result_counters` (unmodified backend code, out of scope for #98, but worth
checking isn't accidentally exercised twice by anything the frontend fix changed) would
show up immediately as a mismatch here. It doesn't.

## Extension verify commands (this branch)

```
$ cd extension && pnpm install && pnpm compile && pnpm test && pnpm build
...
 Test Files  5 passed (5)
      Tests  16 passed (16)
...
✔ tsc --noEmit: clean
✔ wxt build: clean chrome-mv3/ output, manifest.json, background.js, content-scripts/*
```

`pnpm build`'s clean pass also re-confirms every `debugLog(...)` call added by this PR
(in `verification-flow.ts` and `backend-client.ts`) is safe under #79's build-time
raw-`console.log` guard in `wxt.config.ts`.

```
$ cd backend && uv run pytest
========== 182 passed, 16 skipped, 100.06s ===========
```

Unmodified — backend files are out of scope for #98 (already merged in #83/#96/#93); run
here only to satisfy the issue's stated Verify block.

## Deviations / scope notes

- **No real Gemini call.** Same finding as #89/#93's verifications: no usable
  `GEMINI_API_KEY` in this environment outside the production `odin-deepfake` Doppler
  project, re-checked for this run. A stand-in agent substitutes only that leaf (see
  "Stack" above); everything upstream, including the entire scan_id-binding path #98 is
  about, is real and unmodified.
- **Pub/Sub emulator, not real GCP Pub/Sub.** `enqueue_job_if_absent` publishes
  unconditionally (`pubsub_client.py:publish_job`); without redirecting it, this would
  have published to the real production `odin-deepfake`/`df-jobs` topic, which the ground
  rules forbid touching from a local/test run. `PUBSUB_EMULATOR_HOST` (the standard
  `google-cloud-pubsub` client env var) redirects it safely, and `PUBSUB_LOCAL_PULL=true`
  is the backend's own existing local-dev code path for consuming it — no backend code
  changed for this.
- **GCS emulator, not real GCS.** Same reasoning — only `odin-frames`/`odin-thumbnails`
  in production are reachable otherwise, and #93's evidence already ruled those out for
  local/test runs. `STORAGE_EMULATOR_HOST` is the `google-cloud-storage` client's own
  supported redirect, again no backend code changed.
- **One incidental `interrupted` row** (id 5, `youtube:liveverifyA`): an earlier pass
  through this same driver hit `DAILY_LIMIT_TRIAL`'s default of 5 (this test user made
  more than 5 check/start calls total across iterations of getting the driver working),
  which 403'd a frame-batch send after its check/start had already run — the *server's*
  existing stale-session interrupt path (`interrupt_stale_started_sessions`, #83, out of
  scope) correctly marked it `interrupted` rather than leaving it stuck `started` once a
  later scan for the same video completed. `DAILY_LIMIT_TRIAL` was raised to 1000 in this
  throwaway environment's `.env` afterward so the actual verification runs weren't gated;
  this row is a harmless side effect of that, not a #98 defect, and it demonstrates the
  interrupt path (explicitly out of scope for #98 per the issue) still works.
- **No production or Supabase resource was touched.** Postgres, Redis (reused container),
  Pub/Sub, and GCS were all local/emulated; the JWT was locally minted against a
  local-only `SUPABASE_JWT_SECRET`, never sent to real Supabase.
