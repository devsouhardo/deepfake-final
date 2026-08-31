# ODIN — Deepfake Detection Stack

Browser extension that detects synthetic media on YouTube, TikTok, and X, backed by a Python analysis pipeline.

| Directory | What it is |
|-----------|------------|
| `extension/` | MV3 browser extension (Chrome/Edge/Firefox) — WXT + React. The user-facing product. |
| `backend/` | FastAPI orchestrator (`:8003`) — accounts, Stripe billing, GCS storage, Pub/Sub job queue, check-first cache. |
| `agent/` | Python Gemini analysis service (`:8002`) — scores frame batches. |
| `common/` | Shared Python package (GCS client/config) used by backend and agent. |
| `landing/` | Marketing site (Vite + React). Built and served by nginx in compose on `:8081`. |
| `nginx/` | Agent load-balancer config for local horizontal scaling. |
| `scripts/` | Local dev orchestration (`start.sh`, `stop.sh`, `docker-*.sh`) and `gcp-deploy.sh`. |

## How a scan flows

1. The content script captures JPEG frames at 4 fps and POSTs them to the backend in batches of 20.
2. The backend writes frames to GCS, records job state in Redis, and **publishes a job id to Pub/Sub**.
3. Pub/Sub **pushes** to `POST /v1/jobs/push`, which claims the job (an atomic `queued→running`
   compare-and-set, so at-least-once redelivery can't double-charge Gemini) and calls the agent.
4. The agent fetches the frames, tiles them into a 5x4 contact sheet with Pillow, and asks Gemini
   for one verdict per batch.
5. The verdict lands in Postgres (`check_first`), frames are deleted from GCS, and the result is
   pushed to the extension over SSE.

There is **no in-process worker loop** — jobs arrive by push, so the backend scales to zero. See
[`GCP_DEPLOY.md`](GCP_DEPLOY.md) for why, and read its Amendments section first.

## Quickstart (devcontainer — one command)

Requires Docker + VS Code (or the [devcontainer CLI](https://github.com/devcontainers/cli)).

- **VS Code**: open the repo → "Reopen in Container".
- **CLI**: `npx @devcontainers/cli up --workspace-folder .`

The container installs uv + pnpm, syncs all Python workspaces, installs extension deps, and copies `.env.example` → `.env` for each service. Fill in secrets (`GEMINI_API_KEY`, Supabase, Stripe) in `agent/.env` and `backend/.env`, then:

```bash
scripts/start.sh              # agent :8002 + backend :8003 (auto-starts Redis via docker)
cd extension && pnpm build    # then load .output/chrome-mv3/ via chrome://extensions
```

> The devcontainer has no GUI browser, so use `pnpm build` and load the output in your host browser. `pnpm dev` (HMR + auto-launch) is for host-machine development.

## Quickstart (manual)

Prereqs: [uv](https://docs.astral.sh/uv/), Node 20+ (pnpm via `corepack enable pnpm`), Docker (for Redis), and the gcloud CLI if you want a real Pub/Sub emulator.

```bash
# Python services (--extra dev pulls in pytest)
(cd common && uv sync --extra dev) && (cd agent && uv sync --extra dev) && (cd backend && uv sync --extra dev)
cp agent/.env.example agent/.env         # set GEMINI_API_KEY etc.
cp backend/.env.example backend/.env     # set Supabase/Stripe etc.
scripts/start.sh                         # or: scripts/docker-up.sh for the full compose stack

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

```
PUBSUB_LOCAL_PULL=true
PUBSUB_EMULATOR_HOST=localhost:8085
```

Create the topic and subscription against the emulator using the names in
[`docs/gcp-infra.md`](docs/gcp-infra.md). Without this, uploads succeed but nothing ever analyses them.

### Storage and Gemini credentials

Both services reach Google Cloud Storage with **Application Default Credentials** — there are no
access keys. Locally: `gcloud auth application-default login`.

The agent talks to Gemini one of two ways:

- **AI Studio** (default): set `GEMINI_API_KEY`.
- **Gemini Enterprise Agent Platform** (production): set `GEMINI_USE_VERTEX=true` plus
  `GOOGLE_CLOUD_PROJECT`; credentials come from ADC and `GEMINI_API_KEY` is unused.

Horizontal agent scaling in compose: `docker compose -f docker-compose.yml -f docker-compose.scale.yml up --scale agent=4`.

## Deploying to GCP

The stack targets Cloud Run in project `odin-deepfake` (`us-central1`).

```bash
scripts/gcp-deploy.sh all all      # build, push, deploy agent + backend + landing
```

- [`GCP_DEPLOY.md`](GCP_DEPLOY.md) — the migration plan. **Read the Amendments section first**; four things in the original body turned out to be wrong.
- [`docs/gcp-infra.md`](docs/gcp-infra.md) — what is actually provisioned: buckets, service accounts, secrets, Pub/Sub topics.

The backend deploys at `--min-instances=0` with normal CPU throttling. Do not add
`--min-instances=1` or `--no-cpu-throttling` — that pairing put Cloud Run on instance-based
billing and cost ~$105/mo at zero traffic, which is precisely what the Pub/Sub queue removed.

## Testing

```bash
(cd backend && uv run pytest)     # orchestrator: API, billing, Pub/Sub push, check-first  (82)
(cd agent && uv run pytest)       # analyzer: contracts, Gemini client, GCS batching        (46)
(cd common && uv run pytest)      # shared GCS client                                        (7)
(cd extension && pnpm compile)    # extension typecheck
(cd extension && pnpm build)      # full production build (chrome); build:firefox / build:edge
```

The backend suite is network-free by construction: an autouse fixture in `backend/tests/conftest.py`
fails any test that reaches real GCS. Don't weaken it — it exists because a live delete was
escaping into a background thread and the suite still reported green.

Manual extension verification: `pnpm dev` opens youtube.com with the extension loaded — the side panel shows scan state; content-script logs are prefixed `[ODIN]`.

## Contributing

- **Branches**: `dev` is the integration branch — open PRs against it, not `main`.
- **Commits**: Conventional Commits, scoped — `feat(extension): ...`, `fix(backend): ...`, `chore: ...`.
- **PRs**: short behavior summary, test commands you ran, screenshots/recordings for extension UI changes.
- **Style**: TS — kebab-case files, PascalCase React exports, `use-*` hooks, 2-space indent. Python — `src/` layout, snake_case, 4-space indent. Match surrounding code.
- **Tests**: add pytest coverage beside the package you touch; extension changes must pass `pnpm compile` and `pnpm build`.
- **Secrets**: never commit `.env` — only `.env.example` templates are tracked.

See `extension/README.md` for extension-specific docs (browser support matrix, store packaging, OAuth setup) and `BATCH_CONTRACT.md` for the backend ↔ agent batch contract.

Working notes are gitignored, not missing: assistant context (`CLAUDE.md`, `AGENTS.md`, `.claude/`, `.impeccable/`) and the design/product scaffolding (`landing/DESIGN.md`, `landing/DESIGN-1PASSWORD.md`, `landing/PRODUCT.md`) live locally. The landing page's design values are all in `landing/src/styles/tokens.css`, and its media pipeline is `landing/scripts/encode-media.sh` — both tracked, both self-documenting.
