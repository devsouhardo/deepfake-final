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
Waves 1, 2, and 3 are all merged to `dev`, CI is green, and **#97 is closed** — all three now
have real evidence against a running stack, not just unit tests (see Timeline below for the
full trail). Wave 3 (the spend chain, #91 → #89 → #90, strictly serial) finished 2026-09-08
(PR #101, #102, #103) with zero regressions across 18 net new tests. Next up: wave 4
(cleanup — #95 scan-progress, #96 rename sweep, #93 linters), or resolve the three
product-decision items (#80/#84/#95) first. #80/#84/#95 remain blocked on a product decision,
not code.

## Owed verification — tracked in #97
Wave 1 shipped with unit-test proof only; no acceptance criterion was exercised against a
running stack. Those five issues are closed, and the owed proof lives in **#97** so it did
not get lost with them. #92's CI half is already done (Actions run `34141941783` applied 8
migrations); what remains there is pointing the runner at the real database.

The highest-value item is #78: **#81 builds on the same `redis_store.py` surface and wave 3's
spend chain sits on top of #81**, so an unverified #78 is carried risk for everything after
it.

## Wave-2 owed verification — tracked in #97's followup comment
Same pattern as wave 1: #81, #86, #88, #83 (backend half) merged with unit-test proof only.
Dispatched via four parallel Orca/Claude workers 2026-09-08 (run `run_3a3c305bbb4d`).

## Backlog

- [ ] `gemini_call_count` is structurally unobservable via `GET /v1/jobs/{id}` for a
      deadline-expiry (504) outcome — `job_runner.py` only ever writes `agent_response` on a
      200; a failed/redelivered job's real call count only ever surfaces in the agent's own
      Cloud Run logs. Found verifying #82 for #97 ([[97-wave1-verification-82]]); not a bug
      (system still functions correctly), but worth a product decision on whether
      deadline-expiry runs should persist their call count for audit/spend-tracking purposes.

**Wave 1 — gates, parallel-safe — MERGED 2026-09-07**
- [x] #92 migrations: dedupe `006`, add runner + `schema_migrations`, CI applies all
- [x] #78 job status/stream auth + ownership check + per-user stream cap
- [x] #82 agent per-request wall-clock deadline
- [x] #79 extension: stop console-logging Supabase tokens
- [x] #85 thumbnail gate mismatch — ran after #78, as planned

**Wave 2 — MERGED 2026-09-07** (#81, #88, #86, #94 in parallel, then #83)
- [x] #81 stranded `running` jobs · [x] #88 retry classification · [x] #86 base64 422 ·
      [x] #94 landing CI
- [~] #83 `scan_id` — **backend half only**, stays open. The extension generates its scan id
      *after* `check/start` has already created the history row, so no client can send one
      yet and every row is still `NULL`. The reordering is filed as **#98**.

**Wave 3 — spend chain, STRICTLY SERIAL — MERGED 2026-09-08**
- [x] #91 Redis client resilience + quota day-boundary rollover — PR #101
- [x] #89 audio analysis now shares the Gemini daily circuit breaker — PR #102
- [x] #90 shared httpx client + shared ThreadPoolExecutors on four hot paths — PR #103

**Wave 4 — cleanup, last**
- [ ] #95 scan-progress · #96 rename sweep · #93 linters (touches every file)

**Blocked on a product decision — not on code**
- [ ] #80 public check-first API or authenticated? · #84 timestamp guard or re-fetch?
- [ ] #95 wire scan-progress up, or delete it?

## Evidence & analysis
[[local-env-breaks-backend-tests]]
[[97-wave1-verification-78]] — #78's four acceptance criteria checked against a real running
stack (item 4's disconnect sub-case flagged, not independently isolated).
[[97-wave1-verification-79]] — #79's logging fix statically verified against the actual
production build output (not the dev server, which the fix doesn't even apply to); a live
console screenshot is the one still-open sub-case.
[[97-wave1-verification-92]] — real production DB adoption done directly by the coordinator
(not delegated); found the runner itself can't connect to the pooled prod DATABASE_URL,
filed as #100, worked around it to complete the actual adoption.
[[97-wave1-verification-85]] — parallel Orca worker confirmed the startup validator crashes
correctly, then proved item 1's live-200 scenario is structurally unreachable (same import-time
Settings() call that crashes for item 3) rather than forcing an artificial pass.
[[97-wave1-verification-82]] — parallel Orca worker confirmed a genuine cold start stays well
inside the 35s deadline; could not force a live deadline trip (real Gemini calls are too fast
at the product's own limits) and found gemini_call_count is structurally unobservable via the
job API for a deadline-expiry outcome regardless.

## Metrics
`metrics/` — TBD. The number that matters is children closed / 18 and whether Gemini daily
spend stays bounded through wave 3.

## Timeline
2026-09-07 | test run — bootstrapped the knowledge base, scoped wave 1, confirmed a clean test baseline (backend 129 passed / 8 skipped, agent 62 passed) once the local `.env` is ignored, and confirmed via Doppler `prd` that `THUMBNAIL_CDN_BASE` and `GCS_THUMBNAILS_BUCKET` are both non-empty, which unblocks #85's startup validator.
2026-09-07 | wave 1 — all five gates merged to `dev` via Orca run `run_cad73a038ac7`: four Sonnet/high workers in parallel worktrees (#92, #78, #82, #79), then #85 serially once #78 freed `config.py`. Backend 129→146 passed, agent 62→65. Three deviations from the briefs, each deliberate: #92 adopts a hand-applied database by re-executing idempotent SQL rather than skipping (verified file-by-file, now enforced by a test); #79 uses a Vite guard plugin because esbuild `pure` and oxc `dropConsole` both failed in this pipeline; #85's startup validator fires only when the bucket is explicitly configured, so an unconfigured dev env does not crash-loop. #85 asked before editing three test files outside its allowlist; approved, since the other workers had already merged. Nothing verified against a running stack.
2026-09-07 | wave 2 — #81, #88, #86, #94 merged in parallel via Orca run `run_7f1f860b2398`, then #83's backend half. Backend 146→154 passed, agent 65→72. Two things worth remembering. **#94's CI job failed on the first real push** (`No pnpm version is specified`) because `pnpm/action-setup` reads the version from `packageManager` and `landing/package.json` had none — invisible locally, caught only because a CI change can be proven by pushing it; pinned to `pnpm@10.33.0`. **#83 turned out to be half-doable**: the extension generates its scan id *after* `check/start` creates the history row, so no client can send one; the backend half landed and the reordering became #98. #81 also overrode its own brief's TDD text, marking jobs `failed` rather than reverting to `queued` after the agent has responded, since reverting would double-spend on redelivery.
2026-09-08 | #97 verification, #78 only — found `odin-backend`/`odin-agent`/`odin-landing` deployed at an untracked stale build (`3317961`, not in this repo's history at all); redeployed backend+agent to `dev` tip `6fcd0eb`. Verified all four of #78's acceptance criteria against real traffic: local `USER_DB_ENABLED=false` needs no token (404 not 401); a real signed-in scan completed end to end; cross-user job access returns 404 via both a real account and a locally-minted synthetic token (the read path never touches `user_accounts`, so no second real signup was needed); the `/stream` cap rejected exactly 3 of 6 concurrent requests (matches `MAX_JOB_STREAMS_PER_USER=3`) and released after natural completion. Discovered en route: any brand-new account hits a live `card_required` billing gate before its first job — disposable test signups can't get past it, which is why the user's own real token was needed instead. **Not independently isolated**: the disconnect-specific sub-case of item 4 (as opposed to release-on-natural-completion) — the pipeline resolves a 1-frame job too fast to reliably hold a slot open for a forced live disconnect; the code's `finally` release is structurally sound but wasn't watched live. #79, #82, #85, #92 untouched this run. Evidence: [[97-wave1-verification-78]].
2026-09-08 | #97 verification, #79 — realized the extension had only been run under `pnpm dev`, which doesn't exercise this fix at all (`debugLog()` is gated on `import.meta.env.DEV`, true in dev mode). Built production (`pnpm build`) instead: the build-time no-raw-console.log guard passed clean (a whole-codebase assertion, not a one-session sample), and a source+bundle audit confirmed no token or frame-data-URL reaches any `console.*` call — the two remaining `console.log`s in the bundle are the allowlisted `check-first-sync.ts` summaries (sizes/verdicts, no tokens) and vendored `@supabase/realtime-js` internals gated off by default. Sign-in/scan/history all independently confirmed already via #78's session; billing checkout/portal itself wasn't separately exercised. **Not verified**: a live screenshot of the actual console during a real OAuth round trip — the static coverage is broader (whole tree, guard-enforced) but isn't the same as watching it happen. Evidence: [[97-wave1-verification-79]].
2026-09-08 | #97 verification, #92 — dispatched #82 and #85 to two parallel Orca/Claude workers (run `run_c7afe53c1760`) while handling #92 directly, since #97's own text flags production DB adoption as needing to be watched live rather than delegated unsupervised. Found the runner itself (`migrations/run.py`) can't connect to the real pooled `DATABASE_URL` at all — plain `asyncpg.connect()` hits `DuplicatePreparedStatementError` against Supabase's transaction-mode pgbouncer, a gap the app's own `db.py` already handles (`statement_cache_size=0`) but the standalone script never picked up. Filed as **#100** rather than patched inline. Completed the actual adoption with an out-of-band script mirroring the runner's exact logic plus that one connection flag: all 9 non-excluded migrations applied cleanly in one pass against production, `schema_migrations` now reflects the true set, spot-checked against real columns. Evidence: [[97-wave1-verification-92]].
2026-09-08 | #97 verification, #85 (parallel worker) — worker-start dispatched a Claude worker for #85's items 1 and 3 while the coordinator ran #92 and a second worker ran #82. Confirmed item 3 (startup validator refuses to boot) with a real `--no-traffic` deploy attempt and Cloud Run logs showing the actual pydantic `ValidationError`. For item 1, rather than forcing a live 200-with-null-thumbnail, the worker proved it's structurally unreachable: `main.py` builds the app via the same import-time `Settings()` call that crashes for item 3, so no live revision can be both mismatched and serving traffic — confirmed empirically (curl against the mismatched revision's own URL returned 503, never reached the app), then verified the equivalent at the only reachable level (`test_thumbnail_url_gating.py`, 4/4 passing). Live traffic never moved off `odin-backend-00017-wlb` at any point (checked at every gcloud step); one harmless 0%-traffic revision remains, an artifact of Cloud Run's "can't delete the latest revision" rule, config-identical to the live one. Evidence: [[97-wave1-verification-85]].
2026-09-08 | #97 verification, #82 (parallel worker) — confirmed the 35s deadline chain against live code+config (no override anywhere). Item 2 solidly verified with a genuinely observed cold start (Cloud Run "Starting new instance" log, 6.1s total, well under 35s). Item 1 only partially verified: real Gemini calls (gemini-3.5-flash-lite) stay 1–4s even at the product's own 50-frame/batch ceiling, so a live deadline trip couldn't be organically forced without malformed input or a code change (out of scope) — confirmed requests never hang, did not confirm the deadline itself firing live. Item 3 turned into a structural finding rather than a result: a 504 is never persisted to `agent_response` (job_runner.py reverts non-200s to `queued` for redelivery), so `gemini_call_count` is unobservable via the job API for a deadline-expiry outcome regardless of whether one occurs — added to the backlog above rather than filed as a bug, since the system still behaves correctly. Evidence: [[97-wave1-verification-82]].
2026-09-08 | #97 wave-2 verification kicked off — dispatched #81, #88, #86, #83 to four parallel Orca/Claude workers (run `run_3a3c305bbb4d`). #86 (base64 422) done first: both items confirmed clean against live prod — malformed base64 returns 422 before any agent call, a real valid frame still uploads normally. Evidence: [[97-wave2-verification-86]]. #83 (scan_id) also done: migration 012 independently re-confirmed live, `PRODUCTION_READINESS_PLAN.md` updated, and the NULL fallback re-proven with a fresh real scan (traced at the query level — the session's exact-scan_id query misses on purpose, falls through to the `started_at DESC` path). Incidentally confirmed the dead-letter-on-bad-input path works correctly along the way. Item 3 (#98) correctly left deferred, not attempted. Evidence: [[97-wave2-verification-83]]. #88 (retry classification) also done, with an important nuance: the checklist's "invalid model costs one call" only holds when `GEMINI_FALLBACK_MODEL` is *also* broken — with the real production default fallback in place, the same 404 instead takes item 2's recovery path (2+ calls), since 404 is deliberately never classified as permanent regardless of fallback config. Item 2 (404 recovers via fallback) confirmed cleanly live. Evidence: [[97-wave2-verification-88]]. **#81 (stranded jobs, the hardest item) also done, both items fully confirmed live.** Found and worked around a structural fact along the way: Pub/Sub push always targets the traffic-split base URL, never a `--no-traffic` tagged revision directly — solved by giving a broken-config tagged revision its own isolated Pub/Sub topic+subscription pair mirroring `df-jobs-push` exactly (a reusable technique for future Pub/Sub-path verification without production risk). Item 1: a real job hit exactly 5 delivery attempts and dead-lettered to `failed` in 73s, never hanging. Item 2: forced a real post-200 Redis outage via `docker pause` timed off a test-harness-only httpx monkeypatch (no app-code change), confirmed the job ends `failed` and redelivery makes zero additional real Gemini calls — quota counter never double-bills. Independently re-verified all temporary GCP infra (2 revisions, 2 topics, 2 subscriptions) was cleaned up and live traffic never moved. This closes out #97's entire wave-2 followup list (#81, #88, #86, #83). Evidence: [[97-wave2-verification-81]].
2026-09-08 | #97 closed — full closing summary posted with the complete evidence trail (waves 1 and 2, every gap explicitly flagged). Wave 3's precondition (#78/#81 verified) is now met.
2026-09-08 | wave 3 — #91 merged via a single Orca/Claude worker in an isolated worktree (PR #101). Backend 154→161 passed (16 skips, unchanged — pre-existing Postgres-only tests, drift from the README's stale 8-skip baseline already flagged in the #97 wave-2 evidence). TDD confirmed failing-first against unmodified `dev`. Redis client now configures `health_check_interval`/`retry_on_error`/bounded `Retry`/`max_connections`, all settings-driven; quota reservation and reconciliation now share one day key threaded explicitly through `job_runner.process_job` (an optional `day` param, not global state, to stay safe under concurrent job processing) instead of each independently recomputing "today"; `adjust_gemini_quota` switched from bare `INCRBY` to WATCH/MULTI so the counter floors at zero. Verified live: real `docker kill`/`docker start` of the local Redis container showed `/health` go `200→503→200` with the backend process never restarting; the deeper claim — one stale pooled connection transparently recovering *mid-request* (the actual Memorystore failure mode, not reproducible by killing the whole container) — proven instead by a deterministic fakeredis test that forces a `ConnectionError` on the first command attempt. The day-boundary fix itself has no separate live surface (pure Redis-internals correctness); reported honestly as frozen-clock-test-only rather than forcing an artificial repro, matching #82/#85's precedent. Found and worked around a real fakeredis limitation along the way (`FakeAsyncRedis(retry=..., retry_on_error=...)` silently drops both kwargs; `health_check_interval>0` breaks its first command outright) — confined to the test file, documented in its docstrings, no production-code impact. CI green on all five jobs before merge.
2026-09-08 | wave 3 — #89 merged via a single Orca/Claude worker (PR #102), built on #91's PR #101. Backend 161→165 passed (zero regressions). TDD confirmed failing-first, including a pre-fix test that surfaced as an *unhandled* exception rather than a clean assertion failure (`analyze_audio` had no try/except around the agent call at all before this fix). Audio analysis (`routes/videos.py::analyze_audio`) now reserves/reconciles against the same shared `KEY_RPD_DAY` counter as frames — no separate audio budget — capturing the UTC day key once at reservation and threading it through every `adjust_gemini_quota` call, mirroring #91's fix for a second caller instead of reintroducing the midnight race for audio. `_gemini_call_count_from_response_text` relocated from `job_runner.py` to `redis_store.py` so both callers share one parser. Extension surfaces a 429 as a specific non-alarming message instead of a raw status dump. Verified live against a real Redis+agent+backend stack with `GEMINI_RPD_LIMIT=3`: three real backend→agent→Gemini round trips (rejected by a real `400 API_KEY_INVALID` — no valid Gemini credential exists in this environment and production Vertex AI/ADC access was deliberately not used to avoid spending against production billing without sign-off) moved the counter `nil→1→2→3`, a fourth got a real 429 confirmed via the agent's own access log showing zero calls, and killing the real agent process and retrying released the reservation back to 0 rather than inflating it. The one acceptance sub-case not provable live in this environment — a genuinely successful Gemini call still returning a verdict — is proven instead by unit tests exercising the real route with only the final Gemini call substituted, same convention the pre-existing audio tests already used. Deviation: touched two files outside the allowlist (`test_audio_upload.py`, `fakes.py`) because the new `job_store` dependency broke two pre-existing tests that never set it — fixed via the exact existing convention already used elsewhere in the suite, no assertions weakened. CI green on all five jobs before merge.
2026-09-08 | wave 3 closed — #90 merged via a single Orca/Claude worker (PR #103), built on #91/#89's PR #101/#102, the last and highest-blast-radius link in the chain (a shared-client lifecycle bug fails every scan at once, not just one). Backend 165→171 passed, agent 72→75 (zero regressions across both). TDD confirmed failing-first for both new test files (`test_client_reuse.py`, `test_s3_io_pool_reuse.py`). `job_runner.py` gained a module-level, lock-guarded `httpx.AsyncClient` (`get_agent_client`/`close_agent_client`, explicit `httpx.Limits`) created at `main.py` lifespan startup and closed exactly once at teardown; both `process_job` and `analyze_audio` now share it, with per-call `timeout=` kept explicit so a shared client never means a shared timeout. `storage.delete_objects_by_keys` and the agent's `download_frames_parallel` now route through cached `ThreadPoolExecutor`s instead of building fresh ones per call, mirroring the frame-upload path's existing `_get_s3_executor`. Verified live (placeholder Gemini key, real network hop, same standard #89 established): call 1 cost 7-10x more than the pooled-connection plateau on calls 2-5 (23ms → ~2ms), `lsof` confirmed exactly one TCP connection to the agent after 5 real calls, a full lifespan stop/start cycle showed a clean shutdown with flat thread count and a working second scan on the fresh process — the direct proof against the "prematurely closed/leaked shared client" failure mode this issue called out as highest risk. Deviation: touched five test files outside the allowlist, an unavoidable consequence of the swap itself (the old constructor-mock pattern can't survive real client reuse) — discovered along the way that leaving them unfixed would have left the *whole suite* order-dependent (a stale mocked client instance gets permanently cached into the shared global and pollutes later tests), confirmed by deliberately re-ordering the full suite and getting 46/46 green only after the fix. No assertion weakened; one assertion updated to expect the new explicit `timeout=` kwarg the issue itself required. CI green on all five jobs before merge. **This closes wave 3 (#91 → #89 → #90) entirely — 18 net new tests, zero regressions across three PRs.**
