# #80 — check-first read auth: verification evidence

Decision implemented: **stricter than the issue's own branch (b)**. The issue's (b) only asks
for a bearer token; the product owner's call (recorded in the PR body) is that reading the
`check_first` cache must clear the same account gate as spending to produce it — signed in
**and** a payment method on file, not merely "has a token." Implemented by reusing
`assert_account_gates` (`account_gates.py`) behind a gate mirroring `_enforce_account_gates`
in `routes/videos.py`.

## 1. Unit tests (TDD, `backend/tests/test_check_first_read_access.py`)

Confirmed failing against unmodified `dev` first:

```
$ env -u USER_DB_ENABLED uv run pytest -q tests/test_check_first_read_access.py
...
FAILED tests/test_check_first_read_access.py::test_check_first_by_uuid_requires_auth_when_user_db_enabled
FAILED tests/test_check_first_read_access.py::test_check_first_by_url_requires_auth_when_user_db_enabled
FAILED tests/test_check_first_read_access.py::test_check_first_by_uuid_rejects_gated_accounts[overrides0-card_required]
FAILED tests/test_check_first_read_access.py::test_check_first_by_uuid_rejects_gated_accounts[overrides1-account_blocked]
FAILED tests/test_check_first_read_access.py::test_check_first_by_uuid_rejects_gated_accounts[overrides2-payment_required]
FAILED tests/test_check_first_read_access.py::test_check_first_read_still_unauthenticated_when_user_db_disabled
6 failed, 2 passed, 7 warnings in 0.61s
```

(The last failure was a bug in the test's own settings-override helper, fixed before
re-running — not a false pass. After the fix, all 6 still failed against unmodified `check.py`
for the intended reason: unauthenticated/undergated reads returned 200 instead of 401/403.)

After implementing the gate in `check.py`:

```
$ env -u USER_DB_ENABLED uv run pytest -q tests/test_check_first_read_access.py
8 passed, 13 warnings in 0.62s

$ env -u USER_DB_ENABLED uv run pytest -q
179 passed, 16 skipped, 100 warnings in 95.21s   # was 171 passed, 16 skipped before this change
```

`extension`:

```
$ pnpm compile   # tsc --noEmit — clean
$ pnpm test      # vitest run — 3 files, 12 passed
$ pnpm build     # wxt build — clean, .output/chrome-mv3 produced
```

## 2. Live stack — real HTTP server, real Postgres, real curl

Ports `18002`/`18003` were used instead of the repo's documented `8002`/`8003` because another
worktree (`issue-95-scan-progress-removal`) already had a live stack running on the default
ports on this shared machine; reusing them would have killed another in-progress verification.
This is a purely local port choice — the backend behaves identically.

**Database**: a throwaway local `postgres:16-alpine` container (`issue80-postgres`, port
`55432`) — *not* Supabase, *not* production. Seeded with the same minimal `auth.users` stub
CI's own `postgres:16-alpine` service uses (`.github/workflows/ci.yml`: `CREATE SCHEMA IF NOT
EXISTS auth; CREATE TABLE IF NOT EXISTS auth.users (id UUID PRIMARY KEY)`), then
`uv run python migrations/run.py` applied all 9 non-excluded migrations cleanly:

```
Applied 9 migration(s): 001_check_first.sql, 002_user_accounts.sql, 003_user_video_checks.sql,
006_audio_analysis.sql, 007_check_first_thumbnail.sql, 008_performance_indexes.sql,
010_stripe_webhook_events.sql, 011_skip_phone_onboarding.sql, 012_user_video_checks_scan_id.sql
```

**Backend config** (`backend/.env`, gitignored, not committed): `USER_DB_ENABLED=true`,
`CHECK_FIRST_ENABLED=true`, `DATABASE_URL` pointing at the local container,
`SUPABASE_JWT_SECRET` set to a locally-generated secret (HS256 — the same code path
`auth.py._decode_supabase_token` uses for real Supabase legacy HS256 tokens), no Stripe key
configured (billing routes untouched by this change; `StripeService.from_settings` returns
`None`, as it already does in several existing unit tests).

Brought up with `scripts/start.sh` (agent :18002, backend :18003, Redis via the existing
`deepfake-final-redis` docker container):

```
$ curl -sS -i http://127.0.0.1:18003/health
HTTP/1.1 200 OK
{"status":"ok"}
```

A `check_first` row was inserted directly (representing a verdict a real scan would have
produced) for `youtube:issue80demo`.

### State 1 — no token → 401

```
$ curl -sS -i http://127.0.0.1:18003/v1/check-first/youtube:issue80demo
HTTP/1.1 401 Unauthorized
{"detail":"Authorization Bearer token required"}

