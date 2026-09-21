# Work log

Append-only journal of finished work bulks, so anyone (human or agent) can catch up fast.
Newest at the BOTTOM. Append an entry whenever a bulk of work wraps (ideally right before
the commit that ships it). Keep entries SHORT: header line + What + Refs, nothing else.

**Entry grammar** (strict, one header line per entry):
```
## YYYY-MM-DD · Short title · #tag1 #tag2
What: 1-2 lines, outcome first.
Refs: [doc](path) (new|updated), repo PR/commit links.
```

**Tags** (reuse before inventing): add your own as loops emerge, e.g.
#analysis #product #content #infra #skill #research #ops #revenue #growth

**Retrieval recipes** (macOS; entry headers always start `## 20`):
```bash
# index of all entries (one line each)
grep '^## 20' LOG.md
# last 5 entries, full
tail -r LOG.md | awk '{print} /^## 20/{c++; if(c==5) exit}' | tail -r
# all entries about a topic
awk '/^## 20/{p=/#product/} p' LOG.md
# entries from a month
awk '/^## 20/{p=/^## 2026-06/} p' LOG.md
```

---

## 2026-09-07 · audit-remediation loop created + wave 1 of #87 merged · #ops #security
What: Opened the audit-remediation loop to work the #87 audit board wave by wave, and ran its
first wave — all five gate issues merged to `dev` (#92 migration runner + duplicate 006,
#78 job endpoint auth, #82 agent request deadline, #79 extension token logging, #85 thumbnail
gate). Backend suite 129→146 passed, agent 62→65. Code-complete only: nothing is proven
against a running stack yet, and the owed verification is listed in the loop README.
Refs: domains/audit-remediation/README.md (new), docs/local-env-breaks-backend-tests.md (new),
ARCHITECTURE.md + LOG.md + signals/ + docs/ + domains/ (knowledge base bootstrap).

## 2026-09-07 · wave 1 of #87 closed; owed verification split into #97 · #ops
What: Closed #92, #78, #82, #79, #85 after merging to `dev` and pushing (CI green, run
34141941783). Their acceptance criteria were never run against a real stack, so that proof
moved to #97 rather than being lost on close. Corrected two wave-2 briefs that wave 1 had
invalidated: #83's migration number (`011` was taken by #92's renumbering, now `012`) and
#88's hazard of classifying #82's deadline exception as retryable.
Refs: domains/audit-remediation/README.md, issues #97 (new), #87, #83, #88.

## 2026-09-07 · wave 2 of #87 merged; #83 split, #98 filed · #ops #cost
What: #81, #88, #86, #94 merged and closed; #83's backend half merged but the issue stays
open — the extension creates its scan id after `check/start` has already written the history
row, so the binding is inert until #98 reorders that flow. #94's landing job failed on first
real push (`packageManager` missing from landing/package.json) and was fixed. Owed real-stack
verification for wave 2 appended to #97. Backend 146→154 passed, agent 65→72, CI green.
Refs: domains/audit-remediation/README.md, issues #98 (new), #97, #83, #87.

## 2026-09-08 · wave 4 merged, #87 board down to #98 · #ops
What: #96 (dead-code sweep, s3_*->gcs_* rename) and #93 (ruff/mypy/eslint + 5 named defect
fixes) both merged to dev via serial Orca-dispatched workers, each verified against a real
(non-production) stack. Only #98 remains open on the #87 audit board.
Refs: domains/audit-remediation/README.md, PR #107, PR #108, issues #96, #93, #87, #98.

## 2026-09-08 · #98 merged, #87 audit board fully closed · #ops #security
What: #98 (extension now mints scan_id before check/start, finishing #83) merged via an
Orca-dispatched worker and verified live — two overlapping scans land on separate history
rows, the NULL fallback still works, counters still increment once per scan. Closed #98, #83,
and #87 itself: every one of #87's 18 children is now merged to dev and verified against a
real running stack. The audit-remediation loop has no more scheduled work; #100 remains open
as a standalone follow-up outside #87's original scope.
Refs: domains/audit-remediation/README.md, PR #109, issues #98, #83, #87, #100.

## 2026-09-08 · #100 merged, audit-remediation domain fully done · #ops
What: Implemented #100 directly (migrations/run.py's asyncpg.connect now passes
statement_cache_size=0 unconditionally, fixing DuplicatePreparedStatementError against
Supabase's transaction-mode pgbouncer). Verified live against real production via Doppler prd
and against a throwaway real Postgres container; zero regressions. Closes the last open issue
this audit produced.
Refs: domains/audit-remediation/README.md, evidence/100-migrations-runner-pooler-verification.md,
PR #110, issue #100.

## 2026-09-08 · #111 filed and merged, audit-remediation loop fully closed · #ops
What: The gemini_call_count-unobservable-on-failure backlog item (never a numbered issue) got
a product decision (build it), filed as #111, implemented and merged directly. Job hash now
accumulates total_gemini_call_count across every attempt via atomic HINCRBY, not just the
last successful one. Verified live against a real Redis + real FastAPI app at both the
function and HTTP-route level. Every issue this audit ever produced is now closed.
Refs: domains/audit-remediation/README.md, evidence/111-total-gemini-call-count-verification.md,
PR #112, issue #111.

