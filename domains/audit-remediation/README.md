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
Wave 1 — the gates: #92, #78, #85, #82, #79.

## Backlog

**Wave 1 — gates, parallel-safe**
- [ ] #92 migrations: dedupe `006`, add runner + `schema_migrations`, CI applies all
- [ ] #78 job status/stream auth + ownership check + per-user stream cap
- [ ] #82 agent per-request wall-clock deadline
- [ ] #79 extension: stop console-logging Supabase tokens
- [ ] #85 thumbnail gate mismatch — **runs after #78**, both claim `config.py`

**Wave 2 — unblocked by wave 1**
- [ ] #81 stranded `running` jobs (needs #78) · #83 `scan_id` (needs #92) · #86 base64 422
      (needs #85) · #88 retry class (needs #82) · #94 landing CI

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
