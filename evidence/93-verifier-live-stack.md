# #93 — Verifier: real stack, live proof of the 5 named defect fixes + no regression

Real Redis (Docker, `deepfake-final-redis`), real agent process (:8002), real backend
process (:8003) via `scripts/start.sh`. A local, throwaway Postgres 16 container
(`deepfake-93-verify-postgres`, port 5433, **not** Supabase, **not** production) with
migrations 002-012 applied via `python -m migrations.run`, so `USER_DB_ENABLED=true`
routes can be exercised for real without touching the production Supabase database
(forbidden by the ground rules). `SUPABASE_JWT_SECRET` is set to a local-only test value;
the backend verifies session JWTs by HMAC signature against this secret regardless of
whether they were minted by real Supabase or, as here, by a local script with the same
shared secret -- this is exactly how `backend/tests/`'s own fixtures mint test tokens, not
a new technique introduced for this verification.

```
$ date -u +%Y-%m-%dT%H:%M:%SZ
2026-09-08T09:00:05Z
```

## Defect fix 1 — `routes/health.py`: `job_store.ping()` instead of reaching into `job_store_._r`

```
$ curl -sS -i http://127.0.0.1:8003/health
HTTP/1.1 200 OK
date: Tue, 08 Sep 2026 09:00:10 GMT
server: uvicorn
content-length: 15
content-type: application/json

{"status":"ok"}
```

## Defect fixes 2 & 4 — `routes/account.py` (`get_my_checks`'s `all` param renamed to
`show_all` so it no longer shadows the builtin) and `auth.py` (`require_auth_user`'s
redundant `not settings.supabase_url.strip()` clause removed)

Both are exercised together: every call below goes through `require_auth_user` ->
`get_current_user` with a real, freshly-minted, HS256-signed session JWT (sub=043de173-1e13-494e-ac5f-5d86805d5fd3),
and `/v1/me/checks` exercises both the `show_all=false` (paginated) and `show_all=true`
(the exact renamed branch) code paths against the real local Postgres.

```
$ curl -sS -i http://127.0.0.1:8003/v1/me/account
HTTP/1.1 401 Unauthorized
date: Tue, 08 Sep 2026 09:00:17 GMT
server: uvicorn
www-authenticate: Bearer
content-length: 48
content-type: application/json

{"detail":"Authorization Bearer token required"}
# no Authorization header -> 401, proving require_auth_user still gates the route

$ curl -sS -i http://127.0.0.1:8003/v1/me/account -H "Authorization: Bearer $TOKEN"
HTTP/1.1 200 OK
date: Tue, 08 Sep 2026 09:00:18 GMT
server: uvicorn
content-length: 320
content-type: application/json

{"user_id":"043de173-1e13-494e-ac5f-5d86805d5fd3","email":null,"phone_number":null,"phone_verified_at":null,"phone_verification_required":false,"onboarding_status":"card_required","payment_status":"trialing","access_status":"trial","trial_ends_at":null,"videos_checked_today":0,"daily_limit":5,"usage_date":"2026-09-08"}
$ curl -sS -i "http://127.0.0.1:8003/v1/me/checks?all=false&limit=5" -H "Authorization: Bearer $TOKEN"
HTTP/1.1 200 OK
date: Tue, 08 Sep 2026 09:00:24 GMT
server: uvicorn
content-length: 63
content-type: application/json

{"checks":[],"total":0,"limit":5,"offset":0,"next_cursor":null}

$ curl -sS -i "http://127.0.0.1:8003/v1/me/checks?all=true" -H "Authorization: Bearer $TOKEN"
HTTP/1.1 200 OK
date: Tue, 08 Sep 2026 09:00:24 GMT
server: uvicorn
content-length: 63
content-type: application/json

{"checks":[],"total":0,"limit":0,"offset":0,"next_cursor":null}
```

## Defect fix 3 — `routes/videos.py`: `analyze_audio`'s success-path `data = resp.json()`
renamed to `response_data` (no longer rebinding the form-fields dict)

