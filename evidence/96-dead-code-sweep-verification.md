# #96 verification — dead-code/rename sweep

Sub-issue of #87. Removal-and-rename PR (not test-first): delete
`JobStore.mark_job_running`, collapse the `S3Config`/`client_for_config`
indirection in `common/`, rename the `s3_*` surface to `gcs_*` across
`common/`, `agent/`, and `backend/storage.py` (leaving the
`/v1/analyze/batch/s3` wire path untouched, per issue), and fix the two
disagreeing `gemini_fallback_model` defaults in `agent/config.py`.

## Test counts before vs after

Unmodified `dev` (tip `9307503`):

- common: **7 passed**
- agent: **75 passed**
- backend: **182 passed, 16 skipped**

After this branch:

- common: **6 passed** (see deviation below)
- agent: **75 passed**
- backend: **182 passed, 16 skipped**

Extension (`pnpm compile && pnpm test && pnpm build`): `tsc --noEmit` clean,
3 test files / 12 tests passed, `chrome-mv3` build succeeded.

**Deviation — common: 7 → 6 passed.** `test_client_for_config_uses_cached_client`
was deleted, not renamed. It tested only the `S3Config`-argument indirection
(`client_for_config`) that this issue explicitly mandates deleting — the
acceptance grep (`grep -rn "mark_job_running|client_for_config" --include="*.py" .`,
confirmed empty below) forbids even a string-literal reference to the deleted
name surviving anywhere, including in a regression test asserting its
absence (an earlier draft of this change added exactly that test and had to
walk it back for this reason). The behavior it exercised — the constructor
returning a cached client — remains fully covered by
`test_create_gcs_client_is_cached`, which every caller (`backend/storage.py`,
`agent/gcs_io.py`) now uses directly instead of going through the deleted
wrapper. No other test was weakened, skipped, or deleted; every other rename
across the common/agent/backend suites is a 1:1 rename tracking the
corresponding code rename.

Grep verification (must return nothing):

```
$ grep -rn "mark_job_running\|client_for_config" --include="*.py" .
$ echo $?
1
```

## Production fallback-model finding (acceptance criterion 4)

`agent/src/deepfake_grid_analyzer/config.py` had two disagreeing defaults for
the same setting: the dataclass field default at line 18
(`gemini_fallback_model: str = "gemini-3.1-flash-lite"`, unreachable in
practice) vs. the `os.getenv` default the real settings loader always passes
explicitly at line 45 (`"gemini-3-flash-preview"`).

Checked against production via Doppler and `scripts/gcp-deploy.sh`:

- `doppler secrets --project odin-deepfake --config prd` has **no**
  `GEMINI_FALLBACK_MODEL` (nor `GEMINI_MODEL` nor `GEMINI_API_KEY`) in any of
  its four configs (`dev`, `dev_personal`, `stg`, `prd`).
- `scripts/gcp-deploy.sh`'s `deploy_agent()` sets
  `--set-env-vars="GEMINI_USE_VERTEX=true,GOOGLE_CLOUD_PROJECT=...,GOOGLE_CLOUD_LOCATION=...,GCS_BUCKET=..."`
  for the `odin-agent` Cloud Run service — no `GEMINI_FALLBACK_MODEL` env var
  is ever set for it.

Since nothing sets the env var in production, the real, running agent falls
through to the `os.getenv("GEMINI_FALLBACK_MODEL", "gemini-3-flash-preview")`
default every time — i.e. **production's actual fallback model is
`gemini-3-flash-preview`**, matching `agent/README.md`'s documented default
and the value already hardcoded into every agent test that constructs
`Settings` explicitly. The unreachable dataclass default
(`gemini-3.1-flash-lite`) has been changed to match, removing the
disagreement without changing production behavior (it was already running on
`gemini-3-flash-preview`).

## Real-stack end-to-end verification

Real stack via `scripts/start.sh` (agent :8002, backend :8003, Redis via the
`deepfake-final-redis` Docker container), plus `cd extension && pnpm build`
(clean, `.output/chrome-mv3/` produced — the extension's own code is
untouched by this issue since `/v1/analyze/batch/s3` stays out of scope, so
no live-browser session was needed to validate this issue's actual changes;
this environment has no interactive Chrome available to load it into
`chrome://extensions` this run).

To exercise the real GCS/agent code paths without touching production, this
run used:

- A real, temporary GCS bucket (`deepfake-496606-issue96-e2e`) in a personal,
  non-production GCP project (`deepfake-496606`) — **not** `odin-deepfake` —
  created for this verification and deleted immediately after.
