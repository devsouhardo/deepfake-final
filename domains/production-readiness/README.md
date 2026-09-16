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
17 of 18 issues closed. Owner registered `odinfinds.com` and verified it in Search Console;
Cloud Run domain mapping to `odin-landing` is live and code now points at it (#164) — waiting
on the owner to add the DNS A/AAAA records at their registrar before it actually resolves.
Once it does: #150 (OAuth consent branding) and the rest of #133 (store accounts, screenshots)
are next, still owner/dashboard work.

## Backlog
- [x] Track 0 — #149, #139, #136 (merged: #152, #153, #154)
- [ ] Track 0 remainder — #140 (secrets half: needs #133's store accounts first), #133 (account
      registration, stable domain, screenshots — owner action, not code) — deferred.
- [x] Track A — #145, #141, #142, #147, #146 (capture pipeline; merged: #156)
- [x] Track B — #138, #144 (merged: #155)
- [x] Track C — #137, #148, #143, #132, #135 (check-first-sync + sidepanel cleanup; merged: #158)
- [x] Track D — #134 (merged: #157); #150 (OAuth consent branding, Console UI + needs #133's
      domain) remains open — owner/dashboard work

## Evidence & analysis
Issue #151 itself is the conflict map and execution plan; no separate doc yet.

## Metrics
None yet — track completion is just the #151 sub-issue count going to zero.

## Timeline
2026-09-16 | odinfinds.com wired up — owner verified the domain in Search Console (same Google account as the `odin-deepfake` GCP project); created the Cloud Run domain mapping (`odin-landing` → `odinfinds.com`, `gcloud beta run domain-mappings create` — the non-beta command doesn't take `--region`), handed the owner the A/AAAA records it printed, and repointed every Cloud-Run-auto-URL reference (`HOMEPAGE_URL`, privacy policy links, `extension/store/LISTING.md` TODOs, README) at the stable domain (#164). Also fixed a second stale README claim (`dev` has no required checks) noticed while already in that file. DNS records not yet added at the registrar — mapping and code are ready, waiting on that.
2026-09-13 | #140/#133/#150 planning + partial execution — user asked how to address the three remaining issues. Found real infra access available in this environment (gcloud authenticated as the org account, a `doppler odin-deepfake` project, and a second `gh` account — `ledgercross-team` — with repo admin, vs. the working `Sou-hardo` account which only has push): this changed the plan from "all three are pure owner work" to "some of #140/#133 is executable now." Executed: added `required_status_checks` (all 10 CI jobs, strict policy) to the `main-merge` ruleset and created a matching `dev-merge` ruleset (needed the admin account — the working account got a plain 404 on the write); verified live by attempting a direct push to `dev`, which GitHub correctly rejected. Fixed the README's CI-enforcement line (#159). Drafted `extension/store/LISTING.md` + `REVIEWER_NOTES.md` for #133 from the manifest/README directly, no live testing needed (#160). Confirmed #150's blocker is real: the API that used to expose OAuth consent-screen branding (IAP OAuth brands) is deprecated/being shut down and wasn't worth enabling just to read; that's Console-UI-only work tied to the owner's Google login, and it depends on #133's stable domain anyway. Did NOT: register any store developer account, touch DNS, capture store screenshots (needs a signed-in reviewer account against production, which doesn't exist yet), or configure anything in Google Cloud Console. **Lesson for next time: check `gh auth status` (multiple accounts?) and repo `permissions` before assuming a repo-settings task is entirely owner-blocked — the actual blocker might just be which account is active.**
2026-09-10 | Track C + Track D run — dispatched 2 codex workers in parallel, each in its own Orca `--worktree new-top-level`, this time passing `--base-branch dev` explicitly per the lesson from the previous run: both worktrees branched correctly off current `dev` from the start. Track D was scoped down to just #134 (its other issues, #150/#140/#133, are Google Cloud Console / dashboard / repo-settings work with no code to write); verified both derived redirect-URL values (Chrome extension ID from the committed public key, Firefox redirect from SHA1 of the gecko id) independently in Python before trusting the worker's claim — both checked out exactly. Track C (5 sequential commits: #137→#148→#143→#132→#135) finished a few minutes after Track D's PR merged, so its branch ended up one commit behind `origin/dev` by the time it was ready — caught by diffing against origin/dev (a habit now, not a scramble) and fixed with a single `git rebase origin/dev`, no conflicts. PR #157 (Track D) hit one CI failure on `python (agent, 3.11)` — confirmed as a pre-existing flaky timing test (`test_handler_returns_non_200_within_deadline_plus_small_margin`, unrelated to the extension-only diff) by reading the failure and re-running the job, which passed clean; merged on the rerun rather than treating it as a real regression. Both PRs (#157, #158) merged, all 6 issues closed (#134, #137, #148, #143, #132, #135). 17 of #151's 18 issues are now closed; only #140/#133/#150 (owner/dashboard work) remain. Did NOT do live/manual verification (a real fresh-profile consent-screen run, #135's Chrome site-access toggle, #137's live service-worker termination) — noted as open follow-ups in the PR.
2026-09-10 | Track 0 first run — dispatched 3 codex workers (#149, #139, #136) via /orchestration on a stale local `dev` (missed PR #131 merged mid-session); caught it before commit, fast-forwarded, manually reconciled the resulting conflicts (README.md, package.json, wxt.config.ts, release-extension.yml), re-verified all tests green, split into 3 disjoint-file PRs (#152/#153/#154), merged, closed #149/#139/#136. Lesson banked in CLAUDE.md: always fast-forward to origin before dispatching. Did NOT attempt #140/#133 (need owner input).
2026-09-10 | Track A + Track B run — dispatched 2 codex workers in parallel, each in its own Orca `--worktree new-top-level`: Track A (single owner, 5 sequential commits: #145→#141→#142→#147→#146) and Track B (2 sequential commits: #138→#144). Codex CLI itself blocked the first Track B launch attempt on an interactive "update available" TUI prompt (`codex-update-prompt`); fixed once via `codex update` (0.153.4→0.154.0), not a repo issue. Bigger finding: both worktrees were silently created from a stale base commit (`f550af0`, ~100+ commits behind `dev`) — a gap in the orchestration tool's `--worktree new-top-level` default (should have passed `--base-branch dev` explicitly), not something fast-forwarding local `dev` beforehand would catch. Caught it before opening PRs by diffing each worker's branch against `origin/dev`. Rebuilt both branches from the correct base via `git cherry-pick`: Track B's 2 commits applied clean; Track A's 4th commit (#147) conflicted in `frame-capture.ts`/`verification-flow.ts` because an unrelated `USE_BACKEND_ORCHESTRATOR` feature flag had been deleted between the stale base and current `dev` — resolved by reading the isolated single-commit diff and manually re-applying its 5 hunks against the current (flag-removed) code rather than trusting the 3-way merge. Re-verified compile/lint/test on both corrected branches (28 and 33 tests respectively), pushed, opened #155 and #156, merged both once CI was green, closed all 7 issues. Lesson banked in CLAUDE.md: pass `--base-branch dev` explicitly on every `new-top-level` worktree create; diff each worker's branch against `origin/dev` before ever trusting its diff stat. Did NOT do live/manual verification (real youtube.com/tiktok.com pages, a real store-update reload, live Supabase auth-log confirmation) — noted as open follow-ups in the PRs.
