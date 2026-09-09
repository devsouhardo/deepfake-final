---
kind: doc
type: learning
domain: [audit-remediation]
status: adopted
links: [domains/audit-remediation/README.md]
---

# A local `.env` silently breaks 7 backend tests

Running `cd backend && uv run pytest` on a developer machine reports **7 failed, 122 passed**.
Moving `backend/.env` aside and re-running reports **129 passed, 8 skipped**. CI has never seen
these failures because CI has no `.env`.

## Mechanism

`Settings` is a pydantic-settings model declared with `env_file=".env"`
(`backend/src/deepfake_backend/config.py:13`). Tests construct it directly —
`Settings(supabase_jwt_secret="test-secret")` — expecting a default-valued object, but
pydantic-settings still loads `.env` underneath the explicit kwargs.

`backend/.env` sets database configuration that flips `user_db_enabled` true. In
`_enforce_account_gates` (`routes/videos.py:37-50`), `user_db_enabled` true with an `accounts`
dependency of `None` raises **503 Service Unavailable**, so every frames/audio upload test
asserting 200 fails on a status code, not on the behavior under test.

Affected: `test_app.py` (3), `test_audio_upload.py` (2), `test_frames_upload_cap.py` (1),
`test_pipeline_integration.py` (1).

## Why it matters beyond the noise

The failures are not the interesting part — the coupling is. Any test that constructs `Settings`
is reading whatever the developer happens to have in `.env`, so test outcomes are
machine-dependent and a real regression can be masked by a local value just as easily as a
false failure is created by one. The suite is only trustworthy in a clean environment.

## Standing rule

Doppler (project `odin-deepfake`) is the source of truth for configuration; local `.env` files
are ignored and are not authoritative. Run the suite with no `.env` present. If a local env file
is genuinely needed to run the real stack, generate it from Doppler rather than hand-maintaining
it, and treat it as disposable. Recorded in `CLAUDE.md`.

## Resolved (2026-09-09, #128)

`Settings` no longer reads `.env` at all: both the redundant `load_dotenv()` call and
`SettingsConfigDict(env_file=".env", ...)` are gone, and `python-dotenv` is off the backend's
dependency list. Configuration now reaches the process only through injected env —
`doppler run` in CI and deploys, and `scripts/start.sh`, which already `set -a`-sources
`backend/.env` into the environment before launching, so the local flow is unchanged. A stray
local `.env` can no longer alter a test run.

## Timeline
2026-09-09 | closed by #128 — `env_file` dropped alongside `load_dotenv()`; a local `.env` is now inert for `Settings`, reachable only via a shell that exports it.
2026-09-07 | audit-remediation wave 1 setup — found while establishing a baseline before fanning out subagents; confirmed by moving `.env` aside and re-running.
