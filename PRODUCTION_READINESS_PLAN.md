# Production readiness plan

Status as of 2026-09-07. Tracks the open work after the GCP migration (#23) and Pub/Sub queue
migration (#35) landed on `dev`. Phases 0–2 are complete; Phase 3 redeployed the live stack — `dev`
is at `beef426`, all three Cloud Run services are on that tip, `gcp-verify.sh` is clean
(33/33 on real infra checks), and a real end-to-end video scan through the extension now returns a
verdict (after fixing a missing `pubsub.publisher` IAM grant found by that very test — see Phase 3).
What's left of Phase 3 is only the post-traffic measurements, blocked on nothing but accumulating
usage.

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
`{common, agent}` × `{3.11, 3.13}` plus a dedicated `backend` job with a `postgres:16-alpine`
service (added by #59 — the `check_first` concurrency tests exercise real row locking that cannot
be faked), and an extension job. `uv sync --frozen` throughout, so a drifted `uv.lock` fails loudly.

### Still open: branch protection is not wired

CI is **advisory**. Nothing prevents a direct push to `dev` that bypasses it. The API call fails
because the signed-in `Sou-hardo` account has `admin: false` on this repo (GitHub returns 404, not
403, for admin-only endpoints) — the repo is owned by the separate `ledgercross-team` account.

To finish it, either grant `Sou-hardo` admin, or apply from the owner account: require the 7 checks
(`extension`, `python ({common,agent,backend}, {3.11,3.13})` — names must match exactly), `strict`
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

## Phase 3 — Redeploy live (closes the rest of #55) — **redeployed, final verification in progress**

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
- [ ] Once traffic exists, collect the measurements Phase 2 could not: the latency checkboxes on
      #44/#45, agent request logs reaching Cloud Logging (#46), and the SSE capacity numbers #63
      needs. `scripts/gcp-measure.sh` (read-only, PR #67) is ready to pull these once there's
      real usage.

### Unplanned fixes found during live verification

Two real bugs only surfaced once traffic actually hit the redeployed stack — parked environments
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

Also added while wiring this up: **Doppler** (`odin-deepfake` project, `prd` config) now holds
`scripts/gcp-deploy.sh`'s stable inputs (`SUPABASE_URL`, `SITE_URL`, `CORS_ALLOW_ORIGINS`,
`GCS_BUCKET`, `GCS_THUMBNAILS_BUCKET`, `THUMBNAIL_CDN_BASE`, `GOOGLE_CLOUD_LOCATION`) and the five
backend secrets, replacing manual shell exports. Run as `doppler run --project odin-deepfake
--config prd -- scripts/gcp-deploy.sh ...`; a new `sync_secrets_from_doppler()` pushes changed
secrets into Secret Manager as new versions before deploy, so Cloud Run still reads them by
`--set-secrets` reference rather than as plain env vars. Deploy-time-derived values (`REDIS_URL`,
`AGENT_BASE_URL`, `PUBSUB_PUSH_AUDIENCE`) deliberately stay out of Doppler — the script computes
those fresh every run, which is the whole point of #55's fix. — PR #70

## Phase 4 — P2 cleanup (not blocking, do opportunistically)

- [ ] **#50** Thumbnails are dead in production — GCS upload and URL-building are still gated on
      `SUPABASE_URL`, leftover coupling from the pre-GCS era.
- [ ] **#51** Gemini daily circuit breaker undercounts real calls by up to 6x and leaks counts on
      retries — not a reliable budget control today.
- [ ] **#52** Stripe webhook: bad signature returns 500 (Stripe retries for days), and events are
      not idempotent despite at-least-once delivery.
- [ ] **#53** Frame upload endpoint has no size/count cap — unbounded body buffered in memory
      (the audio path got one, this didn't).
- [ ] **#54** Container hardening: both images run as root, ship build tooling into the runtime
      layer, and declare no `HEALTHCHECK`.

## Deferred from Phase 2 (tracked, deliberately not done)

- [ ] **#62** Move the agent off stdlib `http.server` to the backend's ASGI stack. #46 closed the
      actual resource-exhaustion holes, so what remains is hygiene — two HTTP idioms, hand-rolled
      parsing, manual guards a mature server provides by default. Best folded into work already
      touching the agent's transport, not done standalone.
- [ ] **#63** Measure whether check-history SSE should become polling. #49 said measure first —
      Phase 3's redeploy is done and `scripts/gcp-measure.sh` is ready, just waiting on real usage
      to accumulate before pulling numbers.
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
  rename), #69 (`DATABASE_USE_TRANSACTION_POOLER`), #70 (Doppler wiring).
- Test baseline on `dev`: backend 113 with Postgres / 105 without, agent 56, common 7,
  extension 10 — plus `compile` and `build`.
