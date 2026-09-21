# GCP infrastructure — `odin-deepfake`

Provisioned per `GCP_DEPLOY.md` Steps 2–4. Project `odin-deepfake` (number `484538001043`),
region `us-central1`. Everything below was created against the real project and re-verified with
`gcloud ... list` on 2026-08-31.

## APIs enabled

```
run.googleapis.com
redis.googleapis.com
aiplatform.googleapis.com
artifactregistry.googleapis.com
secretmanager.googleapis.com
vpcaccess.googleapis.com
cloudbuild.googleapis.com
compute.googleapis.com
pubsub.googleapis.com
```

## Pub/Sub job queue (T8)

Replaces the Redis poll loop (`WORKER_CONCURRENCY` asyncio tasks polling every 50 ms), which is
what forced `min-instances=1` + `--no-cpu-throttling` on the backend — **$104.75/mo at zero
traffic**. Jobs now run when Pub/Sub pushes them to the backend; Cloud Run wakes an instance on
demand and scales back to zero, so `min-instances=0` and normal CPU throttling both work. Redis
is untouched otherwise — job state (`df:job:*`), scan progress, the daily quota counter, the
check-history cache, and the SSE channel all stay exactly where T1–T7 left them.

**Fairness note**: the old Redis Lua script (`_FAIR_DEQUEUE_LUA`, now deleted) did per-user
round-robin dequeue so one heavy user's backlog couldn't starve another's. Plain Pub/Sub has no
equivalent for a topic with no ordering keys, and this migration drops that fairness
deliberately rather than reimplementing it: push delivery already spreads work across
independently-scaled Cloud Run instances instead of one shared consumer loop, so one user's jobs
no longer monopolize the only worker the old poller had. Revisit with per-user ordering keys +
subscriber flow control if starvation becomes a real complaint — not attempted here.

| Resource | Name | Notes |
|---|---|---|
| Topic | `df-jobs` | Backend publishes one job id per batch here (`pubsub_client.publish_job`). |
| Topic | `df-jobs-dlq` | Dead-letter target for `df-jobs-push`. |
| Subscription (push) | `df-jobs-push` | `topic=df-jobs`. Fans out to the backend. |
| Subscription (push) | `df-jobs-dlq-push` | `topic=df-jobs-dlq`. Marks a poison job permanently failed. |
| Subscription (pull) | `df-jobs-local-pull` | `topic=df-jobs`. Local-dev only — see below. |

`df-jobs-push` config (all free-tier, no cost):

```
push-endpoint          = https://odin-backend-484538001043.us-central1.run.app/v1/jobs/push
push-auth-service-account = odin-backend@odin-deepfake.iam.gserviceaccount.com
push-auth-token-audience  = https://odin-backend-484538001043.us-central1.run.app/v1/jobs/push
ack-deadline            = 600s   # Pub/Sub max; agent call can take up to 130s (httpx timeout),
                                  # so this needs real headroom — a too-short deadline causes
                                  # silent duplicate work via redelivery mid-request.
dead-letter-topic       = df-jobs-dlq
max-delivery-attempts   = 5
min/max-retry-delay     = 10s / 600s
```

`df-jobs-dlq-push` config:

```
push-endpoint             = https://odin-backend-484538001043.us-central1.run.app/v1/jobs/push/dead-letter
push-auth-service-account = odin-backend@odin-deepfake.iam.gserviceaccount.com
push-auth-token-audience  = https://odin-backend-484538001043.us-central1.run.app/v1/jobs/push/dead-letter
ack-deadline              = 60s
```

Both push subscriptions reuse the existing `odin-backend` service account as the OIDC signer —
no new service account. Each push URL uses Cloud Run's deterministic default domain
(`https://SERVICE-PROJECT_NUMBER.REGION.run.app`), so it's known before the backend's first
deploy; `scripts/gcp-deploy.sh` computes the same two URLs and sets them as `PUBSUB_PUSH_AUDIENCE`
(main route) and `PUBSUB_PUSH_DEAD_LETTER_AUDIENCE` (dead-letter route) — each push subscription
signs its OIDC token with its own URL as the audience, so the backend must check each route's
token against that route's own audience, not the other route's.

IAM bindings needed for push + dead-lettering (all granted):

