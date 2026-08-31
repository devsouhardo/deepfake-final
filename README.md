# ODIN — Deepfake Detection Stack

Browser extension that detects synthetic media on YouTube, TikTok, and X, backed by a Python analysis pipeline.

| Directory | What it is |
|-----------|------------|
| `extension/` | MV3 browser extension (Chrome/Edge/Firefox) — WXT + React. The user-facing product. |
| `backend/` | FastAPI orchestrator (`:8003`) — accounts, Stripe billing, GCS storage, Pub/Sub job queue, check-first cache. |
| `agent/` | Python Gemini analysis service (`:8002`) — scores frame batches. |
| `common/` | Shared Python package (S3 client/config) used by backend and agent. |
| `landing/` | Marketing site (Vite + React). Built and served by nginx in compose on `:8081`. |
| `nginx/` | Agent load-balancer config for horizontal scaling. |
| `scripts/` | Local dev orchestration (`start.sh`, `stop.sh`, `docker-*.sh`). |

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

Prereqs: [uv](https://docs.astral.sh/uv/), Node 20+ (pnpm via `corepack enable pnpm`), Docker (for Redis).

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

Horizontal agent scaling: `docker compose -f docker-compose.yml -f docker-compose.scale.yml up --scale agent=4`.

## Testing

```bash
(cd backend && uv run pytest)     # orchestrator: API, billing, queue, check-first
(cd agent && uv run pytest)       # analyzer: contracts, Gemini client, S3 batching
(cd common && uv run pytest)      # shared S3 client
(cd extension && pnpm compile)    # extension typecheck
(cd extension && pnpm build)      # full production build (chrome); build:firefox / build:edge
```

Manual extension verification: `pnpm dev` opens youtube.com with the extension loaded — the side panel shows scan state; content-script logs are prefixed `[ODIN]`.

## Contributing

- **Commits**: Conventional Commits, scoped — `feat(extension): ...`, `fix(backend): ...`, `chore: ...`.
- **PRs**: short behavior summary, test commands you ran, screenshots/recordings for extension UI changes.
- **Style**: TS — kebab-case files, PascalCase React exports, `use-*` hooks, 2-space indent. Python — `src/` layout, snake_case, 4-space indent. Match surrounding code.
- **Tests**: add pytest coverage beside the package you touch; extension changes must pass `pnpm compile` and `pnpm build`.
- **Secrets**: never commit `.env` — only `.env.example` templates are tracked.

See `extension/README.md` for extension-specific docs (browser support matrix, store packaging, OAuth setup) and `BATCH_CONTRACT.md` for the backend ↔ agent batch contract.

Working notes are gitignored, not missing: assistant context (`CLAUDE.md`, `AGENTS.md`, `.claude/`, `.impeccable/`) and the design/product scaffolding (`landing/DESIGN.md`, `landing/DESIGN-1PASSWORD.md`, `landing/PRODUCT.md`) live locally. The landing page's design values are all in `landing/src/styles/tokens.css`, and its media pipeline is `landing/scripts/encode-media.sh` — both tracked, both self-documenting.
