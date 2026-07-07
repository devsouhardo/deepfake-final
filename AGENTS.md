# Repository Guidelines

## Project Structure & Module Organization

This repository is a three-part deepfake detection stack. `extension/` is a Manifest V3 Chrome extension with auth, billing, and scanning UI in the side panel; content scripts in `src/content`; background code in `src/background`. `backend/` is the FastAPI orchestrator under `src/deepfake_backend`, with SQL migrations in `migrations/` and tests in `tests/`. `agent/` is the Python Gemini analysis service under `src/deepfake_grid_analyzer`. Root `scripts/` and `docker-compose.yml` coordinate Redis, backend, and agent.

## Build, Test, and Development Commands

- `scripts/start.sh`: start local Redis if needed, then agent on `:8002` and backend on `:8003`.
- `scripts/stop.sh`: stop local agent/backend listeners and the helper Redis container.
- `scripts/docker-up.sh`: start the Redis, agent, and backend compose stack.
- `cd extension && pnpm dev`: WXT dev mode — builds the unpacked extension into `.output/chrome-mv3/`; use `pnpm build` for production (includes type-check).
- `cd extension && pnpm exec tsc --noEmit`: type-check extension TypeScript on its own (requires `pnpm install`, which runs `wxt prepare`).
- `cd backend && uv sync && uv run pytest`: install backend dependencies and run tests.
- `cd agent && uv sync && uv run pytest`: install agent dependencies and run tests.

## Coding Style & Naming Conventions

Use TypeScript for extension code. Follow existing naming: kebab-case files, PascalCase React exports, and `use-*` hook files. Keep shared helpers in `src/lib` and typed contracts in `shared/types.ts`. Python packages use `src/` layout and snake_case modules/functions. Use 2-space indentation for TS/TSX and 4-space indentation for Python.

## Testing Guidelines

Python tests use pytest and are named `test_*.py`. Add or update tests beside the affected package, especially for contract, parsing, storage, auth, and Redis behavior. Validate extension changes with `pnpm exec tsc --noEmit` and `pnpm build`.

## Commit & Pull Request Guidelines

Git history uses Conventional Commits, often scoped: `fix(extension): ...`, `feat(extension): ...`, `chore: ...`. Keep subjects imperative and concise. PRs should include a short behavior summary, test commands run, linked issues if any, and screenshots or screen recordings for extension UI changes.

## Security & Configuration Tips

Copy `.env.example` files to local `.env`; never commit secrets. Backend, agent, and extension require service credentials such as Supabase, Redis, Stripe, and `GEMINI_API_KEY`. Prefer local overrides over changing committed defaults.
