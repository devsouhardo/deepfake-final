# ODIN — Deepfake Detection Stack

Browser extension that detects synthetic media on YouTube, TikTok, and X in real time, backed by
a Gemini-powered analysis pipeline running on GCP Cloud Run.

**Status**: live in production on `odin-deepfake` (Cloud Run, `us-central1`). Every push to `main`
auto-deploys via GitHub Actions. See [Production](#production) below.

**Live frontend**: https://odin-landing-484538001043.us-central1.run.app

| Directory | What it is |
|-----------|------------|
| [`extension/`](extension/README.md) | MV3 browser extension (Chrome/Edge/Firefox) — WXT + React. The user-facing product: scanning, side panel, auth, billing. |
| [`backend/`](backend/README.md) | FastAPI orchestrator (`:8003`) — accounts, Stripe billing, GCS storage, Pub/Sub job queue, check-first cache. |
| [`agent/`](agent/README.md) | Python Gemini analysis service (`:8002`) — builds contact sheets, scores frame batches. |
| `common/` | Shared Python package (GCS client, config) used by backend and agent. |
| [`landing/`](landing/README.md) | Marketing site (Vite + React). Deployed to Cloud Run (`odin-landing`) by the same CI/CD pipeline as backend/agent. |
| `nginx/` | Agent load-balancer config for local horizontal scaling. |
| `scripts/` | Local dev orchestration (`start.sh`, `stop.sh`, `docker-*.sh`) and GCP deploy/verify/measure. |
| `docs/gcp-infra.md` | Source of truth for what's actually provisioned in GCP — buckets, service accounts, secrets, Pub/Sub, CI/CD auth. |

## How a scan flows

1. The content script captures JPEG frames at 4 fps and POSTs them to the backend in batches of 20.
2. The backend checks the `check_first` cache for an existing verdict; on a miss it writes frames
   to GCS, records job state in Redis, and **publishes a job id to Pub/Sub**.
3. Pub/Sub **pushes** to `POST /v1/jobs/push` (OIDC-authenticated), which claims the job — an
   atomic `queued→running` compare-and-set, so at-least-once redelivery can't double-charge
   Gemini — and calls the agent.
4. The agent fetches the frames, tiles them into a 5×4 contact sheet in RAM (lossless PNG, never
   written to disk), and asks Gemini for one verdict per batch.
5. The verdict is written to Postgres (`check_first`), frames are deleted from GCS, and the result
   is pushed to the extension over SSE (`GET /v1/jobs/{id}/stream`).

There is **no in-process worker loop** — jobs arrive by push, so the backend scales to zero
(`--min-instances=0`, normal CPU throttling on both Cloud Run services). See
[`GCP_DEPLOY.md`](GCP_DEPLOY.md) for why (**read its Amendments section first** — four claims in
the original plan turned out wrong) and [`docs/gcp-infra.md`](docs/gcp-infra.md) for what's
actually deployed.

Full request/response contract between extension, backend, and agent: [`BATCH_CONTRACT.md`](BATCH_CONTRACT.md).

## Production

| | |
|---|---|
| Project | `odin-deepfake` (`484538001043`), region `us-central1` |
| Services | `odin-backend`, `odin-agent`, `odin-landing` — Cloud Run, `min-instances=0` |
| Job queue | Pub/Sub push (`df-jobs` → `df-jobs-push`), dead-letter to `df-jobs-dlq` after 5 attempts |
| Database | Supabase Postgres (`check_first`, user accounts) |
| Cache/queue state | Memorystore Redis, Basic tier, 1 GiB (`odin-redis`) |
| Frame/thumbnail storage | GCS (`odin-frames`, `odin-thumbnails`) via ADC — no static keys anywhere |
| Secrets | Doppler (`odin-deepfake` project, `prd` config) → synced into Secret Manager at deploy time |
| Landing page | `odin-landing` on Cloud Run, `--allow-unauthenticated`, same deploy as backend/agent — https://odin-landing-484538001043.us-central1.run.app |

### CI/CD

`.github/workflows/ci.yml` runs on every PR into `dev`/`main` and every push:

1. **`python`** — `common` + `agent` pytest, matrix over Python 3.11.
2. **`backend`** — pytest against a real `postgres:16-alpine` service (the `check_first`
   concurrency tests need real row locking, not mocks).
3. **`extension`** — `pnpm compile`, `pnpm test`, `pnpm build`.
4. **`deploy`** — only on a push that lands directly on `main`, gated on all three jobs above
   passing. Authenticates to GCP via **Workload Identity Federation** (no static GCP key stored
   anywhere; the OIDC trust is scoped to `ledgercross-team/deepfake-final` on `refs/heads/main`
   only), pulls deploy secrets from Doppler, and runs
   `scripts/gcp-deploy.sh all all` — the same command a human would run locally.

`dev` is the integration branch and never deploys. `main` has a repository ruleset requiring PRs —
**no direct pushes**, including from admin accounts. Note that CI on `dev` is currently
**advisory only** — no required status checks are wired up there yet, so a PR can merge into `dev`
without the suite passing (tracked as an open item in
[`PRODUCTION_READINESS_PLAN.md`](PRODUCTION_READINESS_PLAN.md#phase-1--ci-47--done)). What actually
gates production is the `deploy` job's `needs: [python, backend, extension]` on `main`.

To deploy by hand:

```bash
doppler run --project odin-deepfake --config prd -- scripts/gcp-deploy.sh all all
scripts/gcp-verify.sh    # diffs live gcloud state against what dev expects
```

## Quickstart (devcontainer — one command)

Requires Docker + VS Code (or the [devcontainer CLI](https://github.com/devcontainers/cli)).

- **VS Code**: open the repo → "Reopen in Container".
- **CLI**: `npx @devcontainers/cli up --workspace-folder .`

The container installs uv + pnpm, syncs all Python workspaces, installs extension deps, and copies
`.env.example` → `.env` for each service. Fill in secrets (`GEMINI_API_KEY`, Supabase, Stripe) in
`agent/.env` and `backend/.env`, then:

```bash
scripts/start.sh              # agent :8002 + backend :8003 (auto-starts Redis via docker)
cd extension && pnpm build    # then load .output/chrome-mv3/ via chrome://extensions
```

> The devcontainer has no GUI browser, so use `pnpm build` and load the output in your host
> browser. `pnpm dev` (HMR + auto-launch) is for host-machine development.

## Quickstart (manual)

Prereqs: [uv](https://docs.astral.sh/uv/), Node 20+ (pnpm via `corepack enable pnpm`), Docker (for
Redis), and the gcloud CLI if you want a real Pub/Sub emulator.

```bash
# Python services (--extra dev pulls in pytest)
(cd common && uv sync --extra dev) && (cd agent && uv sync --extra dev) && (cd backend && uv sync --extra dev)
cp agent/.env.example agent/.env         # set GEMINI_API_KEY
cp backend/.env.example backend/.env     # set Supabase/Stripe, leave CHECK_FIRST_ENABLED=false to skip Postgres
scripts/start.sh                         # or: docker compose up -d for the full compose stack

# Extension
cd extension && pnpm install
cp .env.example .env                     # defaults point at the local backend/agent
pnpm dev                                 # opens a browser with the extension loaded (HMR)
```

### Running the job queue locally

Pub/Sub push needs a publicly reachable URL, which localhost is not. For local dev the backend
instead **pulls** from a subscription, through the exact same `job_runner.process_job` the push
route uses. `scripts/start.sh` does **not** start the emulator for you — run it yourself:

```bash
gcloud beta emulators pubsub start --project=odin-deepfake
```

then in `backend/.env`:

```env
PUBSUB_LOCAL_PULL=true
PUBSUB_EMULATOR_HOST=localhost:8085
```

Create the topic and subscription against the emulator using the names in
[`docs/gcp-infra.md`](docs/gcp-infra.md#pubsub-job-queue-t8) (`df-jobs`, `df-jobs-local-pull`).
Without this, uploads succeed but nothing ever gets analyzed.

### Storage and Gemini credentials

Both services reach GCS with **Application Default Credentials** — there are no access keys, no
HMAC secrets, and no `odin-storage` service account (the org's
`constraints/iam.disableServiceAccountKeyCreation` policy blocks key creation; see `docs/gcp-infra.md`).
Locally: `gcloud auth application-default login`.

The agent talks to Gemini one of two ways:

- **AI Studio** (default, local dev): set `GEMINI_API_KEY`.
- **Gemini Enterprise Agent Platform** (production): set `GEMINI_USE_VERTEX=true` plus
  `GOOGLE_CLOUD_PROJECT`; credentials come from ADC and `GEMINI_API_KEY` is unused. Model IDs do
  **not** carry over between the two — see [`GCP_DEPLOY.md`](GCP_DEPLOY.md)'s Amendments section
  for the current production model.

### The compose stack

`docker compose up -d` brings up Redis, the agent, the backend, and the landing page on these host
ports:

| Service | Host address |
|---|---|
| Redis   | `redis://127.0.0.1:6379` |
| Agent   | `http://127.0.0.1:8002` |
| Backend | `http://127.0.0.1:8003` |
| Landing | `http://127.0.0.1:8081` |

Set `VITE_BACKEND_BASE=http://127.0.0.1:8003` in the extension when using it. After a code change,
`docker compose build backend agent && docker compose up -d`.

Running several agent replicas locally is not supported — production is Cloud Run, which load
balances and autoscales itself (`scripts/gcp-deploy.sh`).

## Testing

```bash
(cd backend && uv run pytest)     # orchestrator: API, billing, Pub/Sub push, check-first
(cd agent && uv run pytest)       # analyzer: contracts, Gemini client, GCS batching
(cd common && uv run pytest)      # shared GCS client
(cd extension && pnpm compile)    # extension typecheck
(cd extension && pnpm test)       # extension unit tests
(cd extension && pnpm build)      # full production build (chrome); build:firefox / build:edge
```

This is exactly what CI runs — see [CI/CD](#cicd) above. The backend suite is network-free by
construction: an autouse fixture in `backend/tests/conftest.py` fails any test that reaches real
GCS. Don't weaken it — it exists because a live delete was escaping into a background thread and
the suite still reported green.

Manual extension verification: `pnpm dev` opens youtube.com with the extension loaded — the side
panel shows scan state; content-script logs are prefixed `[ODIN]`.

**Local footgun**: backend tests must run with `USER_DB_ENABLED` unset or explicitly `false`. A
gitignored `backend/.env` with `USER_DB_ENABLED=true` (common if you've been running the dev
server manually) makes every `_enforce_account_gates`-covered test fail with 401, because
pydantic-settings loads `.env` by default. Not a bug in the suite — just easy to trip over.

## API surface

Full route list and request/response shapes live in each service's own README:
[`backend/README.md#api`](backend/README.md#api) and [`agent/README.md`](agent/README.md). Quick
orientation:

- `GET /health` — both backend (`:8003`) and agent (`:8002`)
- `POST /v1/videos/{video_id}/frames` — client uploads a frame batch
- `GET /v1/jobs/{job_id}/stream` — SSE stream of job status
- `GET /v1/check-first/{video_uuid}` — cached global verdict for a video
- `POST /v1/billing/checkout-session`, `POST /v1/webhooks/stripe` — Stripe trial/subscription flow
- `POST /v1/jobs/push`, `POST /v1/jobs/push/dead-letter` — Pub/Sub delivery targets, not for client use

## Contributing

- **Branches**: `dev` is the integration branch — open PRs against it, not `main`. `main` only
  moves via PR from `dev` and auto-deploys to production on merge.
- **Commits**: Conventional Commits, scoped — `feat(extension): ...`, `fix(backend): ...`, `chore: ...`.
- **PRs**: short behavior summary, test commands you ran, screenshots/recordings for extension UI changes.
- **Style**: TS — kebab-case files, PascalCase React exports, `use-*` hooks, 2-space indent.
  Python — `src/` layout, snake_case, 4-space indent. Match surrounding code.
- **Tests**: add pytest coverage beside the package you touch; extension changes must pass
  `pnpm compile`, `pnpm test`, and `pnpm build`. The `main-merge` and `dev-merge` branch rulesets
  require every CI job green before a PR can merge into either branch — a red PR is blocked at
  the GitHub level, not just by convention.
- **Secrets**: never commit `.env` — only `.env.example` templates are tracked. Production secrets
  live in Doppler, not in the repo or in GitHub secrets (only `DOPPLER_TOKEN` itself is a repo secret).

## Further reading

- [`GCP_DEPLOY.md`](GCP_DEPLOY.md) — the GCP migration plan. **Read the Amendments section
  first**; several things in the original body turned out to be wrong (model IDs, GCS auth
  method, Gemini quota handling, real idle cost).
- [`docs/gcp-infra.md`](docs/gcp-infra.md) — what is actually provisioned: buckets, service
  accounts, secrets, Pub/Sub topics/subscriptions, Workload Identity Federation setup for CI/CD,
  Memorystore.
- [`PRODUCTION_READINESS_PLAN.md`](PRODUCTION_READINESS_PLAN.md) — phase-by-phase history of
  taking the stack from "parked" to live production traffic (CI, race fixes, the live redeploy,
  P2 cleanup).
- [`BATCH_CONTRACT.md`](BATCH_CONTRACT.md) — the frame-batch contract shared by extension,
  backend, and agent.
- [`extension/README.md`](extension/README.md) — browser support matrix, store packaging, OAuth setup.
- [`backend/README.md`](backend/README.md) — full API list, `check_first` Postgres setup, thumbnails.
- [`agent/README.md`](agent/README.md) — batch/response contract in full, local CLI (`deepfake-agent`).
- [`landing/README.md`](landing/README.md) — media pipeline, Cloud Run deploy.

Working notes are gitignored, not missing: assistant context (`CLAUDE.md`, `AGENTS.md`, `.claude/`,
`.impeccable/`) and design/product scaffolding (`landing/DESIGN.md`, `landing/DESIGN-1PASSWORD.md`,
`landing/PRODUCT.md`) live locally. The landing page's design values are all in
`landing/src/styles/tokens.css`, and its media pipeline is `landing/scripts/encode-media.sh` — both
tracked, both self-documenting.
