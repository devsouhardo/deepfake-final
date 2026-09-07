---
kind: domain
domain: audit-remediation
status: active
goal: Drive the #87 full-codebase audit to zero open children without breaking production.
cadence: manual — one wave per run, waves are dependency-ordered
---

# audit-remediation — work the audit board wave by wave

Consumes the sub-issues of [#87](https://github.com/ledgercross-team/deepfake-final/issues/87)
(18 self-contained coding-agent briefs with file allowlists, TDD order and acceptance criteria).
Produces merged code on `dev`, one commit per child issue, plus `docs/` notes for anything the
briefs got wrong or that needs a product decision. Each run takes the next wave, fans it out to
subagents in isolated worktrees, and merges back serially.

## Current focus
Wave 1 is merged to `dev` but **not yet proven against a running stack** — see "Owed
verification" below. Wave 2 (#81, #83, #86, #88, #94) is unblocked whenever that is settled.

## Owed verification — tracked in #97
Wave 1 shipped with unit-test proof only; no acceptance criterion was exercised against a
running stack. Those five issues are closed, and the owed proof lives in **#97** so it did
not get lost with them. #92's CI half is already done (Actions run `34141941783` applied 8
migrations); what remains there is pointing the runner at the real database.

The highest-value item is #78: **#81 builds on the same `redis_store.py` surface and wave 3's
spend chain sits on top of #81**, so an unverified #78 is carried risk for everything after
it.

## Backlog

**Wave 1 — gates, parallel-safe — MERGED 2026-09-07**
- [x] #92 migrations: dedupe `006`, add runner + `schema_migrations`, CI applies all
- [x] #78 job status/stream auth + ownership check + per-user stream cap
- [x] #82 agent per-request wall-clock deadline
- [x] #79 extension: stop console-logging Supabase tokens
- [x] #85 thumbnail gate mismatch — ran after #78, as planned

**Wave 2 — every dependency now satisfied**
Run **#81, #88, #86, #94 in parallel, then #83**. The only real conflicts inside wave 2 are
#83↔#86 on `contracts.py` and #83↔#94 on `ci.yml` — and the latter disappeared once #83 was
corrected, since #92's runner discovers migrations without a workflow edit.
- [ ] #81 stranded `running` jobs · #88 retry classification · #86 base64 422 · #94 landing CI
- [ ] #83 `scan_id` — runs last; brief corrected on 2026-09-07 (migration is `012_`, not
      `011_`, which #92's renumbering already took)

**Wave 3 — spend chain, STRICTLY SERIAL**
- [ ] #91 → #89 → #90. Do not parallelize; all touch `job_runner.py` and the Gemini counter.

**Wave 4 — cleanup, last**
- [ ] #95 scan-progress · #96 rename sweep · #93 linters (touches every file)

**Blocked on a product decision — not on code**
- [ ] #80 public check-first API or authenticated? · #84 timestamp guard or re-fetch?
- [ ] #95 wire scan-progress up, or delete it?

## Evidence & analysis
[[local-env-breaks-backend-tests]]

## Metrics
`metrics/` — TBD. The number that matters is children closed / 18 and whether Gemini daily
spend stays bounded through wave 3.

## Timeline
2026-09-07 | test run — bootstrapped the knowledge base, scoped wave 1, confirmed a clean test baseline (backend 129 passed / 8 skipped, agent 62 passed) once the local `.env` is ignored, and confirmed via Doppler `prd` that `THUMBNAIL_CDN_BASE` and `GCS_THUMBNAILS_BUCKET` are both non-empty, which unblocks #85's startup validator.
2026-09-07 | wave 1 — all five gates merged to `dev` via Orca run `run_cad73a038ac7`: four Sonnet/high workers in parallel worktrees (#92, #78, #82, #79), then #85 serially once #78 freed `config.py`. Backend 129→146 passed, agent 62→65. Three deviations from the briefs, each deliberate: #92 adopts a hand-applied database by re-executing idempotent SQL rather than skipping (verified file-by-file, now enforced by a test); #79 uses a Vite guard plugin because esbuild `pure` and oxc `dropConsole` both failed in this pipeline; #85's startup validator fires only when the bucket is explicitly configured, so an unconfigured dev env does not crash-loop. #85 asked before editing three test files outside its allowlist; approved, since the other workers had already merged. Nothing verified against a running stack.