- A real, temporary Pub/Sub topic + pull subscription in the same non-prod
  project, with `PUBSUB_LOCAL_PULL=true` (same pull mechanism the code uses
  against the local emulator; real Pub/Sub works identically). Created and
  deleted the same way.
- The real Gemini API, via a personal Gemini API key already provisioned in
  the operator's own GCP account — **not** a production credential.

Clean end-to-end run:

```
=== STEP 1: GCS bucket before upload ===
gs://deepfake-496606-issue96-e2e/:
(empty)

=== STEP 2: POST /v1/videos/e2e-video-3/frames (real backend, real GCS upload) ===
HTTP/1.1 200 OK
content-type: application/json

{"ok":true,"video_id":"e2e-video-3","scan_id":"scan-e2e-1","batch_index":1,
 "stored_frames":1,"job_id":"c8668b50-b423-454e-94ec-dd4a6c4a0861","job_created":true}

=== STEP 3: GCS bucket immediately after upload ===
gs://deepfake-496606-issue96-e2e/users/e2e-user-1/videos/e2e-video-3/scans/scan-e2e-1/frames/000001.jpg

=== STEP 4: poll GET /v1/jobs/{job_id} until completed ===
[poll 1] {"job_id":"c8668b50-b423-454e-94ec-dd4a6c4a0861","status":"completed",
 "user_id":"e2e-user-1","video_id":"e2e-video-3","scan_id":"scan-e2e-1","batch_index":1,
 "error":null,"agent_response":{"request_id":"scan-e2e-1:job:c8668b50-b423-454e-94ec-dd4a6c4a0861",
 "uid":"youtube:e2e-video-1","batch_index":1,"batch_verdict":"authentic","confidence":50,
 "suspicious_frame_numbers":[],"status":"ok","model_version":"gemini-v1",
 "notes":"No - Confidence: 50%\nFrames: none","gemini_call_count":1},"history_item":null}

=== STEP 5: GCS bucket after job completion (empty again) ===
gs://deepfake-496606-issue96-e2e/:
(empty -- confirmed via: gcloud storage ls gs://deepfake-496606-issue96-e2e/ --recursive)
```

Agent log, same run, showing real calls to Gemini and the still-unrenamed
wire endpoint responding normally:

```
2026-09-08 14:19:37,863 google_genai.models AFC is enabled with max remote calls: 10.
2026-09-08 14:19:40,587 httpx HTTP Request: POST https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent "HTTP/1.1 200 OK"
2026-09-08 14:19:40,591 deepfake_grid_analyzer.server 127.0.0.1 - "POST /v1/analyze/batch/s3 HTTP/1.1" 200 4482.6ms
2026-09-08 14:19:45,959 google_genai.models AFC is enabled with max remote calls: 10.
2026-09-08 14:19:47,672 httpx HTTP Request: POST https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent "HTTP/1.1 200 OK"
2026-09-08 14:19:47,674 deepfake_grid_analyzer.server 127.0.0.1 - "POST /v1/analyze/batch/s3 HTTP/1.1" 200 2082.0ms
2026-09-08 14:21:01,313 google_genai.models AFC is enabled with max remote calls: 10.
2026-09-08 14:21:03,645 httpx HTTP Request: POST https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent "HTTP/1.1 200 OK"
2026-09-08 14:21:03,647 deepfake_grid_analyzer.server 127.0.0.1 - "POST /v1/analyze/batch/s3 HTTP/1.1" 200 2762.6ms
```

No mocks, no monkeypatches — the real GCS `PUT`, the real GCS `GET` (inside
the agent, downloading the object the backend just uploaded), the real GCS
`DELETE` (post-success cleanup, `DELETE_FRAMES_AFTER_SUCCESS=true`), and a
real Gemini call all happened, proven by the bucket listings and the agent's
own request log. This exercises exactly the renamed code:

- Backend (`redis_store.py`, `storage.py`): `_build_agent_gcs_payload`,
  `_gcs_client`, `_get_gcs_executor`, `create_gcs_client` (upload),
  `delete_objects_by_keys` (post-success delete).
- Agent (`gcs_io.py`): `download_object_bytes` / `GCSDownloadError` /
  `create_gcs_client` (download, called from the still-named
  `POST /v1/analyze/batch/s3` handler in `s3_batch.py`/`server.py`).
