# CLAUDE.md

Guidance to Claude Code (claude.ai/code) for this repo.

## Monorepo layout

Four services under `deepfake-final/`:

| Dir | Lang / framework | Default port | Role |
|-----|-----------------|--------------|------|
| `agent/` | Python, stdlib `ThreadingHTTPServer` | 8002 | Stateless frame analysis via Gemini |
| `backend/` | Python, FastAPI + asyncio | 8003 | Orchestration: S3 storage, Redis job queue, quotas, Stripe, Postgres |
| `frontend/` | Next.js 16, React 19, Tailwind v4 | 3000 | Marketing + onboarding web app |
| `extension/` | TypeScript, Vite + @crxjs | — | Chrome extension: captures YouTube frames |

## Commands

### Agent (Python, `uv`)

```bash
cd agent
uv sync
uv run deepfake-agent serve          # starts HTTP server on :8002
pytest -v                            # run all tests
pytest tests/test_server.py -v       # single file
```

### Backend (Python, `uv`)

```bash
cd backend
uv sync
uv run deepfake-backend              # starts FastAPI on :8003
pytest -v
pytest tests/test_app.py::test_fn -v
```

### Start both together (with auto Redis)

```bash
./scripts/start.sh   # starts agent (bg) then backend (fg), spins up Redis via Docker if needed
./scripts/stop.sh    # stops background agent
```

### Docker (full stack)

```bash
./scripts/docker-up.sh    # builds + starts redis + agent + backend
./scripts/docker-down.sh
```

### Frontend (pnpm)

```bash
cd frontend
pnpm install
pnpm dev          # Next.js dev server on :3000
pnpm lint
pnpm typecheck    # tsc --noEmit
pnpm build
```

### Extension (pnpm)

```bash
cd extension
pnpm install
pnpm dev    # Vite HMR build into dist/, load unpacked in Chrome
pnpm build  # production build
```

## Environment setup

Copy `.env.example` → `.env` in each service dir. Required secrets:

- **agent**: `GEMINI_API_KEY`
- **backend**: `SUPABASE_S3_*` (frames bucket), `REDIS_URL`, `SUPABASE_URL` + `SUPABASE_JWT_SECRET` (auth), optionally `STRIPE_*` + `DATABASE_URL` for billing/accounts
- **frontend**: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `NEXT_PUBLIC_BACKEND_BASE`, `NEXT_PUBLIC_EXTENSION_ID` (extension session handoff — required for `?source=extension` flow); optionally `NEXT_PUBLIC_EXTENSION_STORE_URL` (store link), `NEXT_PUBLIC_ANALYSIS_API_URL` (homepage demo scanner)
- **extension**: `VITE_AGENT_BASE` or `VITE_BACKEND_BASE` (one required); `VITE_ONBOARDING_URL` (optional, defaults to `http://localhost:3000/onboarding` — opened when user not authenticated)

`CHECK_FIRST_ENABLED=false` and `USER_DB_ENABLED=false` by default — Redis-only mode runs without Postgres.

## Architecture

### Data flow

```
Extension (YouTube)
  → captures frames at constant 4 fps (`FRAME_CAPTURE_FPS = 4`), 20-frame batches
  → POST /v1/videos/{id}/frames  (backend: uploads to Supabase S3, manifests in Redis)
  → POST /v1/videos/{id}/analyze (backend: enqueues one Redis job per batch)
    → backend workers call agent POST /v1/analyze/batch
      → agent builds 5×4 contact sheet in RAM, sends to Gemini
      → returns { batch_verdict: "deepfake"|"authentic", confidence, suspicious_frame_numbers }
  → backend aggregates, writes to Supabase check_first table
  → Extension polls GET /v1/jobs/{id} → shows verdict overlay
```

Alternatively, extension can skip backend via `VITE_AGENT_BASE` (direct agent mode, no S3/Redis/check_first).

### Agent (`agent/src/deepfake_grid_analyzer/`)

- `server.py` — stdlib HTTP server; routes to `analyzer.py`
- `analyzer.py` — `BatchAnalyzer`: decodes frames, calls `grids.py` + `gemini_client.py`
- `grids.py` — builds 5×4 contact sheet (PNG, in RAM, never written to disk)
- `gemini_client.py` — Gemini API call with retry via tenacity
- `parser.py` — parses Gemini text response into structured verdict
- `s3_batch.py` — `/v1/analyze/batch/s3` variant: downloads frames from S3 before analysis
- `contracts.py` — request/response Pydantic models and validation

### Backend (`backend/src/deepfake_backend/`)