No real `GEMINI_API_KEY` is available in this environment (same finding as #89's
verification: checked Doppler's `odin-deepfake` project and GCP Secret Manager, nothing
usable without either touching production or spending against a personal project without
a sign-off this dispatch doesn't carry). `agent/.env` uses an intentionally-invalid
placeholder key, so this exercises the *entire* real network path -- backend -> real HTTP
call to the real agent -> real HTTPS call to Google's `generativelanguage.googleapis.com`,
which genuinely (and freely) rejects the bad key -- proving the request-building half of
`analyze_audio` (including everywhere `data` the form-fields dict is used) still works
unchanged. The renamed line itself, `response_data = resp.json()`, sits on the *success*
branch (`resp.is_success`), which an invalid key can never reach; that exact branch is
covered instead by the pre-existing, still-passing
`test_audio_upload.py::test_audio_upload_under_cap_reaches_agent` and
`test_audio_quota.py::test_audio_success_moves_counter_by_exact_reported_call_count`,
which substitute only the final Gemini HTTP call with a controlled fake response (the
same substitution the backend suite already made pre-#93, since it has no real Gemini
dependency) -- both pass, see the `uv run pytest` output in the top-level Verify commands.

```
$ curl -sS -i -X POST http://127.0.0.1:8003/v1/videos/verify-93-audio/audio \
    -F "scan_id=verify-93-scan" -F "mime_type=audio/webm" \
    -F "audio=@extension/public/icons/odin-ghost.webm;type=audio/webm"
HTTP/1.1 401 Unauthorized
date: Tue, 08 Sep 2026 09:00:41 GMT
server: uvicorn
content-length: 48
content-type: application/json

{"detail":"Authorization Bearer token required"}
```

(401 above is `_enforce_account_gates` correctly requiring auth now that
`USER_DB_ENABLED=true` -- unrelated to this issue, just this environment's setup. Retried
with the same session token used above:)

```
$ curl -sS -i -X POST http://127.0.0.1:8003/v1/videos/verify-93-audio/audio \
    -H "Authorization: Bearer $TOKEN" \
    -F "scan_id=verify-93-scan" -F "mime_type=audio/webm" \
    -F "audio=@extension/public/icons/odin-ghost.webm;type=audio/webm"
HTTP/1.1 403 Forbidden
date: Tue, 08 Sep 2026 09:00:55 GMT
server: uvicorn
content-length: 89
content-type: application/json

{"detail":{"code":"card_required","message":"Add a payment method to start your trial."}}
```

(403 above is `assert_account_gates` correctly requiring a payment method before the
trial starts -- also unrelated to this issue. Flipped this one throwaway local account's
`onboarding_status` to `ready` directly in the local test Postgres to get past it and
reach `analyze_audio`'s body for real:)

```
$ docker exec deepfake-93-verify-postgres psql -U postgres -d testdb -c \
    "UPDATE public.user_accounts SET onboarding_status = 'ready' WHERE user_id = '043de173-1e13-494e-ac5f-5d86805d5fd3';"
UPDATE 1

$ curl -sS -i -X POST http://127.0.0.1:8003/v1/videos/verify-93-audio/audio \
    -H "Authorization: Bearer $TOKEN" \
    -F "scan_id=verify-93-scan" -F "mime_type=audio/webm" \
    -F "audio=@extension/public/icons/odin-ghost.webm;type=audio/webm"
HTTP/1.1 502 Bad Gateway
date: Tue, 08 Sep 2026 09:01:28 GMT
server: uvicorn
content-length: 607
content-type: application/json

{"detail":"Agent audio analysis failed: {\"status\":\"error\",\"error_code\":\"internal_error\",\"message\":\"400 INVALID_ARGUMENT. {'error': {'code': 400, 'message': 'API key not valid. Please pass a valid API key.', 'status': 'INVALID_ARGUMENT', 'details': [{'@type': 'type.googleapis.com/google.rpc.ErrorInfo', 'reason': 'API_KEY_INVALID', 'domain': 'googleapis.com', 'metadata': {'service': 'generativelanguage.googleapis.com'}}, {'@type': 'type.googleapis.com/google.rpc.LocalizedMessage', 'locale': 'en-US', 'message': 'API key not valid. Please pass a valid API key.'}]}}\",\"gemini_call_count\":1}"}
```

The full `analyze_audio` request path (auth, account gates, quota reservation, capped
read of the uploaded audio, building `files`/`data` for the agent POST, the real network
hop to the agent and from there to Google) runs unchanged and produces the same real
`502` + reconciled quota shape as #89's verification, proving the rename of the
form-fields `data` dict didn't disturb anything that runs before the success branch.

## Defect fix 5 — `extension/src/background/backend-client.ts`: `streamBackendJob`'s
`finally { reader.cancel(); }` now `await`s and swallows the rejection

This is a browser `ReadableStreamDefaultReader`/fetch API, not something `chrome.*`
APIs gate, so its exact read/parse/`event: done`/cancel loop can run under plain Node
against the real running backend -- same fetch, same stream, same cancel call, no chrome
shim needed. A completed job was seeded directly in the real Redis (bypassing GCS/frame
upload, which this defect and this issue don't touch) with the same owner as the session
JWT used above, then `GET /v1/jobs/{id}/stream` was hit for real.

```
$ curl -sS -N -i --max-time 5 "http://127.0.0.1:8003/v1/jobs/verify-93-job-stream/stream" -H "Authorization: Bearer $TOKEN"
HTTP/1.1 200 OK
date: Tue, 08 Sep 2026 09:02:53 GMT
server: uvicorn
cache-control: no-cache
x-accel-buffering: no
content-type: text/event-stream; charset=utf-8
transfer-encoding: chunked

event: done
data: {"job_id": "verify-93-job-stream", "status": "completed", "user_id": "043de173-1e13-494e-ac5f-5d86805d5fd3", "video_id": "verify-93-video", "scan_id": "verify-93-scan", "batch_index": 1, "error": null, "agent_response": {"status": "ok", "batch_verdict": "authentic", "confidence": 50, "model_version": "gemini-v1"}, "history_item": null}



$ node verify_stream_backend_job.mjs verify-93-job-stream $TOKEN
reader.cancel() awaited cleanly, no unhandled rejection
streamBackendJob real result: {"job_id":"verify-93-job-stream","status":"completed","user_id":"043de173-1e13-494e-ac5f-5d86805d5fd3","video_id":"verify-93-video","scan_id":"verify-93-scan","batch_index":1,"error":null,"agent_response":{"status":"ok","batch_verdict":"authentic","confidence":50,"model_version":"gemini-v1"},"history_item":null}
```

The exact fixed line ran (`await reader.cancel().catch(() => undefined)`), the process
exited 0 with no `unhandledRejection`, and the SSE payload matches the seeded job exactly
-- the same real read loop `streamBackendJob` runs in the extension's background service
worker.

## Extension build load (`chrome://extensions`)

This environment has no interactive Chrome available (same finding as #96's
verification, this run confirmed again by `mcp__claude-in-chrome__tabs_context_mcp`
reporting no connected browser extension), so `chrome://extensions` load-unpacked +
manual click-through could not be performed live. `cd extension && pnpm build` (see the
top-level Verify output) produced a clean `.output/chrome-mv3/` with a valid
`manifest.json`, `background.js`, content scripts, and sidepanel bundle -- the artifact
that would be loaded is built and structurally correct; `streamBackendJob`'s real
runtime behavior is instead proven directly above against the real backend.

## Deviations / scope notes for this Verifier run

- **No frames/GCS-touching scan was run.** #93 doesn't touch `/v1/videos/{id}/frames`,
  `storage.py`, or anything GCS-related, and this environment's only reachable GCS
  buckets are the production `odin-frames`/`odin-thumbnails` ones (forbidden by the
  ground rules for local/test runs). The job-stream defect (#5) is instead proven against
  a job seeded directly in the real Redis, which exercises the exact same `/v1/jobs/{id}
  /stream` code the frames pipeline would have produced, without the unrelated GCS hop.
- **No real Gemini success response.** No usable `GEMINI_API_KEY` exists in this
  environment outside the production `odin-deepfake` Doppler project (checked); using
  ADC against a personal GCP project to reach real Gemini would require enabling billable
  APIs without an explicit go-ahead this dispatch doesn't carry. See defect fix 3 above
  for exactly which branch this does/doesn't reach, and which passing unit tests cover
  the rest.
- **Local throwaway Postgres substitutes for Supabase**, since the only Supabase project
  reachable from this environment is production (forbidden). Session-JWT verification is
  pure HMAC-signature checking against `SUPABASE_JWT_SECRET` regardless of who minted the
  token, so this is a faithful live exercise of `auth.py`, not a mock.