- `service-484538001043@gcp-sa-pubsub.iam.gserviceaccount.com` (the Pub/Sub service agent) has
  `roles/iam.serviceAccountTokenCreator` on `odin-backend` — lets Pub/Sub mint OIDC tokens as
  that identity for both push subscriptions.
- Same service agent has `roles/pubsub.publisher` on `df-jobs-dlq` and `roles/pubsub.subscriber`
  on `df-jobs-push` — both required for the dead-letter forward to work at all.

The backend verifies these pushes itself (`pubsub_client.verify_pubsub_push_request`): it checks
the OIDC token's signature/audience via Google's public certs *and* that the token's principal is
exactly `odin-backend@...` — Cloud Run's own ingress stays `--allow-unauthenticated` (same as
every other backend route; app-level auth is the actual gate, consistent with how Supabase JWTs
are checked on user-facing routes).

**Local dev**: Pub/Sub push needs a public URL, which a laptop doesn't have. `df-jobs-local-pull`
is a plain pull subscription on the same `df-jobs` topic for that case — set
`PUBSUB_LOCAL_PULL=true` and `PUBSUB_EMULATOR_HOST` to run the backend against the
[Pub/Sub emulator](https://cloud.google.com/pubsub/docs/emulator) instead (see `backend/README.md`).
It runs every message through the exact same `job_runner.process_job` the push route uses.

## GCS buckets

| Bucket | Location | Uniform bucket-level access | Public read | Lifecycle |
|---|---|---|---|---|
| `odin-frames` | us-central1 | Yes | No | Delete objects older than 1 day |
| `odin-thumbnails` | us-central1 | Yes | Yes — `allUsers` → `roles/storage.objectViewer` | None |

## GCS auth — ADC, no keys (see issue #26)

**No HMAC key exists for GCS access.** The org policy `constraints/iam.disableServiceAccountKeyCreation`
is enforced above the `odin-deepfake` project, and `roles/owner` on the project does not include
`orgpolicy.policyAdmin`, so HMAC/SA-key creation cannot be authorized here. Per coordinator decision
on 2026-08-31, this is **cancelled, not deferred** — the org policy will not be overridden and no
alternative HMAC-based key will be created.

Instead, `odin-backend` and `odin-agent` reach GCS **directly via ADC** (Application Default
Credentials from the Cloud Run service identity) using `roles/storage.objectAdmin` grants on both
buckets. There is no `odin-storage` service account and no `SUPABASE_S3_ACCESS_KEY_ID` /
`SUPABASE_S3_SECRET_ACCESS_KEY` secret — those do not exist and are not planned. Wiring the boto3
client in `common/src/deepfake_common/s3_client.py` to use ADC instead of static keys is a **code
change owned by T6**, out of scope here. See GitHub issue #26 for the full blocker writeup and
decision trail.

## Service accounts

| SA | Email | Project-level roles | Bucket-level roles | Topic-level roles |
|---|---|---|---|---|
| `odin-agent` | `odin-agent@odin-deepfake.iam.gserviceaccount.com` | `roles/aiplatform.user`, `roles/secretmanager.secretAccessor` | `roles/storage.objectAdmin` on `odin-frames` and `odin-thumbnails` | — |
| `odin-backend` | `odin-backend@odin-deepfake.iam.gserviceaccount.com` | `roles/secretmanager.secretAccessor` | `roles/storage.objectAdmin` on `odin-frames` and `odin-thumbnails` | `roles/pubsub.publisher` on `df-jobs` |

`roles/pubsub.publisher` on `df-jobs` is what lets `pubsub_client.publish_job` actually enqueue —
without it, `POST /v1/videos/{id}/frames` 500s on every request (`PermissionDenied` from
`enqueue_job_if_absent`), which also silently skips `touch_processing`/`maybe_save_scan_thumbnail`
since both run after the enqueue call. This binding was missing after the Phase 3 redeploy (found
during first live end-to-end scan, 2026-09-07) and was granted directly on the topic:
`gcloud pubsub topics add-iam-policy-binding df-jobs --project=odin-deepfake
--member="serviceAccount:odin-backend@odin-deepfake.iam.gserviceaccount.com"
--role="roles/pubsub.publisher"`. `scripts/gcp-deploy.sh`'s `deploy_backend()` now re-grants this
binding on every deploy (idempotent), and `gcp-verify.sh` checks it's present.

`odin-storage` was created, granted bucket bindings, then **deleted** once the HMAC-key path was
cancelled (it existed only to hold a key that will never be created).

`odin-backend` does not yet have `roles/run.invoker` on the agent Cloud Run service — that binding
is part of Step 6 (deploy), not this task.

## CI/CD auto-deploy (GitHub Actions -> Cloud Run)

Set up 2026-09-07. A push landing on `main` (merge or direct push) runs `.github/workflows/ci.yml`'s
`deploy` job, which runs `scripts/gcp-deploy.sh all all` under `doppler run` — the exact same command
a human would run locally, just triggered automatically and gated on the `python`/`backend`/`extension`
test jobs passing first. `dev` never deploys; it only runs tests (`push`/`pull_request` triggers on
`dev` never satisfy the deploy job's `if: github.ref == 'refs/heads/main'`).

**Auth: Workload Identity Federation, no static GCP key stored anywhere.**

| Resource | Value |
|---|---|
| Pool | `github-actions` (`projects/484538001043/locations/global/workloadIdentityPools/github-actions`) |
| Provider | `github` — issuer `https://token.actions.githubusercontent.com`, attribute condition restricts to `assertion.repository=='ledgercross-team/deepfake-final' && assertion.ref=='refs/heads/main'` — a workflow run on any other branch or fork cannot obtain this identity even with a valid GitHub OIDC token |
| Deploy SA | `github-deployer@odin-deepfake.iam.gserviceaccount.com` — `roles/iam.workloadIdentityUser` granted only to the `attribute.repository/ledgercross-team/deepfake-final` principal set |
| Deploy SA project roles | `roles/run.admin`, `roles/artifactregistry.writer`, `roles/iam.serviceAccountUser`, `roles/secretmanager.admin`, `roles/pubsub.admin`, `roles/redis.viewer`, `roles/browser` — matches exactly what `gcp-deploy.sh` does (Cloud Run deploy, Artifact Registry push, act-as `odin-agent`/`odin-backend` at deploy time, Doppler->Secret Manager sync, the `df-jobs` publisher IAM re-grant, `redis instances describe`, `projects describe`) |

The workflow authenticates via `google-github-actions/auth@v2` (`workload_identity_provider` +
`service_account` — both are non-secret identifiers, safe to hardcode in the workflow file; only a
valid GitHub-issued OIDC token from `main` on this exact repo can exchange them for real
credentials), then runs Doppler under a **service token** (`doppler configs tokens create
github-actions-deploy --project odin-deepfake --config prd`) stored as the `DOPPLER_TOKEN` repo
secret. `admin: false` on the initially-used GitHub account blocked adding that secret (same gap
Phase 1 hit trying to wire branch protection) — resolved by switching to an account with repo
admin, which also revealed `main` already has a repository ruleset requiring PRs (Phase 1's branch
protection gap turned out to be partially closed already, just invisible to the non-admin account).

**First deploy (2026-09-07, PR #71 -> #72) hit two real gaps, both fixed:**
- `cloudresourcemanager.googleapis.com` was not enabled on the project. `gcp-deploy.sh`'s
  `preflight()` calls `gcloud projects describe` and swallows the real error behind a generic
  "cannot access project" message — added an unsuppressed `gcloud auth list` +
  `gcloud projects describe` debug step to the workflow (kept permanently; also useful as a
  deploy-identity audit line) to find it. Notably this only surfaced for the WIF/service-account
  credential path — an interactively-authenticated user session had been calling the same API all
  session without issue, so don't assume "it works locally" proves the API is enabled for every
  credential type. Fixed: `gcloud services enable cloudresourcemanager.googleapis.com
  --project=odin-deepfake`.
- `main`'s new repository ruleset ("Changes must be made through a pull request") rejected a direct
  `git push origin main` for the debug-step fix itself — had to go through a second PR (#72). Worth
  knowing: **any future direct push to `main` will now fail**, including from this same account;
  all changes land via PR from here on.

Once both were fixed, the PR #72 merge triggered a clean end-to-end deploy (`deploy (production)`
job, 2m21s) and `gcp-verify.sh` confirmed 34/34 passing with zero drift immediately after.

## Memorystore (Redis)

Recreated as part of Phase 3 (`PRODUCTION_READINESS_PLAN.md`) — closes the Memorystore half of
#55. `gcloud redis instances list --project=odin-deepfake --region=us-central1` returns the
instance below; re-verified with `gcloud redis instances describe` on 2026-09-06.

| Field | Value |
|---|---|
| Instance | `odin-redis` |
| Host | `10.210.62.155` |
| Port | `6379` |
| Size | 1 GB |
| Tier | Basic |
| Version | `REDIS_7_2` |
| Network | `default` |
| Zone | `us-central1-a` |
| State | `READY` |

**Cost**: Basic tier capacity SKU for the M1 band (1–4 GB) in Iowa/S.Carolina/Oregon
(`us-central1` et al.) is **$0.049/GiB-hour** (Cloud Billing Catalog API, SKU `38BC-F861-2EB5`,
service `Cloud Memorystore for Redis`). At 1 GiB × 730 hrs/mo ≈ **$35.77/mo** — the amount Phase 3
accepted by recreating the instance.

Connect string: `redis://10.210.62.155:6379/0` — matches `REDIS_URL` on `odin-backend`, set by
`scripts/gcp-deploy.sh`'s `lookup_redis_host` at deploy time. Reachable from Cloud Run only via
Direct VPC egress on the `default` network (`--network=default --subnet=default
--vpc-egress=private-ranges-only`, wired on `odin-backend`).

Connection count and other post-deploy numbers (SSE concurrency, CPU-seconds, agent latency) come
from the Monitoring REST API directly — see #63. The one-shot puller that collected the Phase 3
sample lived at `scripts/gcp-measure.sh` and was deleted in #119; `git log -- scripts/gcp-measure.sh`
has it if the question comes back.

## Secret Manager

| Secret | Source | Accessors granted |
|---|---|---|
| `SUPABASE_JWT_SECRET` | `backend/.env` | `odin-backend` |
| `DATABASE_URL` | `backend/.env` | `odin-backend` |
| `STRIPE_SECRET_KEY` | `backend/.env` | `odin-backend` |
| `STRIPE_WEBHOOK_SECRET` | `backend/.env` | `odin-backend` |
| `STRIPE_PRICE_ID` | `backend/.env` | `odin-backend` |

`odin-agent` does not need any of these — none of `agent/.env`'s real vars
(`GEMINI_API_KEY`/`GEMINI_MODEL`/debug flags) map to a Secret Manager entry (`GEMINI_API_KEY` is
intentionally not migrated — Agent Platform auth is ADC-only, per `GCP_DEPLOY.md` Step 4).

No `SUPABASE_S3_*` secrets exist (see GCS auth section above).

Secret values were read directly from the gitignored env files and piped straight into
`gcloud secrets create --data-file=-`; no value was ever printed, logged, or written into this
repo.

## Artifact Registry

| Repo | Format | Location |
|---|---|---|
| `odin` | Docker | us-central1 |

Push target: `us-central1-docker.pkg.dev/odin-deepfake/odin/<image>:<tag>`.

## Open items for later steps

- Step 6: grant `odin-backend` → `roles/run.invoker` on the `odin-agent` Cloud Run service once it exists.
- Step 6: Direct VPC egress config (`--network=default --subnet=default --vpc-egress=private-ranges-only`) for the backend to reach Memorystore.
- T6 (code): swap `common/src/deepfake_common/s3_client.py` from static HMAC credentials to ADC-based GCS auth — tracked in issue #26.
- T8: the `df-jobs-push` / `df-jobs-dlq-push` push endpoints assume the backend's first deploy
  lands on Cloud Run's default `https://odin-backend-484538001043.us-central1.run.app` domain.
  If that's ever wrong (custom domain, region change), update both subscriptions'
  `push-endpoint` / `push-auth-token-audience` and the backend's `PUBSUB_PUSH_AUDIENCE` /
  `PUBSUB_PUSH_DEAD_LETTER_AUDIENCE` together —
  `gcloud pubsub subscriptions update df-jobs-push --push-endpoint=... --push-auth-token-audience=...`.
- T8: `df-jobs-dlq` has no consumer beyond `df-jobs-dlq-push` marking the job `failed` in Redis —
  nothing currently alerts on a dead-lettered job. Wire up monitoring/alerting on that
  subscription's backlog if poison jobs turn out to be common in practice.
