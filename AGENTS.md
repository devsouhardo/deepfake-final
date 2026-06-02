# Repository Guidelines

## Project Structure & Module Organization

This repository is a four-part deepfake detection stack. `frontend/` is a Next.js 16 + React 19 app with pages in `src/app`, UI in `src/components`, hooks in `src/hooks`, and helpers in `src/lib`. `extension/` is a Manifest V3 Chrome extension; popup code lives in `src/popup`, content scripts in `src/content`, and background code in `src/background`. `backend/` is the FastAPI orchestrator under `src/deepfake_backend`, with SQL migrations in `migrations/` and tests in `tests/`. `agent/` is the Python Gemini analysis service under `src/deepfake_grid_analyzer`. Root `scripts/` and `docker-compose.yml` coordinate Redis, backend, and agent.

## Build, Test, and Development Commands

- `scripts/start.sh`: start local Redis if needed, then agent on `:8002` and backend on `:8003`.
- `scripts/stop.sh`: stop local agent/backend listeners and the helper Redis container.
- `scripts/docker-up.sh`: start the Redis, agent, and backend compose stack.
- `cd frontend && pnpm dev`: run the web app on `:3000`; use `pnpm build`, `pnpm lint`, and `pnpm typecheck` before PRs.
- `cd extension && pnpm dev`: build the unpacked extension into `dist/`; use `pnpm build` for production.
- `cd backend && uv sync && uv run pytest`: install backend dependencies and run tests.
- `cd agent && uv sync && uv run pytest`: install agent dependencies and run tests.

## Coding Style & Naming Conventions

Use TypeScript for frontend and extension code. Follow existing naming: kebab-case files such as `verdict-card.tsx`, PascalCase React exports, and `use-*` hook files. Keep shared helpers in `src/lib` and typed contracts in `src/types` or package contract modules. Python packages use `src/` layout and snake_case modules/functions. Use 2-space indentation for TS/TSX and 4-space indentation for Python.

## Testing Guidelines

Python tests use pytest and are named `test_*.py`. Add or update tests beside the affected package, especially for contract, parsing, storage, auth, and Redis behavior. Frontend has lint/typecheck scripts but no test runner configured; validate UI changes with `pnpm lint` and `pnpm typecheck`.

## Commit & Pull Request Guidelines

Git history uses Conventional Commits, often scoped: `fix(extension): ...`, `feat(extension): ...`, `chore: ...`, `perf(audio): ...`. Keep subjects imperative and concise. PRs should include a short behavior summary, test commands run, linked issues if any, and screenshots or screen recordings for frontend/extension UI changes.

## Security & Configuration Tips

Copy `.env.example` files to local `.env` or `.env.local`; never commit secrets. Backend and agent require service credentials such as Supabase, Redis, Stripe, and `GEMINI_API_KEY`. Prefer local overrides over changing committed defaults.