- `main.py` — FastAPI app factory; all routes inline; lifespan starts in-process workers
- `redis_store.py` — `JobStore`: all Redis ops; `run_worker_loop` drives job processing
- `check_first_store.py` — global per-video verdict table (Postgres `public.check_first`)
- `user_accounts_store.py` / `user_video_checks_store.py` — per-user data (optional, `USER_DB_ENABLED`)
- `auth.py` — Supabase JWT verification (ES256 via JWKS or legacy HS256)
- `account_gates.py` — enforces daily limits and access status checks
- `billing/stripe_service.py` — Stripe Checkout, portal, webhook handling
- `storage.py` — Supabase S3-compatible frame upload/delete via boto3
- `config.py` — `Settings` (pydantic-settings); single source for all env vars

Redis key schema: all keys prefixed `df:`. Job keys: `df:job:{id}`. Quota keys: `df:quota:gemini:*`. Scan manifests: `df:scan:{video_id}:{scan_id}:*`.

### Frontend (`frontend/src/`)

- `app/` — Next.js App Router; `page.tsx` (marketing/scanner), `app/onboarding/` (4-step flow)
- `lib/backend-api.ts` — typed fetch wrappers for backend routes
- `lib/analyze-video.ts` — homepage link scan logic
- `hooks/use-onboarding-guard.ts` — redirects based on `account.onboarding_status`; all onboarding pages use this
- `hooks/use-onboarding-session.ts` — `useOnboardingSession`: unified session + account state for onboarding; detects `?source=extension` param as `fromExtension`; calls `sendSessionToExtension` on auth; exposes `querySuffix` (`"?source=extension"` or `""`) to append on all redirects; `redirectForAccount` calls `onboardingPathForAccount(acct)` to derive target path
- `lib/extension-handoff.ts` — posts session token to extension via `chrome.runtime.sendMessage`
- Design tokens in `globals.css` follow `DESIGN.md`: single teal accent `#07c7aa`, dark navy bg, verdict colors only for Real/Deepfake/Not Sure

Onboarding step order: `auth` → `phone` (optional, gated by `NEXT_PUBLIC_PHONE_VERIFICATION_REQUIRED`) → `billing` → `done`. `onboarding_status` field on account drives which page guard redirects to. When triggered from extension, `?source=extension` propagates through every redirect so `sendSessionToExtension` fires on completion.

### Extension (`extension/src/`)

- `content/main.ts` — injected into YouTube pages; two scan modes:
  - **Regular video** (`FrameCaptureSession`): captures 270×480 JPEG frames at 4 fps (quality 0.82), 20-frame batches; stops on scroll-down or video end
  - **Shorts** (`ShortsScanSession`): scroll-triggered restarts via `scheduleShortsScrollRestart`; debounced 450 ms; restarts if `currentTime < 2 s` on new video
  - `USE_BACKEND_ORCHESTRATOR` (derived from `VITE_BACKEND_BASE` at build time) switches between backend-orchestrated and direct-agent paths at runtime
  - `chrome.storage.sync` key `veriRealEnabled` — global on/off toggle; toggling off stops all scans and clears all badges
  - Verification identity state: keyed by content identity string, TTL 10 min (`VERIFICATION_TTL_MS`), max 50 entries (`MAX_VERIFICATION_IDENTITIES`)
  - Context recovery: up to 3 attempts (`MAX_CONTEXT_RECOVERY_ATTEMPTS`) on extension context invalidation before giving up
  - Opens `VITE_ONBOARDING_URL?source=extension` in new tab when backend returns gate/auth error
- `content/analysis-status-pill.ts` — DOM overlay showing analysis status
- `content/seekbar-markers.ts` — marks suspicious frames on seekbar
- `background/service-worker.ts` — handles messages, stores session token, calls backend/agent; `buildAgentBatchFormData` constructs multipart form with `scan_id`, `batch_index`, `batch_start_frame`, `batch_end_frame`, per-frame metadata
- `popup/App.tsx` — React popup UI
- `shared/types.ts` — all shared TypeScript types across content/background/popup

### Database migrations

Run in order against Supabase SQL Editor (`backend/migrations/`):

1. `001_check_first.sql` — global video verification table
2. `002_user_accounts.sql` — user accounts (requires `USER_DB_ENABLED=true`)
3. `003_user_video_checks.sql` — per-user session tracking
4. `004_auth_rls.sql` — RLS policies
5. `005_auth_triggers.sql` — auth triggers (auto-creates accounts on signup)

## Key invariants