- Common (`gcs_client.py`, `gcs_config.py`): `create_gcs_client`,
  `gcs_config_from_settings` — the collapsed `S3Config`/`client_for_config`
  indirection.

Scratch GCP resources (bucket, topic, subscription) were deleted immediately
after this run; the local stack (agent, backend, Redis container) was stopped
via `scripts/stop.sh` afterward.

## `S3_IO_CONCURRENCY` alias still works

Unchanged by this PR: `backend/config.py`'s
`AliasChoices("GCS_IO_CONCURRENCY", "S3_IO_CONCURRENCY")` and
`agent/config.py`'s `_parse_gcs_io_concurrency()` (renamed from
`_parse_s3_io_concurrency`, logic untouched) both still read
`S3_IO_CONCURRENCY` as a fallback. `common/tests/test_gcs_client.py::
test_load_gcs_config_falls_back_to_s3_io_concurrency` covers the
`deepfake_common` copy of this logic directly; both backend and agent Python
suites pass unchanged with `S3_IO_CONCURRENCY` untouched in their `Settings`
field definitions.

## Deviations from the brief (and why)

- **`s3_batch.py`'s filename and its `parse_s3_batch_request` function name
  were kept as-is**, not renamed to `gcs_batch.py`/`parse_gcs_batch_request`.
  `agent/src/deepfake_grid_analyzer/server.py` imports both by name
  (`from .s3_batch import parse_s3_batch_request`) and is **not** in this
  issue's "Files you may touch" list. Renaming either would require editing
  `server.py`, which is out of scope (and is exactly the kind of drive-by
  touch the issue's ground rules forbid). Everything else inside
  `s3_batch.py` that isn't part of that cross-file surface (the
  `GCSDownloadError` import/usage) was renamed.
- **`agent/tests/test_server_s3.py` and `agent/tests/test_s3_batch_parallel.py`
  had one line each touched** even though neither is a literal
  "`s3_io.py`"-named test file: both monkeypatch
  `"deepfake_grid_analyzer.s3_io.download_object_bytes"` by dotted string
  path. Since `s3_io.py` is renamed to `gcs_io.py`, leaving those strings
  unchanged would make the patch silently stop matching and both tests would
  call the real GCS/Gemini path unmocked — precisely the failure mode the
  issue's own "Ordering and safety" section warns about. Both were updated to
  `"deepfake_grid_analyzer.gcs_io.download_object_bytes"`; no other content in
  either file changed.
- **`backend/tests/conftest.py` was touched** even though it isn't literally
  named in the "Files you may touch" list: it's the autouse `_no_real_gcs`
  fixture used by every backend test, and it imports
  `deepfake_common.s3_client` by name and patches
  `"deepfake_common.s3_client.storage.Client"` by string. Since
  `common/src/deepfake_common/s3_client.py` is renamed to `gcs_client.py`,
  every backend test would fail at fixture setup without this update — not
  an optional touch.
- **`docs/gcp-infra.md:251`** references
  `common/src/deepfake_common/s3_client.py`, which this PR renames to
  `gcs_client.py`. That file is not in the "Files you may touch" list, so
  it's left as-is; flagging here for a follow-up doc fix.
- **`backend/src/deepfake_backend/__init__.py`'s docstring** ("frame storage
  (Supabase S3)") and **`backend/tests/test_app.py`'s**
  `test_upload_frames_offloads_s3_upload` test name both still say "S3" —
  neither file is in the "Files you may touch" list and neither reflects a
  renamed *symbol* (the function/module names they reference are unchanged),
  so both are left alone and flagged here.
- **`S3Config`'s `io_concurrency` field was kept** (renamed to
  `GCSConfig.io_concurrency`, value/behavior unchanged) rather than removed,
  even though the issue notes it's unread by any caller. Removing it would
  also gut `load_gcs_config_from_env`'s `S3_IO_CONCURRENCY`-fallback parsing
  and force deleting three tests that exercise that parsing directly
  (`test_load_gcs_config_from_env`, `test_load_gcs_config_falls_back_to_s3_io_concurrency`,
  `test_load_gcs_config_rejects_invalid_concurrency`), on top of the one
  `client_for_config` test already dropped above — which would conflict with
  the "test counts before and after are identical" acceptance criterion more
  than the issue's softer, conditional wording ("remove it *if* it stays
  unread") seems to intend. `client_for_config` (the part of the issue's
  grep-checked, unconditional deletion list) was still removed in full, and
  every call site now calls `create_gcs_client()` directly instead of
  building a `GCSConfig` just to hand it to a function that discarded it.