$ curl -sS -i "http://127.0.0.1:18003/v1/check-first?url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3Dissue80demo"
HTTP/1.1 401 Unauthorized
{"detail":"Authorization Bearer token required"}
```

### State 2 — valid token, brand-new account (no card on file) → 403 `card_required`

A fresh, valid HS256 JWT for a never-before-seen `sub` UUID. The first request against
`/v1/check-first/...` is what *creates* the account row (via `ensure_account` /
`advance_past_phone_if_disabled`, the same real code every other gated endpoint uses) — no
manual database editing was needed to reach this state; it is exactly what a real brand-new
signed-in user gets today on `/v1/videos/{id}/frames`.

```
$ curl -sS -i http://127.0.0.1:18003/v1/check-first/youtube:issue80demo -H "Authorization: Bearer $TOKEN_NOCARD"
HTTP/1.1 403 Forbidden
{"detail":{"code":"card_required","message":"Add a payment method to start your trial."}}
```

### State 3 — signed in + card on file (fully gated) → 200 with the real cached row

Real Stripe test-mode checkout could not be driven from this sandbox: no Stripe test-mode
secret key is available anywhere this environment is authorized to use (Doppler's
`odin-deepfake` project only has a `prd` config with production credentials, which the
environment rules explicitly forbid using for local/test runs — `dev`/`stg`/`dev_personal`
carry only the landing site's public `VITE_*` values, no backend Stripe/Supabase secrets).
Completing a real Checkout session also requires an interactive, browser-driven card-entry
flow that isn't reachable headlessly. This mirrors #89's documented "no real Gemini key
available" limitation — same kind of gap, same handling: get as close to real as possible,
document the substitution honestly.

The substitute: ran the exact SQL a successful Stripe webhook already runs in production code
(`UserAccountsStore`'s card-added transition — `onboarding_status='ready'`,
`access_status='trial'`, `payment_status='trialing'`, `trial_ends_at`, `card_added_at`) against
the same account row created naturally in State 2, for a second fresh user:

```sql
UPDATE public.user_accounts SET
    stripe_customer_id = 'cus_issue80_test_mode', card_added_at = NOW(),
    trial_started_at = NOW(), trial_ends_at = NOW() + INTERVAL '7 days',
    payment_status = 'trialing', access_status = 'trial', onboarding_status = 'ready',
    updated_at = NOW()
WHERE user_id = '0ef8c70b-235d-4af7-904e-617aed82ca80';
```

```
$ curl -sS -i http://127.0.0.1:18003/v1/check-first/youtube:issue80demo -H "Authorization: Bearer $TOKEN_CARDED"
HTTP/1.1 200 OK
{"video_uuid":"youtube:issue80demo","url":"https://www.youtube.com/watch?v=issue80demo",
 "channel_id":null,"platform_name":"YouTube","video_length_seconds":null,
 "final_status":"Real","coverage_status":"full","analysis_status":"completed",
 "checked_ranges":[],"deepfake_found_at_second":null,"deepfake_evidence_range":null,
 "confidence_score":92.5,"search_count":3,
 "first_checked_at":"2026-09-08T04:39:54.964805+00:00",
 "last_checked_at":"2026-09-08T04:39:54.964805+00:00",
 "last_searched_at":"2026-09-08T04:39:54.964805+00:00","error_message":null}

