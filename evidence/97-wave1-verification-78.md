# #97 verification — #78 (job status/stream auth)

Run 2026-09-07/08 against the live stack after redeploying `odin-backend` and `odin-agent`
to `dev` tip `6fcd0eb` (both were stuck on an untracked stale build — see below).

## Pre-check: deploy drift

`scripts/gcp-verify.sh` found `odin-agent`/`odin-backend`/`odin-landing` all tagged `3317961`,
a commit not present anywhere in this repo's history (not even reflog) — i.e. not derivable
from `dev`. Redeployed backend and agent to `6fcd0eb` (`doppler run -c prd -- scripts/gcp-deploy.sh
{backend,agent} all`); `gcp-verify.sh` now shows both matching repo tip. `odin-landing` is still
on the stale tag — out of scope for #78/#97 (marketing site, not part of wave 1), left as-is.

## Item 3 — local dev, `USER_DB_ENABLED=false`, no token

Ran `backend/.env` moved aside (so pydantic-settings defaults apply — `user_db_enabled` defaults
`false`) and the local stack up via `doppler run -c dev -- scripts/start.sh`.

```
$ curl -i http://127.0.0.1:8003/v1/jobs/nonexistent-job-id-xyz
HTTP/1.1 404 Not Found
{"detail":"job not found"}
```

404, not 401 — confirms no Authorization header is demanded when `USER_DB_ENABLED=false`.
`.env` restored afterward; local backend/agent/redis stopped.

## Items 1, 2, 4 — real account, real job, live `odin-backend`

The user signed into the extension with their real account and ran one real scan
(`youtube:E0h2rNt9tUA`) — confirmed via `GET /v1/me/checks`: `analysis_status: "completed"`,
`confidence_score: 95.0`. **This is item 2** (extension scan flow completes end-to-end) —
directly observed, not simulated.

Used the user's real session token (short-lived; not stored anywhere beyond this run) plus a
synthetic HS256 token (minted locally with `SUPABASE_JWT_SECRET`, arbitrary `sub`, never
signed up as a real Supabase user — the read path in `_get_authorized_job` doesn't touch the
`user_accounts` table, only the write path does) to test item 1:

```
GET /v1/jobs/{job_id}         Authorization: <real token, owner>       -> 200, full job status
GET /v1/jobs/{job_id}         Authorization: <synthetic token, other>  -> 404 {"detail":"job not found"}
GET /v1/jobs/{job_id}/stream  Authorization: <synthetic token, other>  -> 404 {"detail":"job not found"}
```

**Item 1 confirmed**: cross-user access returns 404, never 403 — matches the brief's intent
(don't confirm existence to a non-owner).

**Item 4** (stream cap + release): created one real job with the user's token, immediately
fired 6 concurrent `GET /v1/jobs/{id}/stream` requests (single asyncio client, no per-process
fork skew). Result: exactly 3 succeeded (200), exactly 3 rejected —

```
stream 1: HTTP 429 {"detail":"too many concurrent job streams"}
stream 2: HTTP 429 {"detail":"too many concurrent job streams"}
stream 3: HTTP 429 {"detail":"too many concurrent job streams"}
```

— matching `MAX_JOB_STREAMS_PER_USER=3` exactly. A follow-up request after all 6 settled
succeeded (200), proving slots release. **Caveat**: the pipeline resolves a trivial 1-frame job
in well under a second even under concurrent load, which made it hard to hold a slot open long
enough to force a genuine *mid-stream client disconnect* (as opposed to natural completion) in a
live test — two separate attempts at isolating that specific sub-case had jobs self-complete
before the disconnect could happen. The release-on-disconnect guarantee rests on the `finally:
await job_store.release_job_stream_slot(...)` in `stream_job` (`jobs.py:155-157`), which is
structurally reached on cancellation the same as on normal return — not independently observed
live. Flagging rather than claiming it as directly verified.

## Not verified this run

- **#79** (no token/frame material in service-worker console): the user did sign in and scan
  through the real extension, but nobody checked the console output during that session — still
  open.
- **#82, #85, #92**: not attempted this run — #97's other three items are untouched.
- One disposable Supabase test user (`odin-verify-a-...@mailinator.com`, unconfirmed) exists in
  the real `auth.users` table from an earlier abandoned approach (self-serve signup hit the
  card-required billing gate before it could create a job) — harmless but not cleaned up (no
  admin key available to delete it).

## Cost note

Six small real Gemini calls were made against `odin-agent` (tiny 1x1 PNG frames) while
constructing jobs for the auth/cap tests, plus the user's own one real scan. All cheap; noting
per this domain's standing concern about Gemini spend.
