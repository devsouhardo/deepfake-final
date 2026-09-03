# Production readiness plan

Status as of 2026-09-03. Tracks the open work after the GCP migration (#23) and Pub/Sub queue
migration (#35) landed on `dev`. Decision: **environment stays parked** (no live traffic) until
Phase 2 lands — see Phase 0.

---

## Phase 0 — Formalize "parked" (closes half of #55, no cost)

The live `odin-deepfake` deployment has drifted from `dev`: all three Cloud Run services still run
the pre-Pub/Sub image (`8783aa0`), and Memorystore has been deleted (`gcloud redis instances list`
returns 0 items), so `/healthz` is already failing. Make that intentional instead of accidental:

- [x] Scale the 3 Cloud Run services down / confirm they serve nothing broken.
- [x] Rewrite `docs/gcp-infra.md`'s Memorystore section: record it as deleted, reframe the
      "$35.77/mo" line as "cost when recreated," drop the stale "re-verified on" date.
- [x] Add `scripts/gcp-verify.sh` that diffs live `gcloud` state (images, env vars, Memorystore,
      Pub/Sub audiences) against what `dev` expects, so drift like this is a one-command check.

## Phase 1 — CI (#47)

135 tests exist and nothing runs them on a PR. Every merge so far has been reviewed by eye.

- [ ] Add `.github/workflows/` running `backend`/`agent`/`common` pytest suites.
- [ ] Same workflow (or a second one) running `pnpm compile`, `pnpm test`, `pnpm build` in
      `extension/`.
- [ ] Land every fix below through this CI, not by eye.

## Phase 2 — Fix the races Pub/Sub push exposed (P1)

The old single-worker Redis poll loop accidentally serialized everything; Pub/Sub push fan-out
across independently-scaled Cloud Run instances broke that assumption. One theme — bundle into
2-3 PRs:

- [ ] **#43** Scan progress `asyncio.Lock` is per-process — no-ops across instances, scans stick
      at "pending." Move the read-modify-write into a Redis-atomic op (Lua script or `HINCRBY`).
- [ ] **#48** `check_first` concurrency races — same root cause as #43 (Redis transaction
      correctness under concurrent instances); pair with it in the same PR.
- [ ] **#44** New `PublisherClient` per published job (fresh gRPC channel + handshake every time),
      and a failed publish strands the job in Redis forever with no compensating action. Cache the
      client; add a compensating action on publish failure.
- [ ] **#45** Agent rebuilds `genai.Client` on every request in Vertex/ADC mode — the cache is
      gated on `GEMINI_API_KEY`, which is empty in production. Fix the cache gate to also trigger
      on Vertex mode.
- [ ] **#46** Agent serves production traffic on stdlib `http.server`: unbounded
      `Content-Length` read, no socket timeouts, fixed 8-thread pool — 8 stalled connections take
      the service down. Add a body cap and socket timeouts; consider whether stdlib
      `http.server` should be handling production load at all.
- [ ] **#49** Unbounded SSE history stream (`GET /v1/me/checks/events`) holds a Cloud Run
      concurrency slot and a Redis pub/sub connection per user for up to an hour. Add a max
      stream duration / idle timeout.

## Phase 3 — Redeploy live (closes the rest of #55)

Once Phase 2 lands:

- [ ] Recreate Memorystore (accept the $35.77/mo).
- [ ] `scripts/gcp-deploy.sh all all` from `dev`.
- [ ] Run #55's verification checklist:
  - [ ] `gcloud run services list` shows all three services on an image tag matching `dev`'s tip.
  - [ ] `AGENT_BASE_URL` on the deployed backend equals what `lookup_agent_url` returns today.
  - [ ] `REDIS_URL` resolves to an instance `gcloud redis instances list` actually returns.
  - [ ] `GET /healthz` on `odin-backend` returns 200.
  - [ ] Deployed backend env includes `PUBSUB_PROJECT_ID`, `PUBSUB_TOPIC`,
        `PUBSUB_PUSH_AUDIENCE`, `PUBSUB_PUSH_SERVICE_ACCOUNT`.
  - [ ] A message published to `df-jobs` reaches `/v1/jobs/push` and returns 204.
  - [ ] `docs/gcp-infra.md`'s Memorystore section matches reality; "re-verified on" date updated.
  - [ ] An end-to-end scan against the deployed stack produces a verdict.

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

---

## Reference

- Migration tracking issues: #23 (GCP migration), #35 (Pub/Sub queue).
- P0 blocker driving Phase 0 / 3: #55.
- Already resolved via PR #56: #39 (dead-letter audience mismatch), #40 (deploy script env gaps),
  #41 (spend gates client-side only), #42 (extension host_permissions).