$ curl -sS -i "http://127.0.0.1:18003/v1/check-first?url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3Dissue80demo" -H "Authorization: Bearer $TOKEN_CARDED"
HTTP/1.1 200 OK
(same body — proves the by-url route resolves to the same real row)
```

This is a genuinely running FastAPI process, a genuinely running Postgres, real `asyncpg`
queries and real `assert_account_gates` execution — not `TestClient`/mocked stores. The three
states map exactly onto the three states the account-gates machinery already defines for
every other gated endpoint.

## 3. Extension signed-out path — code-path proof, not a live browser run

**What was not attempted, and why:** driving a real Chrome window through
`chrome://extensions` → load-unpacked → a real youtube.com page was judged too invasive for an
unattended verification pass. The only Chrome instance reachable from this environment is the
operator's own live, in-use desktop browser (open tabs mid-work at the time of this run) — the
`claude-in-chrome` browser-extension tool wasn't connected in this environment, and using
OS-level `computer-use` control to install unpacked developer code into that daily-driver
profile and navigate it away from the user's open tabs is a real, hard-to-cleanly-reverse
change to someone else's live environment that this task didn't get explicit sign-off for. This
is the specific sub-case documented as unreachable, following the same honesty standard #89
used for its "no real Gemini key" gap.

**What was verified instead — full code-path trace, current `dev` behavior, unchanged by this
PR:**

- `prefetchCheckFirst` (`extension/src/content/verification-flow.ts:147`, the page-load path —
  called from `frame-capture.ts` when a video is detected) **already guards on
  `hasSupabaseSession()` before ever calling the backend** (line 155: `if (!(await
  hasSupabaseSession())) { return; }`). A signed-out user's page-load prefetch never reaches
  the network at all — this was true before this PR and is untouched by it. The concern the
  issue raises ("(b) would break the pre-sign-in badge on page load") does not apply to the
  current codebase's prefetch path regardless of which auth policy the read endpoint enforces,
  because that path already never fires while signed out.
- `resolveCheckFirstForClick` (called on click, does *not* gate on session) calls
  `lookupCheckFirstFromBackend` → `fetchCheckFirst`. With this PR's change, a signed-out or
  no-card caller now gets 401/403 from the backend; `fetchCheckFirst` treats both the same as
  404 and returns `null` (`backend-client.ts`, the new `res.status === 404 || 401 || 403` check)
  — no throw, no error surfaced. `message-handlers.ts`'s `CHECK_FIRST_LOOKUP` handler already
  treats a `null` record as `{ ok: true, found: false }` (pre-existing code, unmodified). The
  caller (`verification-flow.ts` / `frame-capture.ts`) only acts when `found && verifyResult`,
  so it falls through to `requestCheckStart`, which already has its own account-gate handling
  (`startOutcome === 'gated'` → "Setup required" badge) — this is the existing, already-shipped
  gate UX for `/v1/check/start`, now reached one call earlier for the same reason. No new crash
  path, no new user-visible error state was introduced; the badge simply doesn't populate from
  the cache for a caller this PR intentionally cuts off, and the pre-existing gated-account UX
  takes over from there.
- Confirmed via `pnpm compile` / `pnpm test` / `pnpm build` (all green, see §1) that this change
  introduces no type errors and breaks no existing extension test, and manually re-read every
  caller of `fetchCheckFirst` (`message-handlers.ts`, `verification-flow.ts`,
  `frame-capture.ts`) to confirm none of them assume a non-null return.

This is a structural proof, not a pixel-level one — recorded honestly as such rather than
claiming a browser run that didn't happen.

## 4. `{video_uuid:path}` converter question (issue's "also confirm")

Confirmed intentional, unchanged: `video_uuid` values are `platform:id` (e.g.
`youtube:VIDEO_ID`, `tiktok:VIDEO_ID`) built by `buildVideoUuid` in the extension. The colon is
not a `/` and needs no special path converter — but some platform ids (e.g. a TikTok share URL)
can themselves contain no slashes either, so `:path`'s slash-swallowing is defensive rather than
load-bearing today. Left as-is; out of this issue's file-touch scope to change route typing.

## Cleanup

After capturing the above, the local verification stack (backend/agent on 18003/18002) and the
throwaway `issue80-postgres` container were stopped/removed. `backend/.env`, `agent/.env`, and
`extension/.env` are all gitignored and were not committed.