- **Agent is batch-level only.** Never makes uid-level or final video decisions — backend's job.
- **Frame numbers are global and 1-based**, never reset between batches within scan.
- **`check_first` is global** (not per-user). Any user's completed scan updates it for everyone.
- **`USER_DB_ENABLED=false`** disables all account/billing routes (return 503). Core frame analysis still works.
- **`DELETE_FRAMES_AFTER_SUCCESS=true`** — S3 objects deleted after successful agent response. Set false to keep frames for debugging.
- Backend auth routes by JWT `alg` header: `HS256` tokens use `SUPABASE_JWT_SECRET`; all other algs (e.g. ES256 from Supabase JWT Signing Keys) use JWKS fetched from `SUPABASE_URL`.
- **Extension on/off** is `chrome.storage.sync` key `veriRealEnabled` (boolean); toggling off calls `stopShortsScanSession` and `clearAllBadges` — do not bypass with direct DOM manipulation.
- **Extension onboarding flow**: `?source=extension` propagates through every onboarding redirect; `useOnboardingSession.fromExtension` is canonical flag; `querySuffix` must append to all `router.replace` calls in onboarding pages.
- **Frame capture deduplication**: `completedFrameCaptureKeys` map keyed by `youtube:{video_id}:{duration}` prevents re-scanning same video in session.

<!-- dgc-policy-v11 -->
# Dual-Graph Context Policy

Project uses local dual-graph MCP server for efficient context retrieval.

## MANDATORY: Always follow this order

1. **Call `graph_continue` first** — before any file exploration, grep, or code reading.

2. **If `graph_continue` returns `needs_project=true`**: call `graph_scan` with current project dir (`pwd`). Do NOT ask user.

3. **If `graph_continue` returns `skip=true`**: project has fewer than 5 files. Do NOT do broad or recursive exploration. Read only specific files if names mentioned, or ask user what to work on.

4. **Read `recommended_files`** using `graph_read` — **one call per file**.
   - `graph_read` accepts single `file` parameter (string). Call separately for each recommended file. Do NOT pass array or batch multiple files into one call.
   - `recommended_files` may contain `file::symbol` entries (e.g. `src/auth.ts::handleLogin`). Pass verbatim to `graph_read(file: "src/auth.ts::handleLogin")` — reads only that symbol's lines, not full file.
   - Example: if `recommended_files` is `["src/auth.ts::handleLogin", "src/db.ts"]`, call `graph_read(file: "src/auth.ts::handleLogin")` and `graph_read(file: "src/db.ts")` as two separate calls (can be parallel).

5. **Check `confidence` and obey caps strictly:**
   - `confidence=high` -> Stop. Do NOT grep or explore further.
   - `confidence=medium` -> If recommended files insufficient, call `fallback_rg` at most `max_supplementary_greps` time(s) with specific terms, then `graph_read` at most `max_supplementary_files` additional file(s). Then stop.
   - `confidence=low` -> Call `fallback_rg` at most `max_supplementary_greps` time(s), then `graph_read` at most `max_supplementary_files` file(s). Then stop.

## Token Usage

`token-counter` MCP available for tracking live token usage.

- Check tokens before reading large file/text: `count_tokens({text: "<content>"})`
- Log actual usage after task (if user asks): `log_usage({input_tokens: <est>, output_tokens: <est>, description: "<task>"})`
- Show running session cost: `get_session_stats()`

Live dashboard URL printed at startup next to "Token usage".

## Rules

- Do NOT use `rg`, `grep`, or bash file exploration before calling `graph_continue`.
- Do NOT do broad/recursive exploration at any confidence level.
- `max_supplementary_greps` and `max_supplementary_files` are hard caps — never exceed.
- Do NOT dump full chat history.
- Do NOT call `graph_retrieve` more than once per turn.
- After edits, call `graph_register_edit` with changed files. Use `file::symbol` notation (e.g. `src/auth.ts::handleLogin`) when edit targets specific function, class, or hook.

## Context Store

When making decision, identifying task, noting next step, fact, or blocker, call `graph_add_memory`.

**To add entry:**
```
graph_add_memory(type="decision|task|next|fact|blocker", content="one sentence max 15 words", tags=["topic"], files=["relevant/file.ts"])
```

**Do NOT write context-store.json directly** — always use `graph_add_memory`. Applies pruning, keeps store healthy.

**Rules:**
- Only log things worth remembering across sessions (not every minor detail)
- `content` must be under 15 words
- `files` lists files this decision/task relates to (can be empty)
- Log immediately when item arises — not at session end

## Session End

When user signals done (e.g. "bye", "done", "wrap up", "end session"), update `CONTEXT.md` in project root with:
- **Current Task**: one sentence on what was being worked on
- **Key Decisions**: bullet list, max 3 items
- **Next Steps**: bullet list, max 3 items

Keep `CONTEXT.md` under 20 lines total. Do NOT summarize full conversation — only what's needed to resume next session.