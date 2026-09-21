---
kind: domain
domain: complexity-pruning
status: active
goal: Keep the codebase free of over-engineering and dead weight — sweep for it, file it, drive each board to zero without breaking production.
cadence: manual — one wave per run
---

# complexity-pruning — sweep for bloat, file it, cut it

Owns the `ponytail-audit` lifecycle end to end: sweep the repo for over-engineering, file the
findings as a parent issue plus self-contained sub-issues, then work the board wave by wave.
Consumes the `ponytail:ponytail-audit` skill's output; produces merged commits (one per
sub-issue or tight group) plus `docs/` notes wherever a brief turned out to be wrong.

Distinct from [[audit-remediation]] (`status: complete`), which drove #87's **correctness**
audit. This loop's criterion is complexity and dead weight only — correctness, security and
performance are explicitly out of scope for its sweeps.

## Current focus
**Wave 1 (#115) is merged to `dev` and the whole board is closed** — PR #130, merge commit
`29256b3`, CI green 10/10. One thing did **not** close with it: #115's end-to-end acceptance
criterion has still never been run against a live stack, and #117/#118 changed the live request
path. That is the loop's only open item and the next run's job.

The board's own claim that `prd` sets `CHECK_FIRST_ENABLED`/`USER_DB_ENABLED` turned out to be
stale, which makes the deferred flag-collapse decision cheaper than it looked.

## Backlog

**Wave 1 — #115 board, MERGED to `dev` 2026-09-09 (PR #130, `29256b3`), all 15 issues closed**
- [x] #116 agent CLI eval harness · [x] #117 `USE_BACKEND_ORCHESTRATOR` · [x] #118 `/v1/analyze/batch`
- [x] #119 `gcp-measure.sh` · [x] #120 nine unused extension exports · [x] #121 phone-verification gate
- [x] #122 nginx agent-LB rig · [x] #123 Supabase refresh (partial — see below) · [x] #124 `common/gcs_config.py`
- [x] #125 `useInView.ts` · [x] #126 `lenis` · [x] #127 `shared/platform.ts` · [x] #128 `load_dotenv()` · [x] #129 three backend dedups
- [x] Push, open PR #130 → `dev`, merge (merge commit, not the usual squash — 14 independent
      issues whose per-issue commits stay revertable), close all 15 issues **manually**:
      `dev` is not the default branch, so `closes` keywords never fire. Remember this next wave.
- [ ] **Run #115's end-to-end acceptance criterion.** Every sub-issue inherits it and it has
      **not** been run: `doppler run -p odin-deepfake -c dev -- ./scripts/start.sh`, then one
      video through `/v1/check/start` → frames → `/v1/analyze/batch/s3`. Unit suites and a
      synthetic in-process agent check are all that stand behind the wave so far. #117 and #118
      changed the live request path, so this is carried risk, not a formality.

**Deferred from #115 — filed as decisions, not issues**
- [ ] `agent/server.py` hand-rolls HTTP (`ThreadingHTTPServer` + manual pool, ~490 lines of
      tests). Trades ~2 agent deps for ~700 lines. Worth it only if the agent grows more routes.
- [ ] `CHECK_FIRST_ENABLED` + `USER_DB_ENABLED` are two flags for one pool. Collapsing to
      `bool(DATABASE_URL)` would remove the 503-in-tests footgun, but changes deployed behavior.
      **Doppler sweep done 2026-09-09: neither flag is set in any of dev, dev_personal, stg, prd**
      — so #115's "prd sets both" is stale, and the collapse is cheaper than it looked.

**Loop hygiene**
- [x] #123 closed addressed-with-deviation, with the refusal reasoning in the issue. Its three
      behavioral acceptance criteria were reasoned about, not observed — reopen if that matters.

## Baselines
What every wave measures against. Run with **no `.env` present** — `backend/.env` and
`agent/.env` exist locally and must be moved aside first (see [[local-env-breaks-backend-tests]]).

| Suite | Pre-wave-1 | Post-wave-1 |
|---|---|---|
| backend | 188 passed, 16 skipped | 188 passed, 16 skipped |
| agent | 75 passed | 57 passed |
| common | 6 passed | 2 passed |
| extension | 16 tests | 23 tests |
| landing bundle | 194.21 kB (gzip 63.35) | 175.05 kB (gzip 57.95) |

Agent and common drops are deleted tests, not lost coverage — they went with the route, CLI and
module they exclusively covered. `landing`'s `pnpm lint` is broken independent of this work
(`eslint: command not found`), so it is not a usable gate.

## Evidence & analysis
[[local-env-breaks-backend-tests]]

## Timeline
2026-09-09 | wave 1 merged — PR #130 → `dev` as merge commit `29256b3`, CI green 10/10. Closed all 15 issues by hand with per-issue notes: **`dev` is not the default branch, so the PR's `closes` keywords do not fire** — a standing gotcha for every future wave. Deleted the branch. Still owed: #115's end-to-end criterion, never run.
2026-09-09 | wave 1 shipped to review — pushed the branch and opened PR #130 → `dev` (`dev` and `main` had identical trees, so the base choice carries only this wave's changes). First CI run **failed** on `extension`: #117's load-time `VITE_BACKEND_BASE` throw broke `message-logging.test.ts`, which passed locally only because `extension/.env` exists — the same local-env-masks-CI trap as [[local-env-breaks-backend-tests]], in a package that rule had never been applied to. Fixed by pinning the var in `vitest.config.ts`; re-verified with `.env` moved aside. CI green 10/10. **Loop rule learned: move every package's `.env` aside before claiming a suite passes, not just the Python ones.**
2026-09-09 | test run — read the #115 board live via `gh`. Found all 15 issues still OPEN and the branch `chore/ponytail-audit-115` unpushed at 9 commits ahead of `main`, i.e. wave 1 is written but unlanded; confirmed no ponytail-audit board exists beyond #115. Swept Doppler across all four configs and found `CHECK_FIRST_ENABLED`/`USER_DB_ENABLED` set in none, correcting #115's stale claim. Did **not** run #115's end-to-end acceptance criterion against a live stack — that gap is now the second backlog item, not a closed question.
