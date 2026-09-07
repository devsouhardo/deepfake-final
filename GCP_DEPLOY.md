# ODIN → GCP (Cloud Run + Gemini Enterprise Agent Platform)

## Amendments (read first)

This plan was written before implementation. Four things below turned out to be wrong or were
deliberately changed. The body is kept as the original decision record; where it conflicts with
this section, **this section wins**.

1. **Model IDs do not carry over.** `gemini-3.1-flash-lite-preview` returns 404 NOT_FOUND on Agent
   Platform (#24). The primary default is now **`gemini-2.5-flash-lite`**, verified live against
   `odin-deepfake`. `gemini-3-flash-preview` works and stays as the fallback. Step 1's claim that
   "Agent Platform uses the same names" is wrong.
   ⚠️ Detection accuracy on the new model family is **unvalidated** — re-check the grid prompt
   against known samples before trusting it in production.

2. **No HMAC keys, no S3 API.** The org enforces `constraints/iam.disableServiceAccountKeyCreation`,
   so HMAC keys cannot be created (#26). We did **not** override the policy. Step 2's
   "zero code change" swap is void: `common/s3_client.py` now uses the native
   **google-cloud-storage** client with ADC (#32). Config is `GCS_BUCKET` /
   `GCS_THUMBNAILS_BUCKET` / `GCS_IO_CONCURRENCY`; the `SUPABASE_S3_*` names and the
   `odin-storage` SA are gone. There are no storage secrets.

3. **RPM/TPM quota counters removed** (#35). `try_acquire_gemini_quota` requeued rather than
   rejected, so it paced work and never capped spend. It existed only to stay under AI Studio's
   fixed limits, which Dynamic Shared Quota does not have. Only the daily `rpd` circuit breaker
   remains; `GEMINI_RPM_LIMIT` / `GEMINI_TPM_LIMIT` / `GEMINI_ESTIMATED_TOKENS_PER_JOB` are gone.

4. **The cost estimate was wrong, and the architecture changed because of it.** Known risk #4 said
   `min-instances=1` + `--no-cpu-throttling` would cost ~$35-45/mo and the baseline ~$75-90/mo.
   The real figures, from the billing SKUs:

   | | /mo |
   |---|---:|
   | Backend 2 vCPU x $0.000018/vCPU-s (instance-based billing) | $94.61 |
   | Backend 2 GiB memory | $10.14 |
   | Memorystore Basic 1 GiB | $35.77 |
   | **Actual idle floor** | **$140.52** |

   `--no-cpu-throttling` switches Cloud Run to instance-based billing at 7.2x the idle rate — that
   one flag is $78/mo. In response the queue is moving to **Pub/Sub push** (#35), which deletes the
   poll loop and lets the backend run at `min-instances=0`, taking the floor to **$35.77/mo**.
   Steps 6's `--min-instances=1` and `--no-cpu-throttling` no longer apply to the backend.

---

## Context

ODIN is currently a docker-compose stack (`agent` :8002, `backend` :8003, `redis`, `landing`)
with no production deployment for backend/agent — only the landing page is deployed, on
self-hosted Dokploy. Gemini is called through an **AI Studio API key**, whose rate limits are the
immediate pain point.

Goal: run everything on GCP, with Gemini served from **Gemini Enterprise Agent Platform**
(formerly Vertex AI — renamed at Cloud Next '26 on 2026-04-22; "Vertex AI" left the Cloud Console
on 2026-05-21) instead of AI Studio.

**The rename does not change the API surface.** The endpoint is still `aiplatform.googleapis.com`
(regional `REGION-aiplatform.googleapis.com`, or `locations/global` for the global endpoint), the
IAM role is still `roles/aiplatform.user`, and the service to enable is still
`aiplatform.googleapis.com`. The SDK identifiers below (`vertexai=True`) and the env var name this
plan introduces (`GEMINI_USE_VERTEX`) keep the old spelling because that is what the code actually
uses — only the product name changed. What we need here is plain `generateContent` model
inference, the part of the platform least affected by the agent-first reorganisation.

**Your serverless question, answered.** Yes — Gemini on Agent Platform is fully managed and
serverless: no instances, no capacity to provision, pay per token. Newer Gemini models on pay-as-you-go use
**Dynamic Shared Quota (DSQ)**: there is no per-project RPM/TPM number at all; capacity is
allocated from a shared pool in real time. That removes the AI Studio tier ceiling you're hitting.
Two caveats worth knowing before you rely on it:

- DSQ is *best-effort*, not *guaranteed*. Under global contention you can still get 429/503. The
  fix if that ever bites is **Provisioned Throughput** (buy GSUs for reserved capacity) — not
  needed now, just the escape hatch.
- Preview models can have their own separate caps regardless of DSQ. Your defaults
  (`gemini-3.1-flash-lite-preview`, `gemini-3-flash-preview`) are both previews. Verify actual
  throughput with a load test before assuming it's unlimited.

Decisions taken: **Storage → GCS only** (Supabase Auth + Postgres stay as-is), **Memorystore for
Redis**, **gcloud CLI deploy scripts**, **us-central1**.

---

## Target architecture

```
extension ──HTTPS──> Cloud Run: backend (public, min=1, CPU always on)
                          │  ├─ Memorystore Redis  (Direct VPC egress)
                          │  ├─ Supabase Postgres  (unchanged)
                          │  ├─ GCS bucket: frames / thumbnails  (boto3, HMAC)
                          │  └──> Cloud Run: agent (ingress=internal, IAM-invoker)
                          │              └──> Gemini (Agent Platform, ADC, no key)
landing ────HTTPS──> Cloud Run: landing (public, min=0)
```

The `nginx-agent-lb` service is dropped on GCP — Cloud Run does that load balancing itself.
`docker-compose*.yml` and `nginx/` stay for local dev, untouched.

---

## Step 1 — Agent Platform Gemini in the agent (the only real code change)

The repo already uses the **new unified `google-genai` SDK** (`google-genai>=1.30,<2`), which
speaks this endpoint natively. All Gemini code lives in one file. This is ~15 lines total.

**`agent/src/deepfake_grid_analyzer/config.py`** — add three fields to `Settings` and read them:

```python
gemini_use_vertex: bool = False
gcp_project: str = ""
gcp_location: str = "global"
```
```python
gemini_use_vertex=os.getenv("GEMINI_USE_VERTEX", "").strip().lower() in {"1", "true", "yes"},
gcp_project=os.getenv("GOOGLE_CLOUD_PROJECT", "").strip(),
gcp_location=os.getenv("GOOGLE_CLOUD_LOCATION", "global").strip(),
```

**`agent/src/deepfake_grid_analyzer/gemini_client.py:26`** — branch `create_gemini_client`:

```python
def create_gemini_client(settings: Settings) -> genai.Client:
    http_options = types.HttpOptions(timeout=settings.request_timeout_seconds * 1000)
    if settings.gemini_use_vertex:
        # Credentials come from ADC (the Cloud Run service account) — no API key.
        return genai.Client(
            vertexai=True,
            project=settings.gcp_project,
            location=settings.gcp_location,
            http_options=http_options,
        )
    return genai.Client(api_key=settings.gemini_api_key, http_options=http_options)
```

**Same file, lines 166–167 and 223–224** — the two `if not settings.gemini_api_key: raise` guards
must not fire in Agent Platform mode. Change both to:

```python
if not settings.gemini_use_vertex and not settings.gemini_api_key:
```

Everything else — `generate_content`, `types.Part.from_bytes`, the fallback-model logic, the
tenacity retries, the prompts, the parser — is identical on Agent Platform. No streaming, no Files API,
so there is nothing else to port.

`location="global"` is the right default for Gemini 3 preview models (widest availability, pools
DSQ across regions). Keep it overridable so you can pin `us-central1` if you later need
data residency.

**Verify the model IDs before trusting them.** Agent Platform uses the same `gemini-3.1-flash-lite-preview`
/ `gemini-3-flash-preview` names, but preview availability differs from AI Studio. Confirm with a
one-shot script *before* deploying:

```bash
GEMINI_USE_VERTEX=true GOOGLE_CLOUD_PROJECT=$PROJECT GOOGLE_CLOUD_LOCATION=global \
  uv run python -c "
from google import genai
c = genai.Client(vertexai=True, project='$PROJECT', location='global')
print(c.models.generate_content(model='gemini-3.1-flash-lite-preview', contents=['say ok']).text)"
```

If a preview ID isn't served there, set `GEMINI_MODEL` / `GEMINI_FALLBACK_MODEL` to the
nearest GA equivalent — they're already env-driven, no code change needed.

Update `agent/.env.example` with the three new vars.

**Retune the Redis quota governor** (`backend/.env`). `GEMINI_RPM_LIMIT` / `TPM` / `RPD` in
`backend/src/deepfake_backend/redis_store.py::try_acquire_gemini_quota` were sized against AI
Studio's hard limits. Under DSQ there is no such ceiling, so these stop being a *quota* guard and
become a **cost governor** — which is still worth keeping, since Agent Platform will happily bill an
unbounded spike. Raise them to whatever daily spend you're willing to eat; don't remove them.

**Test:** `agent/tests/test_gemini_client.py` injects a fake client, so it keeps passing. Add one
assertion that `create_gemini_client` picks the Agent Platform branch when `GEMINI_USE_VERTEX=true`.

---

## Step 2 — GCS instead of Supabase Storage (zero code change)

`common/src/deepfake_common/s3_client.py` is a plain boto3 client with a configurable
`endpoint_url`. GCS exposes an **S3-compatible XML API with HMAC keys**, and the backend does all
uploads server-side (the extension POSTs base64 to `/v1/videos/{id}/frames`; there are no
presigned URLs anywhere), so this is purely an environment swap.

```bash
gcloud storage buckets create gs://odin-frames     --location=us-central1 --uniform-bucket-level-access
gcloud storage buckets create gs://odin-thumbnails --location=us-central1 --uniform-bucket-level-access
gcloud storage buckets add-iam-policy-binding gs://odin-thumbnails \
  --member=allUsers --role=roles/storage.objectViewer      # thumbnails bucket is public by design

# HMAC key for the boto3 path — bind it to a dedicated SA, not your user account
gcloud iam service-accounts create odin-storage
gcloud storage buckets add-iam-policy-binding gs://odin-frames \
  --member=serviceAccount:odin-storage@$PROJECT.iam.gserviceaccount.com --role=roles/storage.objectAdmin
gcloud storage buckets add-iam-policy-binding gs://odin-thumbnails \
  --member=serviceAccount:odin-storage@$PROJECT.iam.gserviceaccount.com --role=roles/storage.objectAdmin
gcloud storage hmac create odin-storage@$PROJECT.iam.gserviceaccount.com
```

New env for **both** backend and agent (the var names stay `SUPABASE_S3_*` — renaming them is
churn across `common`, `agent` and `backend` for no behavior gain; a one-line comment in the
`.env.example`s covers it):

```
SUPABASE_S3_ENDPOINT=https://storage.googleapis.com
SUPABASE_S3_REGION=us-central1
SUPABASE_S3_BUCKET=odin-frames
SUPABASE_S3_THUMBNAILS_BUCKET=odin-thumbnails        # backend only
SUPABASE_S3_ADDRESSING_STYLE=virtual
SUPABASE_S3_ACCESS_KEY_ID=<HMAC access id>
SUPABASE_S3_SECRET_ACCESS_KEY=<HMAC secret>
THUMBNAIL_CDN_BASE=https://storage.googleapis.com/odin-thumbnails
```

`THUMBNAIL_CDN_BASE` is the existing escape hatch in `backend/src/deepfake_backend/storage.py`
(`thumbnail_public_url()`) — setting it means public thumbnail URLs resolve to GCS with no code
edit.

No data migration: `frames` is ephemeral (deleted after each successful analysis). Existing
`thumbnails` objects can be copied once with `gcloud storage rsync`, or left behind if history
thumbnails are disposable — your call.

Add a **lifecycle rule** on `odin-frames` (delete objects older than 1 day) as a safety net for
frames orphaned by a failed job.

---

## Step 3 — Memorystore + VPC

```bash
gcloud services enable redis.googleapis.com aiplatform.googleapis.com run.googleapis.com \
    artifactregistry.googleapis.com secretmanager.googleapis.com vpcaccess.googleapis.com

gcloud redis instances create odin-redis --size=1 --region=us-central1 \
    --redis-version=redis_7_2 --tier=basic --network=default
gcloud redis instances describe odin-redis --region=us-central1 --format='value(host,port)'
```

Cloud Run reaches it via **Direct VPC egress** (`--network=default --subnet=default
--vpc-egress=private-ranges-only`) — no Serverless VPC Access connector needed, and no extra cost.

Redis holds the job queue, quota counters, scan progress, batch manifests **and the SSE pub/sub
channel** (`df:user:{id}:checks:events`). It is a hard singleton — every backend instance must
point at the same one. Basic tier has no failover; if Redis restarts, in-flight jobs are lost but
results already persisted to Postgres survive. Acceptable for now; Standard tier is a flag flip
when it isn't.

---

## Step 4 — Secrets

Everything currently in the gitignored `agent/.env` and `backend/.env` goes to Secret Manager —
pull the **real values from those files**, not the `.example`s.

```bash
printf %s "$VALUE" | gcloud secrets create SUPABASE_JWT_SECRET --data-file=-
```

Secrets to create: `SUPABASE_JWT_SECRET`, `DATABASE_URL`, `STRIPE_SECRET_KEY`,
`STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_ID`, `STRIPE_PRICE_ID_YEARLY`,
`STRIPE_PRICE_ID_TESTING`, `SUPABASE_S3_ACCESS_KEY_ID`,
`SUPABASE_S3_SECRET_ACCESS_KEY`. Non-secret config stays as plain `--set-env-vars`.

`GEMINI_API_KEY` is **not** needed once `GEMINI_USE_VERTEX=true` — Agent Platform authenticates via the
Cloud Run service account's ADC. Keep the AI Studio key out of GCP entirely.

Service accounts and roles:

| SA | Roles |
|---|---|
| `odin-agent` | `roles/aiplatform.user` (Gemini inference), `roles/secretmanager.secretAccessor` |
| `odin-backend` | `roles/secretmanager.secretAccessor`, `roles/run.invoker` on the agent service |
| `odin-storage` | `roles/storage.objectAdmin` on both buckets (HMAC identity only) |

---

## Step 5 — Build & push images

Both Python Dockerfiles `COPY common /app/common`, so **the build context must be the repo root**
with `-f`. That rules out `gcloud run deploy --source`. Build locally and push:

```bash
gcloud artifacts repositories create odin --repository-format=docker --location=us-central1
gcloud auth configure-docker us-central1-docker.pkg.dev

REPO=us-central1-docker.pkg.dev/$PROJECT/odin
docker build --platform linux/amd64 -f agent/Dockerfile   -t $REPO/agent:$TAG   .
docker build --platform linux/amd64 -f backend/Dockerfile -t $REPO/backend:$TAG .
docker build --platform linux/amd64 -t $REPO/landing:$TAG --build-arg SITE_URL=$SITE_URL ./landing
docker push $REPO/agent:$TAG && docker push $REPO/backend:$TAG && docker push $REPO/landing:$TAG
```

Pin `TAG` to the git short SHA so rollbacks are `gcloud run services update-traffic --to-revisions`.

Two build fixes worth doing while you're in there:
- `agent/Dockerfile` installs `gcc` that nothing needs any more (Pillow ships wheels) — drop it.
- Both Dockerfiles `pip install -e` from `pyproject.toml`, **ignoring the `uv.lock` files**, so
  production dependency versions drift from dev. Not blocking, but worth switching to
  `uv sync --frozen` before this is load-bearing.

---

## Step 6 — Deploy the three Cloud Run services

**agent** — stateless request/response, safe to scale to zero.

```bash
gcloud run deploy odin-agent --image=$REPO/agent:$TAG --region=us-central1 \
  --service-account=odin-agent@$PROJECT.iam.gserviceaccount.com \
  --ingress=internal --no-allow-unauthenticated \
  --port=8002 --cpu=1 --memory=2Gi --concurrency=8 --timeout=300 \
  --min-instances=0 --max-instances=20 \
  --set-env-vars=GEMINI_USE_VERTEX=true,GOOGLE_CLOUD_PROJECT=$PROJECT,GOOGLE_CLOUD_LOCATION=global,...
```

`--concurrency=8` matches the agent's internal `ThreadPoolExecutor(MAX_CONCURRENT_REQUESTS=8)` —
letting Cloud Run queue more than the pool can serve just adds latency. `--memory=2Gi` because
`agent/server.py` reads the whole request body into memory with no cap.

**backend** — scales to zero like everything else now (see `docs/gcp-infra.md` for the T8 Pub/Sub
migration that made this possible — jobs run on Pub/Sub push instead of an in-process poll loop).

```bash
gcloud run deploy odin-backend --image=$REPO/backend:$TAG --region=us-central1 \
  --service-account=odin-backend@$PROJECT.iam.gserviceaccount.com \
  --allow-unauthenticated --port=8003 --cpu=2 --memory=2Gi \
  --min-instances=0 --max-instances=10 \
  --concurrency=80 --timeout=840 \
  --network=default --subnet=default --vpc-egress=private-ranges-only \
  --set-env-vars=REDIS_URL=redis://<memorystore-ip>:6379/0,AGENT_BASE_URL=https://odin-agent-xxx.run.app,PUBSUB_PUSH_AUDIENCE=https://odin-backend-xxx.run.app/v1/jobs/push,PUBSUB_PUSH_SERVICE_ACCOUNT=odin-backend@$PROJECT.iam.gserviceaccount.com,... \
  --set-secrets=SUPABASE_JWT_SECRET=SUPABASE_JWT_SECRET:latest,DATABASE_URL=DATABASE_URL:latest,...
```

- **`--min-instances=0`** — there is no worker to keep warm any more; a Pub/Sub push wakes an
  instance on demand the same way an HTTP request does. (Previously this was pinned to `1` with
  `--no-cpu-throttling` because `lifespan` ran `WORKER_CONCURRENCY=8` in-process tasks polling
  Redis every 50 ms, which needed to never be CPU-throttled or paused — that loop is gone.)
- **`--timeout=840`** — `GET /v1/me/checks/events` is an SSE stream bounded to
  `CHECK_HISTORY_STREAM_SECONDS` (default 720s, see `backend/src/deepfake_backend/config.py`; #49).
  `scripts/gcp-deploy.sh` derives this flag as that value plus 120s of headroom rather than
  hardcoding it, so the two can't drift apart — the timeout must stay above the stream deadline or
  Cloud Run cuts streams before they close cleanly, defeating the clean-close reconnect path (#49).

Note the backend→agent hop uses `httpx` with a 130 s timeout and the extension matches it
(`AGENT_BATCH_TIMEOUT_MS = 130_000`), so the agent's 300 s Cloud Run timeout has ample headroom.
(Aside: `nginx/agent-lb.conf` sets `proxy_read_timeout 120s`, *under* the 130 s client budget —
a latent local-dev bug. Cloud Run doesn't use that file, but bump it to 140 s while you're here.)

Grant the invoker binding so backend can reach the internal agent:

```bash
gcloud run services add-iam-policy-binding odin-agent --region=us-central1 \
  --member=serviceAccount:odin-backend@$PROJECT.iam.gserviceaccount.com --role=roles/run.invoker
```

`--ingress=internal` requires the caller to be on the VPC — the backend's Direct VPC egress with
`private-ranges-only` does **not** route `*.run.app` through the VPC. Simplest correct setup:
set the agent to `--ingress=all --no-allow-unauthenticated` (IAM-gated, publicly routable but not
publicly callable) and have the backend attach an ID token. If you'd rather not add token minting
to `redis_store.py`, the alternative is `--vpc-egress=all-traffic` plus Private Google Access.
**Start with `--ingress=all --no-allow-unauthenticated` + ID token** — ~10 lines in the two httpx
call sites (`redis_store.py:536`, `routes/videos.py`) using `google.auth.transport.requests`.

**landing** — `--allow-unauthenticated --port=80 --min-instances=0 --memory=512Mi`. Map your
domain with `gcloud beta run domain-mappings create`, or keep it on Dokploy if you prefer; it's
independent of the rest.

Wrap all of the above in **`scripts/gcp-deploy.sh`** taking a service name argument, with config
(project, region, repo, image tags) at the top. One script, three functions, no framework.

Run it as `doppler run --project odin-deepfake --config prd -- scripts/gcp-deploy.sh <service> <verb>`.
Doppler's `prd` config holds the stable, non-derived inputs the script used to need as manual shell
exports (`SUPABASE_URL`, `SITE_URL`, `CORS_ALLOW_ORIGINS`, `GCS_BUCKET`, `GCS_THUMBNAILS_BUCKET`,
`THUMBNAIL_CDN_BASE`, `GOOGLE_CLOUD_LOCATION`) plus the five backend secrets
(`SUPABASE_JWT_SECRET`, `DATABASE_URL`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`,
`STRIPE_PRICE_ID`). Doppler is where a human edits those secrets; the script's
`sync_secrets_from_doppler` pushes any changed value into Secret Manager as a new version before
deploying backend, and Cloud Run still reads them via `--set-secrets` reference — the values never
land on the `gcloud` command line or in a Cloud Run revision's plain env vars. Running the script
without the `doppler run` wrapper still works (it warns and leaves Secret Manager untouched), it
just requires the same manual exports as before.

Deploy-time-derived values (`REDIS_URL`, `AGENT_BASE_URL`, `PUBSUB_PUSH_AUDIENCE`, and friends) stay
out of Doppler — the script computes those fresh from live `gcloud` state every run, which is the
whole point of #55's fix for the stale-URL bug.

---

## Step 7 — Wire up the clients

- `CORS_ALLOW_ORIGINS` on backend → landing's production origin. `CORS_ALLOW_ORIGIN_REGEX` already
  covers `chrome-extension://...`; Firefox uses `moz-extension://` — widen the regex if you ship
  Firefox.
- `STRIPE_CHECKOUT_SUCCESS_URL` / `CANCEL_URL` / `PORTAL_RETURN_URL` → backend Cloud Run URL.
- Stripe dashboard: point the webhook endpoint at `https://odin-backend-xxx.run.app/...` and put
  the new signing secret in Secret Manager.
- Rebuild the extension with `VITE_BACKEND_BASE=https://odin-backend-xxx.run.app` and reload it.
- Supabase Auth, Postgres and the `001–009` migrations are untouched. Migration 009 partitions
  `check_first` monthly and needs pg_cron or a manual monthly partition call — unchanged by this
  move, but don't forget it exists.

---

## Known risks

1. **Preview model availability on Agent Platform** — verify with the smoke test in Step 1 before deploying.
2. **Unbounded audio upload.** `POST /v1/videos/{id}/audio` takes a `MediaRecorder` blob with no
   size ceiling in code, and Cloud Run hard-caps request bodies at 32 MB. Long recordings will
   fail with an opaque 413. Add an explicit size check + clear error in the route.
3. **Redis is a stateful singleton** — quota counters and SSE pub/sub both require every backend
   instance to share one instance. Rules out multi-region until that's decoupled.
4. ~~`min-instances=1` + `--no-cpu-throttling` costs ~$35–45/mo on 2 vCPU / 2 GiB even at zero
   traffic~~ — resolved by the T8 Pub/Sub migration (see `docs/gcp-infra.md`): the backend now
   runs at `min-instances=0` with normal CPU throttling, since jobs arrive via Pub/Sub push
   instead of an always-on poll loop.

---

## Verification

1. `(cd agent && uv run pytest)` and `(cd backend && uv run pytest)` pass after the Agent Platform change.
2. Agent Platform smoke test script (Step 1) returns text.
3. GCS smoke test: run the backend locally against the GCS env vars, upload a frame batch, confirm
   objects land in `gs://odin-frames` and get deleted after analysis.
4. `curl https://odin-backend-xxx.run.app/health` (or the equivalent route).
5. **End-to-end:** load the rebuilt extension, play a YouTube video, watch the side panel produce a
   verdict. Then confirm in Cloud Logging that the agent logged an Agent Platform call, and in
   `gcloud redis` / Cloud Monitoring that the queue drained.
6. Confirm the queue survives idle: leave the backend 10 minutes with no traffic (it should scale to
   zero), then upload a frame batch and confirm Pub/Sub's push wakes an instance and the job completes.
7. SSE: open `/v1/me/checks/events` with curl and confirm it stays open past 5 minutes.
