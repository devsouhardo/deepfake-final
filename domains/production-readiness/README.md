---
kind: domain
domain: production-readiness
status: active
goal: Drive issue #151's 18 tracked production-readiness issues (#132-#150) to zero open without breaking prod.
cadence: manual — one track/wave per run
---

# production-readiness — work the #151 tracks wave by wave

Consumes the sub-issues of [#151](https://github.com/ledgercross-team/deepfake-final/issues/151)
(18 issues split into Track 0 through Track D by real logic overlap, not just file proximity).
Produces merged code on `dev` (one PR per independent issue, or one PR per sequential-chain
track when the issues rewrite the same functions), closed issues, and status comments on #151.
Each run dispatches the next track(s) to codex workers via Orca `/orchestration`, one worktree
per parallel worker so concurrent tracks never collide on files.

## Current focus
Track 0, Track A, and Track B are all shipped and closed (10 of 18 issues). Next up: Track C
(check-first-sync + sidepanel cleanup) or Track D (OAuth/store submission), or circle back to
Track 0's deferred #140/#133 if the owner has supplied the needed secrets/assets by then.

## Backlog
- [x] Track 0 — #149, #139, #136 (merged: #152, #153, #154)
- [ ] Track 0 remainder — #140 (repo settings, needs owner-supplied Doppler/GCP secrets +
      branch-protection change), #133 (store listing docs/assets, needs owner TODOs) — deferred,
      not code fixes a worker can complete unattended.
- [x] Track A — #145, #141, #142, #147, #146 (capture pipeline; merged: #156)
- [x] Track B — #138, #144 (merged: #155)
- [ ] Track C — #137, #148, #143, #132, #135 (check-first-sync + sidepanel cleanup)
- [ ] Track D — #134, #150, #140 (secrets half), #133 (OAuth / store submission)

## Evidence & analysis
Issue #151 itself is the conflict map and execution plan; no separate doc yet.

## Metrics
None yet — track completion is just the #151 sub-issue count going to zero.

## Timeline
2026-09-10 | Track 0 first run — dispatched 3 codex workers (#149, #139, #136) via /orchestration on a stale local `dev` (missed PR #131 merged mid-session); caught it before commit, fast-forwarded, manually reconciled the resulting conflicts (README.md, package.json, wxt.config.ts, release-extension.yml), re-verified all tests green, split into 3 disjoint-file PRs (#152/#153/#154), merged, closed #149/#139/#136. Lesson banked in CLAUDE.md: always fast-forward to origin before dispatching. Did NOT attempt #140/#133 (need owner input).
2026-09-10 | Track A + Track B run — dispatched 2 codex workers in parallel, each in its own Orca `--worktree new-top-level`: Track A (single owner, 5 sequential commits: #145→#141→#142→#147→#146) and Track B (2 sequential commits: #138→#144). Codex CLI itself blocked the first Track B launch attempt on an interactive "update available" TUI prompt (`codex-update-prompt`); fixed once via `codex update` (0.153.4→0.154.0), not a repo issue. Bigger finding: both worktrees were silently created from a stale base commit (`f550af0`, ~100+ commits behind `dev`) — a gap in the orchestration tool's `--worktree new-top-level` default (should have passed `--base-branch dev` explicitly), not something fast-forwarding local `dev` beforehand would catch. Caught it before opening PRs by diffing each worker's branch against `origin/dev`. Rebuilt both branches from the correct base via `git cherry-pick`: Track B's 2 commits applied clean; Track A's 4th commit (#147) conflicted in `frame-capture.ts`/`verification-flow.ts` because an unrelated `USE_BACKEND_ORCHESTRATOR` feature flag had been deleted between the stale base and current `dev` — resolved by reading the isolated single-commit diff and manually re-applying its 5 hunks against the current (flag-removed) code rather than trusting the 3-way merge. Re-verified compile/lint/test on both corrected branches (28 and 33 tests respectively), pushed, opened #155 and #156, merged both once CI was green, closed all 7 issues. Lesson banked in CLAUDE.md: pass `--base-branch dev` explicitly on every `new-top-level` worktree create; diff each worker's branch against `origin/dev` before ever trusting its diff stat. Did NOT do live/manual verification (real youtube.com/tiktok.com pages, a real store-update reload, live Supabase auth-log confirmation) — noted as open follow-ups in the PRs.