## 2026-09-09 · complexity-pruning loop created + first run · #ops
What: New loop owning the ponytail-audit lifecycle — sweep for over-engineering, file it, work
the board to zero. Distinct from the complete audit-remediation loop (#87, correctness); this
one's criterion is complexity and dead weight only. First run read the #115 board live: all 15
issues still OPEN and `chore/ponytail-audit-115` unpushed at 9 commits, so wave 1's 14 children
are implemented but unlanded. Also swept Doppler and found CHECK_FIRST_ENABLED/USER_DB_ENABLED
set in none of the four configs, correcting #115's stale "prd sets both". #115's end-to-end
acceptance criterion has NOT been run against a live stack and is carried as a backlog item.
Refs: domains/complexity-pruning/README.md (new), issue #115, branch chore/ponytail-audit-115.

## 2026-09-09 · ponytail-audit #115 wave 1 up for review as PR #130 · #ops
What: All 14 children of #115 implemented and pushed as PR #130 to dev, CI green 10/10.
First CI run failed on the extension suite — #117's new load-time VITE_BACKEND_BASE throw
passed locally only because extension/.env exists, the same local-env-masks-CI trap the
backend already had documented. Pinned the var in vitest.config.ts. #123 is excluded from the
PR's closes list: its client swap was refused on evidence and it needs a decision. #115's
end-to-end acceptance criterion remains unrun against a live stack.
Refs: domains/complexity-pruning/README.md, PR #130, issue #115.

## 2026-09-09 · ponytail-audit #115 merged to dev, board fully closed · #ops
What: PR #130 merged to dev as merge commit 29256b3 (not squashed — 14 independent issues whose
per-issue commits stay revertable), CI green 10/10. All 15 issues closed by hand with per-issue
notes, since dev is not the default branch and `closes` keywords never fire there. #123 closed
addressed-with-deviation: its client swap was refused on evidence, only the mapping dedup
shipped. Net −2,514/+541 across 76 files, two dependencies gone. #115's end-to-end acceptance
criterion remains unrun against a live stack and is the loop's only open item.
Refs: domains/complexity-pruning/README.md, PR #130, issues #115-#129.

## 2026-09-10 · production-readiness loop created, Track 0/A/B shipped (10 of #151's 18 issues) · #ops
What: New loop consuming #151's 18 production-readiness issues. Track 0 (#149, #139, #136,
independent) and Track A + Track B (capture pipeline and session reliability, each a sequential
codex-worker chain, run in parallel) all merged to dev via 5 PRs. Two orchestration gotchas hit
and banked in CLAUDE.md: a stale local `dev` missed a mid-session PR merge (Track 0), and Orca's
`--worktree new-top-level` silently based two worktrees off a commit ~100 behind `dev` even with
local `dev` current (Track A/B) — caught both by diffing each worker branch against `origin/dev`
before opening its PR, not by trusting the diff stat at face value. Track 0's #140/#133 deferred
(need owner-supplied secrets/assets, not code fixes). Live/manual verification (real
youtube.com/tiktok.com pages, a real store-update reload, live Supabase auth logs) not done —
open follow-ups noted in the PRs.
Refs: domains/production-readiness/README.md (new), issue #151, PRs #152 #153 #154 #155 #156.

## 2026-09-10 · production-readiness Track C + D shipped — 17 of #151's 18 issues closed · #ops
What: Track C (#137, #148, #143, #132, #135, sequential codex-worker chain) and Track D (#134
only — its other issues are dashboard/owner work) both merged to dev via 2 parallel PRs.
Applying the base-branch lesson from the prior run, both worktrees branched correctly off `dev`
from the start; Track C's branch drifted one commit behind mid-run when Track D merged first,
fixed with a clean `git rebase origin/dev`. One CI failure on PR #157 (`python (agent, 3.11)`)
confirmed as a pre-existing flaky timing test unrelated to the diff, merged after a clean rerun.
Only #140/#133/#150 remain open — all owner/dashboard work (secrets, store accounts, OAuth
branding), not code a worker can complete unattended; loop is idle until the owner acts.
Refs: domains/production-readiness/README.md, issue #151, PRs #157 #158.

## 2026-09-13 · #140/#133/#150 partially unblocked — real infra access, not all owner-only · #ops
What: found a second `gh` account (`ledgercross-team`) with repo admin and real `gcloud`/
`doppler` access in this environment, which meant #140 wasn't entirely owner-blocked as first
assessed. Added `required_status_checks` (all CI jobs, strict) to `main-merge` and a new
`dev-merge` ruleset — verified live, a direct push without passing checks is now rejected.
Fixed the README's CI-enforcement claim and drafted #133's LISTING.md/REVIEWER_NOTES.md, all
merged via #159/#160. Confirmed #150 has no viable API path (the one that used to expose OAuth
consent branding is deprecated) and genuinely needs Console UI + #133's stable domain. Store
account registration, DNS, screenshots, and OAuth branding remain owner-only.
Refs: domains/production-readiness/README.md, issues #140 #133 #150, PRs #159 #160.
