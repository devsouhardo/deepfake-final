# Production readiness plan

Status as of 2026-09-07. Tracks the open work after the GCP migration (#23) and Pub/Sub queue
migration (#35) landed on `dev`. Phases 0–3 are all complete. Phase 3 redeployed the live stack —
`dev` is at `59cf8eb`, all three Cloud Run services are on that tip, `gcp-verify.sh` is clean
(31/31 on real infra checks), a real end-to-end video scan through the extension returns a verdict
(after fixing a missing `pubsub.publisher` IAM grant found by that very test), and the post-traffic
measurements are collected (after fixing `scripts/gcp-measure.sh` itself, which never actually
worked — see Phase 3). #63 (SSE vs polling) stays open under Phase 4/deferred: the measured sample
is real but thin (one person's manual scans), not enough to close the question outright.

---

## Phase 0 — Formalize "parked" (closes half of #55, no cost) — **DONE**

The live `odin-deepfake` deployment had drifted from `dev`: all three Cloud Run services still ran
the pre-Pub/Sub image (`8783aa0`), and Memorystore had been deleted (`gcloud redis instances list`
returns 0 items), so `/healthz` was already failing. That is now intentional rather than accidental.

- [x] Scale the 3 Cloud Run services down / confirm they serve nothing broken.
- [x] Rewrite `docs/gcp-infra.md`'s Memorystore section: record it as deleted, reframe the
      "$35.77/mo" line as "cost when recreated," drop the stale "re-verified on" date.
- [x] Add `scripts/gcp-verify.sh` that diffs live `gcloud` state (images, env vars, Memorystore,
      Pub/Sub audiences) against what `dev` expects, so drift like this is a one-command check.

All three services (`odin-agent`, `odin-backend`, `odin-landing`) were already scaling to zero and
serving nothing functional; `min-instances=0` is now pinned explicitly on each. `gcp-verify.sh`
currently reports **22 PASS / 11 FAIL** — every failure is the expected pre-Phase-3 drift (stale
image, backend missing `PUBSUB_*` / `CHECK_FIRST_ENABLED` / `USER_DB_ENABLED` / `SUPABASE_URL`).

## Phase 1 — CI (#47) — **DONE**

135 tests existed and nothing ran them on a PR. Every merge before this was reviewed by eye.

- [x] Add `.github/workflows/` running `backend`/`agent`/`common` pytest suites.
- [x] Same workflow (or a second one) running `pnpm compile`, `pnpm test`, `pnpm build` in
      `extension/`.
- [x] Land every fix below through this CI, not by eye.

`.github/workflows/ci.yml` runs on PRs into `dev`/`main` and pushes to `dev`: a matrix over
`{common, agent}` × `{3.11}` plus a dedicated `backend` job with a `postgres:16-alpine`
service (added by #59 — the `check_first` concurrency tests exercise real row locking that cannot
be faked), and an extension job. `uv sync --frozen` throughout, so a drifted `uv.lock` fails loudly.

### Still open: branch protection is not wired

CI is **advisory**. Nothing prevents a direct push to `dev` that bypasses it. The API call fails
because the signed-in `Sou-hardo` account has `admin: false` on this repo (GitHub returns 404, not
403, for admin-only endpoints) — the repo is owned by the separate `ledgercross-team` account.

To finish it, either grant `Sou-hardo` admin, or apply from the owner account: require the 4 checks
(`extension`, `python ({common,agent,backend}, 3.11)` — names must match exactly), `strict`
so a PR must be current with its base, 0 required approvals (a solo repo cannot self-approve), and
`enforce_admins: false` to keep a hotfix escape hatch. Note that branch protection on a **private**
user-owned repo requires GitHub Pro.

## Phase 2 — Fix the races Pub/Sub push exposed (P1) — **DONE**

The old single-worker Redis poll loop accidentally serialized everything; Pub/Sub push fan-out
across independently-scaled Cloud Run instances broke that assumption. Landed as three PRs.

- [x] **#43** Scan progress `asyncio.Lock` was per-process — no-ops across instances, scans stuck
      at "pending." Now a WATCH/MULTI compare-and-set mirroring `claim_job`, with
      `suspicious_frame_numbers` in a Redis SET and the per-process locks deleted outright. (Lua was
      not an option: fakeredis has no `EVAL`.) — PR #59
- [x] **#48** `check_first` concurrency races — `upsert_from_batch` materialises the row before
      `SELECT ... FOR UPDATE`, both bare inserts got `ON CONFLICT DO NOTHING`, the swallowed
      exception now logs, and date-boundary logic moved to UTC. — PR #59
- [x] **#44** New `PublisherClient` per published job, and a failed publish stranded the job in
      Redis forever. Client is now `@lru_cache`d; a failed publish rolls back the job hash, ref key,
      `job_ids` entry and `total_jobs` increment so a retry genuinely re-enqueues. — PR #60
- [x] **#45** Agent rebuilt `genai.Client` on every request in Vertex/ADC mode — the cache gate now
      reads `gemini_use_vertex or gemini_api_key`, matching what `gemini_client.py` already used
      internally. — PR #60
- [x] **#46** Agent on stdlib `http.server`: added a 413-before-read `MAX_REQUEST_BYTES` cap,
      chunked body reads, socket timeouts, explicit `Image.MAX_IMAGE_PIXELS`, and restored access
      logging. Hardened in place (option 2); the ASGI move is deferred to #62. — PR #61
- [x] **#49** Unbounded SSE history stream now ends at `CHECK_HISTORY_STREAM_SECONDS` (720s) with a
      per-user cap of 3 returning 429, releasing both the pub/sub connection and the counter on
      abrupt disconnect. — PR #61
- [x] **Follow-up gaps** left open by #48: `user_accounts_store.py`'s `date.today()` moved to UTC,
      and `prepare_for_check_start`'s lost `search_count` increment fixed with a single atomic
      upsert. — PR #65

Every fix was verified to **fail against unmodified `dev` first**, not merely to pass afterwards.

The #49 deadline turned out to expose an extension bug that had been latent: `pump()` is
fire-and-forget and returned silently on a clean stream end, while the hook only reconnected when
the initial `fetch` threw — so live updates would have gone silent every ~12 minutes. Fixed in the
same PR with an `onClosed` callback, backoff reset on successful connect, and jittered reconnects.
Worth remembering: **bounding a stream is a client-side change too.**

## Phase 3 — Redeploy live (closes the rest of #55) — **DONE**

Phase 2 has landed. This phase spends real money and puts live traffic on the stack, so it needed
a deliberate go-ahead rather than being picked up automatically — that go-ahead was given and the
redeploy is done.

- [x] Recreate Memorystore (accept the $35.77/mo) — `odin-redis`, 1GB Basic, `REDIS_7_2`,
      `us-central1-a`. `docs/gcp-infra.md` updated with the real host/state.
- [x] Reduce `--timeout=3600` on `odin-backend` (#64) — it existed solely for the SSE endpoint that
      is now bounded to 720s, and it let *any* wedged request hold a concurrency slot for an hour.
      `scripts/gcp-deploy.sh` now derives the flag from `CHECK_HISTORY_STREAM_SECONDS` + 120s
      headroom instead of hardcoding it. — PR #66
- [x] `scripts/gcp-deploy.sh all all` from `dev` — all three services on `beef426`.
- [x] Run `scripts/gcp-verify.sh` — clean, **33 PASS / 0 FAIL** (was 22 PASS / 11 FAIL parked).
- [x] Run #55's verification checklist:
  - [x] `gcloud run services list` shows all three services on an image tag matching `dev`'s tip.
  - [x] `AGENT_BASE_URL` on the deployed backend equals what `lookup_agent_url` returns today
        (`https://odin-agent-saqnais3wq-uc.a.run.app` — Cloud Run's hash-style domain is still the
        one `status.url` returns for this project; #55's project-number claim doesn't hold here,
        but the deploy script's dynamic lookup means it doesn't matter which form is current).
  - [x] `REDIS_URL` resolves to an instance `gcloud redis instances list` actually returns.
  - [x] `GET /health` on `odin-backend` returns 200 — **renamed from `/healthz`**: GCP's front end
        (GFE) intercepts paths ending in `z` on the default `run.app` domain and 404s them before
        the container ever sees the request, a currently-active platform quirk unrelated to this
        app. Renamed on both `odin-backend` and `odin-agent`. — PR #68
  - [x] Deployed backend env includes `PUBSUB_PROJECT_ID`, `PUBSUB_TOPIC`,
        `PUBSUB_PUSH_AUDIENCE`, `PUBSUB_PUSH_SERVICE_ACCOUNT`.
  - [x] A message published to `df-jobs` reaches `/v1/jobs/push` and returns 204 (confirmed via
        live log line, real message ID).
  - [x] `docs/gcp-infra.md`'s Memorystore section matches reality; "re-verified on" date updated
        to 2026-09-06.
  - [x] An end-to-end scan against the deployed stack produces a verdict — login works (Google
        OAuth redirect URL fixed in Supabase; extension rebuilt against the live backend/agent
        URLs), history loads, and a real video scan through the extension now returns a verdict
        (confirmed 2026-09-07, after the `pubsub.publisher` IAM fix below).
- [x] Collected the measurements Phase 2 could not, via `scripts/gcp-measure.sh` against ~180
      minutes of real traffic from manual end-to-end scans (confirmed 2026-09-07, after fixing the
      script itself — see below):
  - **#44/#45 backend→agent latency**: p50 1858ms, p95 2282ms (`run.googleapis.com/request_latencies`
    on `odin-agent`, whose only caller is the backend).
  - **#46 agent logs reaching Cloud Logging**: confirmed — 178 `odin-agent` log entries in the
    window, including per-request method/URL/status/latency.
  - **#63 SSE vs polling**: max observed concurrent requests on `odin-backend` ≈5.9, or **0.7% of
    the 800-request fleet ceiling** (`--concurrency=80 × --max-instances=10`); 9 check-history
    stream-opens in the window. This sample is manual scans from one person, not organic traffic —
    directionally it says the SSE approach has enormous headroom, but it's too thin to close #63
    outright; revisit once real users generate the load.
  - Also pulled while at it: Redis max connected clients 9 (`odin-redis`, BASIC/1GiB), and backend
    billable instance-seconds 6382 (~12764 approx CPU-seconds at `--cpu=2`) over the window, as an
    idle-stream cost eyeball.

### Unplanned fixes found during live verification

Four real bugs only surfaced once traffic actually hit the redeployed stack — parked environments
don't catch this class of problem, which is itself the reason Phase 3 existed:

- **`DATABASE_USE_TRANSACTION_POOLER`** was never set on `odin-backend`, even though `DATABASE_URL`
  points at Supabase's Supavisor pooler in transaction mode (`...pooler.supabase.com:6543`).
  `db.py` already had the correct handling (`statement_cache_size=0` when the flag is true) — it
  just defaulted to `false` because the deploy script never set it, so `/v1/me/account` and
  `/v1/me/checks` intermittently 500'd with `asyncpg.exceptions.InvalidSQLStatementNameError`
  the first time CHECK_FIRST_ENABLED/USER_DB_ENABLED actually got live traffic. — PR #69
- **Supabase Auth redirect URL allow-list** didn't include the currently-loaded extension build's
  `chromiumapp.org` origin, so Google sign-in fell back to the Site URL's origin instead and Chrome
  failed to intercept the final redirect ("Authorization page could not be loaded"). Fixed by
  adding the build's redirect URL to the allow-list.
- **`odin-backend`'s service account had no `pubsub.topics.publish` on `df-jobs`** — the topic's
  IAM policy was completely empty. Every `POST /v1/videos/{id}/frames` 500'd inside
  `enqueue_job_if_absent` → `publish_job` (`google.api_core.exceptions.PermissionDenied`), which
  also meant `touch_processing`/`maybe_save_scan_thumbnail` never ran (they're called after the
  enqueue in `routes/videos.py`) — so this one gap presented as both "scan fails with backend 500"
  and "thumbnails don't show in history." Fixed by granting `roles/pubsub.publisher` on `df-jobs`
  directly to `odin-backend@odin-deepfake.iam.gserviceaccount.com`; confirmed via live logs
  (500 → 200 on `/frames`, no new errors) and a real scan through the extension. Documented in
  `docs/gcp-infra.md`'s service-account table. Now automated: `deploy_backend()` in
  `scripts/gcp-deploy.sh` re-grants the binding on every deploy (idempotent), and `gcp-verify.sh`
  checks it's present — both verified passing.
- **`scripts/gcp-measure.sh` never actually worked** — its `fetch_timeseries` called
  `gcloud monitoring time-series list`, which does not exist in gcloud under any track (stable,
  beta, or alpha checked directly) — `timeSeries.list` is only reachable via the raw Monitoring
  REST API. The function's `2>/dev/null || echo "[]"` swallowed that failure completely, so every
  run silently printed "no data" for all four Monitoring-backed measurements regardless of
  whether traffic existed. Rewrote `fetch_timeseries` to call
  `https://monitoring.googleapis.com/v3/projects/{project}/timeSeries` directly via `curl` with a
  `gcloud auth print-access-token` bearer token, and surface real API errors instead of masking
  them. Two more bugs then surfaced immediately once errors were visible: (1) `ALIGN_MAX` isn't a
  legal aligner for `max_request_concurrencies` (DELTA/DISTRIBUTION-valued) — switched to
  `ALIGN_PERCENTILE_99` filtered to `metric.labels.state="active"`; (2) the Redis
  `clients/connected` filter compared `resource.labels.instance_id` against the bare instance name
  `odin-redis`, but that label actually holds the full resource path
  (`projects/{project}/locations/{region}/instances/odin-redis`) — never matched. Fixed both;
  script now returns real numbers (see below). **Doppler** (`odin-deepfake` project, `prd` config) now holds
`scripts/gcp-deploy.sh`'s stable inputs (`SUPABASE_URL`, `SITE_URL`, `CORS_ALLOW_ORIGINS`,
`GCS_BUCKET`, `GCS_THUMBNAILS_BUCKET`, `THUMBNAIL_CDN_BASE`, `GOOGLE_CLOUD_LOCATION`) and the five
backend secrets, replacing manual shell exports. Run as `doppler run --project odin-deepfake
--config prd -- scripts/gcp-deploy.sh ...`; a new `sync_secrets_from_doppler()` pushes changed
secrets into Secret Manager as new versions before deploy, so Cloud Run still reads them by
`--set-secrets` reference rather than as plain env vars. Deploy-time-derived values (`REDIS_URL`,
`AGENT_BASE_URL`, `PUBSUB_PUSH_AUDIENCE`) deliberately stay out of Doppler — the script computes
those fresh every run, which is the whole point of #55's fix. — PR #70

## Phase 4 — P2 cleanup (not blocking, do opportunistically) — **DONE**

All five landed 2026-09-07, implemented in parallel by five isolated Claude Sonnet (high-effort)
workers via Orca orchestration, each in its own top-level worktree off `dev` with disjoint file
ownership to guarantee conflict-free merges — confirmed: all five `git merge --no-ff` merges into
`dev` were clean with zero conflicts, and the full test suite (125 backend + 62 agent + 7 common,
0 failures) passes on the merged result.

- [x] **#50** Thumbnails are dead in production — GCS upload and URL-building are still gated on
      `SUPABASE_URL`, leftover coupling from the pre-GCS era.
      Fixed: `thumbnail_public_url()` (storage.py) no longer falls back to building a broken
      Supabase Storage URL against the GCS bucket when `THUMBNAIL_CDN_BASE` is unset — it now
      raises loudly instead of silently 404ing. `maybe_save_scan_thumbnail` and the history-listing
      URL population (helpers.py) now gate solely on `GCS_THUMBNAILS_BUCKET`, matching the actual
      upload-time precondition instead of an unrelated Supabase setting.
- [x] **#51** Gemini daily circuit breaker undercounts real calls by up to 6x and leaks counts on
      retries — not a reliable budget control today.
      Fixed: confirmed the real worst-case multiplier is 6x (3 tenacity attempts × up to 2 calls
      each for primary+fallback model). The agent now tracks real Gemini calls per request
      (`gemini_call_count` in its response) and the backend reconciles the Redis daily counter to
      that real count in `job_runner.py`/`redis_store.py` (new `JobStore.adjust_gemini_quota`),
      releasing the reservation entirely on a lost claim-job race or network failure so a retry
      doesn't inflate the counter for a call that may never have happened.
- [x] **#52** Stripe webhook: bad signature returns 500 (Stripe retries for days), and events are
      not idempotent despite at-least-once delivery.
      Fixed: signature/secret failures now return 400 instead of an unhandled 500. Idempotency
      added via a new Postgres table (`backend/migrations/010_stripe_webhook_events.sql`, written
      but not applied to production — needs a manual `psql`/Supabase SQL Editor run) and
      `UserAccountsStore.claim_stripe_event`/`release_stripe_event`, so a redelivered event id is
      not re-dispatched.
- [x] **#53** Frame upload endpoint has no size/count cap — unbounded body buffered in memory
      (the audio path got one, this didn't).
      Fixed: `upload_frames` now does a manual capped read (`_read_request_capped`, mirroring the
      audio path's `_read_capped`) with an immediate `Content-Length` pre-check, new
      `MAX_FRAMES_UPLOAD_BYTES` setting (48MB, reasoned from the extension's real 20-frame batch
      size), plus a `MAX_FRAMES_PER_BATCH` (50) ceiling on `FramesUploadBody` as defense-in-depth.
- [x] **#54** Container hardening: both images run as root, ship build tooling into the runtime
      layer, and declare no `HEALTHCHECK`.
      Fixed: both Dockerfiles converted to multi-stage builds (builder installs `uv`/runs
      `uv sync`; runtime stage copies only the `.venv` + `src`, not `uv` itself), run as a non-root
      `appuser`, and declare a stdlib-Python `HEALTHCHECK` against `/health`. Actually built and ran
      both images locally to verify (non-root confirmed via `docker exec whoami`, `uv` absence
      confirmed, healthcheck reaches `Status: healthy` — backend correctly 503s without a Redis
      dependency present, confirmed as existing app behavior not a regression).

**Follow-up applied 2026-09-07:** `010_stripe_webhook_events.sql` has been run against the live
Supabase database (via `asyncpg` directly against the production `DATABASE_URL`, with
`statement_cache_size=0` for Supavisor transaction-pooler mode — same handling as `db.py`'s
`DATABASE_USE_TRANSACTION_POOLER` fix). Verified live: `public.stripe_webhook_events` exists with
the expected columns (`event_id` PK, `event_type`, `processed_at`) and both indexes
(`stripe_webhook_events_pkey`, `idx_stripe_webhook_events_processed_at`). The code that depends on
this table has since shipped too — PR #71's merge to `main` deployed all of Phase 4
(`MAX_FRAMES_UPLOAD_BYTES`, quota reconciliation, the webhook fix) via the CI/CD auto-deploy set up
the same day (see the Reference section below); `gcp-verify.sh` confirmed 34/34 clean immediately
after. Nothing left outstanding here.

**Follow-up applied 2026-09-07 (#92):** every migration was applied by hand, one at a time, with
no tracking table — `010_stripe_webhook_events.sql` above is exactly that pattern. #92 added
`backend/migrations/run.py` (a ~60-line runner, no framework) plus `public.schema_migrations`,
and CI now applies every non-excluded migration through it instead of a hand-maintained `psql`
loop that had silently drifted to 5 of 11 files. It also renumbered the duplicate `006`:
`006_audio_analysis.sql` and `006_skip_phone_onboarding.sql` had both been assigned the same
number. Queried the live Supabase database directly (read-only) before touching either filename:
`public.check_first` already has `audio_verdict`/`audio_confidence`/`audio_analyzed_at`, and
`public.handle_new_user()`'s live definition already ends in `'card_required'`, so **both** were
already applied to production under their original names. Renaming was therefore safe with respect
to "don't rename a migration production hasn't applied yet"; `006_skip_phone_onboarding.sql` became
`011_skip_phone_onboarding.sql` (011 was the next free number), `006_audio_analysis.sql` kept its
number. The runner is safe to run against a database with migrations already applied by hand: every
migration it applies (verified file by file) uses `IF NOT EXISTS` / `OR REPLACE` / `IF EXISTS`
guards, so backfilling `schema_migrations` for an already-applied file re-executes idempotent SQL
rather than duplicating data — `009_check_first_partitioning.sql` is the one file in this directory
that is not written that way, which is exactly why it stays excluded and unapplied. Not run against
production as part of this change.

**Follow-up applied 2026-09-07 (#83/#92):** `012_user_video_checks_scan_id.sql` (adds nullable
`user_video_checks.scan_id TEXT` plus two supporting indexes) was applied to production in the
same out-of-band run as the #92 adoption above, via the same `asyncpg.connect(database_url,
statement_cache_size=0)` method. Independently re-confirmed 2026-09-08 for #97's wave-2 follow-up:
`public.schema_migrations` has `version='012'` (`applied_at` 2026-09-07T18:49:11Z),
`information_schema.columns` shows `user_video_checks.scan_id` as nullable `text`, and both
`idx_user_video_checks_user_vid_scan` / `idx_user_video_checks_user_vid_started` exist. All 34
production rows currently have `scan_id IS NULL` — no extension build sends one yet (#98) — which
is exactly the `find_latest_session` fallback path the column was designed to keep working.

## Deferred from Phase 2 (tracked, deliberately not done)

- [ ] **#62** Move the agent off stdlib `http.server` to the backend's ASGI stack. #46 closed the
      actual resource-exhaustion holes, so what remains is hygiene — two HTTP idioms, hand-rolled
      parsing, manual guards a mature server provides by default. Best folded into work already
      touching the agent's transport, not done standalone.
- [ ] **#63** Measure whether check-history SSE should become polling. #49 said measure first — a
      first pull (Phase 3, 2026-09-07) found peak concurrency at 0.7% of the fleet ceiling, but
      that's one person's manual scans, not organic load. Still open: re-measure once real user
      traffic accumulates before deciding. The puller that took the Phase 3 sample
      (`scripts/gcp-measure.sh`) was deleted in #119 rather than left to drift against
      `gcp-deploy.sh`'s hand-copied ceilings — recover it with
      `git log -- scripts/gcp-measure.sh` when there is traffic worth measuring.
- [x] **#64** Reduce `--timeout=3600` (see Phase 3 above) — done in `scripts/gcp-deploy.sh`, effective on next redeploy.

---

## Reference

- Migration tracking issues: #23 (GCP migration), #35 (Pub/Sub queue).
- P0 blocker driving Phase 0 / 3: #55 (Phase 0 closed half of it; Phase 3 closes the rest).
- Resolved via PR #56: #39 (dead-letter audience mismatch), #40 (deploy script env gaps),
  #41 (spend gates client-side only), #42 (extension host_permissions).
- Phase 1 via PR #58: #47.
- Phase 2 via PRs #59 (#43, #48), #60 (#44, #45), #61 (#46, #49), #65 (follow-up gaps).
- Phase 3 via PRs #66 (#64 timeout fix), #67 (`gcp-measure.sh` + infra-doc prep), #68 (`/health`
  rename), #69 (`DATABASE_USE_TRANSACTION_POOLER`), #70 (Doppler wiring); direct commits `59cf8eb`
  (`pubsub.publisher` IAM fix), `3c96505` (`gcp-measure.sh` repair).
- Phase 4 via direct merges (no PRs — five parallel worktrees merged straight to `dev`,
  2026-09-07): #50 (`d1798fc`), #51 (`336e9d4`), #52 (`3a6cf41`), #53 (`fc24156`), #54 (`51590c1`).
  `010_stripe_webhook_events.sql` applied to production the same day.
- CI/CD auto-deploy (2026-09-07, PR #71 dev->main, PR #72 debug-step follow-up): a push landing
  on `main` now deploys via GitHub Actions + Workload Identity Federation, gated on tests passing;
  `dev` stays test-only. **Confirmed working end-to-end**: PR #72's merge triggered a clean deploy
  (2m21s) and `gcp-verify.sh` passed 34/34 with zero drift immediately after. Getting there
  surfaced two real gaps, both fixed and documented in `docs/gcp-infra.md`'s CI/CD section:
  `cloudresourcemanager.googleapis.com` wasn't enabled on the project (only broke the WIF/
  service-account credential path, not interactive sessions), and `main` turned out to already
  have a repository ruleset requiring PRs — direct pushes to `main` no longer work, from any
  account, from here on.
- Test baseline on `dev` (post-Phase-4): backend 125 passed / 8 skipped without a real Postgres
  (`TEST_DATABASE_URL` unset — CI's `postgres:16-alpine` service covers those), agent 62, common 7,
  extension 10 — plus `compile` and `build`. Note: backend tests must run with a real
  `USER_DB_ENABLED` value (unset, or explicit `false`) — a local `backend/.env` with
  `USER_DB_ENABLED=true` (gitignored, common for manual dev-server runs) will make
  `_enforce_account_gates`-covered tests fail with 401 since pydantic-settings loads `.env` by
  default; this is pre-existing and unrelated to any Phase 3/4 change, just a footgun worth knowing
  about when running the suite locally.
