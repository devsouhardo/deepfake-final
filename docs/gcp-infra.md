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
```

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

| SA | Email | Project-level roles | Bucket-level roles |
|---|---|---|---|
| `odin-agent` | `odin-agent@odin-deepfake.iam.gserviceaccount.com` | `roles/aiplatform.user`, `roles/secretmanager.secretAccessor` | `roles/storage.objectAdmin` on `odin-frames` and `odin-thumbnails` |
| `odin-backend` | `odin-backend@odin-deepfake.iam.gserviceaccount.com` | `roles/secretmanager.secretAccessor` | `roles/storage.objectAdmin` on `odin-frames` and `odin-thumbnails` |

`odin-storage` was created, granted bucket bindings, then **deleted** once the HMAC-key path was
cancelled (it existed only to hold a key that will never be created).

`odin-backend` does not yet have `roles/run.invoker` on the agent Cloud Run service — that binding
is part of Step 6 (deploy), not this task.

## Memorystore (Redis)

| Field | Value |
|---|---|
| Instance | `odin-redis` |
| Host | `10.253.152.155` |
| Port | `6379` |
| Size | 1 GB |
| Tier | Basic |
| Version | `REDIS_7_2` |
| Network | `default` |
| Zone | `us-central1-a` |
| State | `READY` |

**Observed cost**: Basic tier capacity SKU for the M1 band (1–4 GB) in Iowa/S.Carolina/Oregon
(`us-central1` et al.) is **$0.049/GiB-hour** (Cloud Billing Catalog API, SKU `38BC-F861-2EB5`,
service `Cloud Memorystore for Redis`). At 1 GiB × 730 hrs/mo ≈ **$35.77/mo**, matching the plan's
~$35/mo estimate.

Connect string for the backend: `redis://10.253.152.155:6379/0`. Reachable from Cloud Run only via
Direct VPC egress on the `default` network (Step 6 concern, not yet wired).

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
