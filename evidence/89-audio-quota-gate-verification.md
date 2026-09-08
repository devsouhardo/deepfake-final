# #89 verification — audio analysis now goes through the shared Gemini daily circuit breaker

Wave 3 ("spend chain"), second of the strictly-serial #91 -> #89 -> #90 sequence, built on
`dev` tip `9949b45` (includes #91's PR #101 -- `try_acquire_gemini_quota`/`adjust_gemini_quota`
now take an optional `day: str | None = None`). Local stack: `redis:7-alpine` via
`scripts/start.sh` (reused the existing `deepfake-final-redis` container from #91's
verification), agent on :8002, backend on :8003 with `CHECK_FIRST_ENABLED=false` /
`USER_DB_ENABLED=false` (no Postgres needed) and `GEMINI_RPD_LIMIT=3` for the live run.

## Test counts

Backend suite on unmodified `dev` (tip `9949b45`), no local `.env`: **161 passed, 16 skipped**
(matches the dispatch's stated post-#91 baseline exactly).

After implementing #89: **165 passed, 16 skipped** (+4, the new `test_audio_quota.py`; zero
regressions, zero skips added/removed). Common: 7 passed. Agent: 72 passed (both unaffected --
this issue touches no agent code). Extension: `pnpm compile` clean, `pnpm test` 12 passed,
`pnpm build` succeeded.

## TDD: `test_audio_quota.py` confirmed failing against unmodified `dev` first

Re-verified with `git stash` isolating just `routes/videos.py` back to its unmodified `dev`
state (the redis_store/job_runner helper relocation stayed in place, since it's a no-op move
that doesn't affect audio behavior either way) and running `test_audio_quota.py` against it.
All four new tests fail, for the reason the issue names -- `analyze_audio` never reserves or
reconciles against `JobStore` at all pre-fix, so the daily counter key
`df:quota:gemini:rpd:{day}` is never created or touched by the audio path:

```
$ uv run pytest tests/test_audio_quota.py -v
tests/test_audio_quota.py::test_audio_returns_429_and_makes_no_agent_call_when_quota_exhausted FAILED
tests/test_audio_quota.py::test_audio_success_moves_counter_by_exact_reported_call_count FAILED
tests/test_audio_quota.py::test_audio_network_failure_leaves_counter_unchanged FAILED
tests/test_audio_quota.py::test_audio_non_200_from_agent_reconciles_to_reported_count FAILED

_____ test_audio_returns_429_and_makes_no_agent_call_when_quota_exhausted ______
>       assert response.status_code == 429
E       assert 200 == 429
E        +  where 200 = <Response [200 OK]>.status_code
# (pre-fix the request always reaches the agent and returns 200, ignoring that the
# counter was pre-seeded at the limit)

________ test_audio_success_moves_counter_by_exact_reported_call_count _________
>       assert await r.get(_today_rpd_key()) == "3"
E       AssertionError: assert None == '3'
# (quota key was never written -- nothing reserves or reconciles it)

_____________ test_audio_network_failure_leaves_counter_unchanged ______________
    async def fake_post(self, path, **kwargs):
>       raise ConnectionError("agent unreachable")
E       ConnectionError: agent unreachable
# (pre-fix analyze_audio has no try/except around the agent call at all, so the
# monkeypatched network failure propagates as an unhandled 500 instead of being
# caught and translated into a controlled 502 with quota released)

__________ test_audio_non_200_from_agent_reconciles_to_reported_count __________
>       assert await r.get(_today_rpd_key()) == "5"
E       AssertionError: assert None == '5'
# (quota key was never written)

============================== 4 failed in 0.72s ===============================
```

All four pass once `analyze_audio` reserves/reconciles quota (implementation below); the
full backend suite (165 passed / 16 skipped) confirms zero regressions.

## Implementation summary

- `redis_store.py`: `_gemini_call_count_from_response_text` moved here (next to `KEY_RPD_DAY`)
  from `job_runner.py` so both reserve-then-reconcile callers (frames via `job_runner.process_job`,
  audio via `routes/videos.py::analyze_audio`) import the one parser instead of each having
  their own copy.
- `job_runner.py`: only the relocation -- imports the helper from `redis_store` now, logic
  unchanged.
- `routes/videos.py::analyze_audio`: captures `quota_day` once (before reservation, exactly
  mirroring `process_job`'s `quota_day = datetime.now(tz=UTC).strftime("%Y-%m-%d")` comment and
  placement) and threads that same string through every `adjust_gemini_quota` call for the
  request -- never recomputing "today" at reconciliation time, which is precisely the
  midnight-race #91 closed for the frame path. Reserves via `try_acquire_gemini_quota(quota_day)`
  before the agent call; a denied reservation raises 429 with
  `{"code": "quota_exhausted", "message": "..."}` before any HTTP call to the agent is made.
  A network/transport exception releases the full reservation (`adjust_gemini_quota(-1, quota_day)`)
  and raises 502. A non-2xx from the agent reconciles to the agent's real reported
  `gemini_call_count` (`adjust_gemini_quota(count - 1, quota_day)`) before raising 502, since the
  agent may have burned real calls before failing. A 2xx reconciles the same way before returning
  the verdict.
- `extension/src/background/backend-client.ts`: `postAudioThroughBackend` now recognizes a 429
  from the backend specifically and throws a new exported `AUDIO_QUOTA_EXHAUSTED_MESSAGE`
  constant instead of dumping the raw status/body text.
- `extension/src/background/message-handlers.ts`: the `AUDIO_ANALYSIS_REQUEST` handler matches
  that exact message and logs it at `console.info` (expected, non-fatal condition) instead of
  `console.warn` (used for genuine failures); the friendly message is still forwarded to
  `sendResponse({ ok: false, error })`, which `content/audio-analysis.ts` already displays
  directly as the pill/verdict "reason" text -- so a user sees "Audio analysis skipped:
  today's analysis budget is used up. Your video scan result is unaffected." instead of a raw
  `Backend audio status 429: {"detail":...}` dump.

## Deviations from the brief (and why)

- **Touched `backend/tests/test_audio_upload.py` and `backend/tests/fakes.py`, both outside
  the stated "Files you may touch" list.** Adding `job_store: JobStore = Depends(get_job_store)`
  to `analyze_audio` means FastAPI resolves that dependency before the endpoint body runs, so
  the two pre-existing tests in `test_audio_upload.py` (which never set `app.state.job_store`,
  since audio never touched it before this issue) started failing with
  `AttributeError: 'State' object has no attribute 'job_store'` -- not because any assertion
  was weakened, but because the fixture became incomplete under the new dependency. Fixed by
  giving each test `app.state.job_store = FakeUploadJobStore()`, exactly the existing convention
  already used by `test_frames_upload_cap.py` and `test_video_spend_gates.py` for the same
  reason. `FakeUploadJobStore` (in `tests/fakes.py`, already shared test infrastructure) gained
  two permissive no-op methods (`try_acquire_gemini_quota` always `True`, `adjust_gemini_quota`
  a no-op) so it keeps serving as "a job store stand-in for tests that don't care about quota
  internals" -- tests that DO care about quota mechanics (`test_audio_quota.py`,
  `test_gemini_quota_reconciliation.py`) use a real `JobStore` backed by `fakeredis` instead,
  unaffected by this change. No existing assertion changed in either file.
- **Live verification did not use a valid Gemini credential.** No `GEMINI_API_KEY` is available
  in this environment (checked Doppler's `odin-deepfake` project across all four configs, and
  GCP Secret Manager -- production runs Gemini via Vertex AI/ADC, not an API key, and stores no
  AI Studio key anywhere I have access to). `gcloud auth application-default print-access-token`
  does succeed against the real `odin-deepfake` GCP project via ADC, which would let the agent
  reach Vertex AI for real -- but that means spending against the production project's billing,
  which golden rule #`Never point local/test runs at production GCP project` and the
  precedent set by `PRODUCTION_READINESS_PLAN.md` Phase 3 (spending real money required "a
  deliberate go-ahead rather than being picked up automatically") both argue against doing
  without an explicit sign-off this dispatch did not carry. `agent/.env` was instead given an
  intentionally-invalid placeholder key. This still exercises the *entire* real pipeline end to
  end -- real network hop backend -> agent -> Google's `generativelanguage.googleapis.com`,
  which genuinely rejects the bad key with `400 API_KEY_INVALID` (not billed) -- so every part of
  #89's mechanism except "Gemini actually says yes" is proven live below. What is **not** proven
  live is the acceptance criterion "a normal audio analysis through the built extension still
  returns a verdict" for a genuinely successful Gemini call; that exact code path (a 2xx response
  reconciling the counter up by more than 1, e.g. `gemini_call_count: 3`) is proven instead by
  `test_audio_quota.py::test_audio_success_moves_counter_by_exact_reported_call_count` and the
  pre-existing `test_audio_upload.py::test_audio_upload_under_cap_reaches_agent`, both of which
  exercise the real `analyze_audio` route end to end with only the final Gemini HTTP call
  substituted by a controlled fake response -- the same substitution `test_audio_upload.py`
  already made pre-#89 for exactly this reason (no real Gemini dependency in the unit suite).

## Live-stack verification

Real Redis (Docker), real agent process (:8002), real backend process (:8003),
`GEMINI_RPD_LIMIT=3`. All `curl` calls below hit the real running backend exactly as the
extension's `postAudioThroughBackend` does (`multipart/form-data` POST to
`/v1/videos/{id}/audio`).

### Acceptance criterion 1 — exhausted budget refuses real audio analysis with 429, counter reflects real calls

Day key before any calls (fresh day, unset):

```
$ date -u +%Y-%m-%d
2026-09-08
$ docker exec deepfake-final-redis redis-cli GET "df:quota:gemini:rpd:2026-09-08"
(nil)
```

Call 1 (reservation granted, real agent call, real Gemini 400 API_KEY_INVALID, backend
reconciles to the agent's real reported count):

```
$ curl -sS -i -X POST http://127.0.0.1:8003/v1/videos/live-verify-1/audio \
    -F "scan_id=scan-live-1" -F "mime_type=audio/webm" \
    -F "audio=@evidence_audio_sample.webm;type=audio/webm"
HTTP/1.1 502 Bad Gateway
{"detail":"Agent audio analysis failed: {\"status\":\"error\",\"error_code\":\"internal_error\",
\"message\":\"400 INVALID_ARGUMENT. {'error': {'code': 400, 'message': 'API key not valid.
Please pass a valid API key.', 'status': 'INVALID_ARGUMENT', ... 'reason': 'API_KEY_INVALID',
'domain': 'googleapis.com', 'metadata': {'service': 'generativelanguage.googleapis.com'}} ...}
\",\"gemini_call_count\":1}"}

$ docker exec deepfake-final-redis redis-cli GET "df:quota:gemini:rpd:2026-09-08"
1
```

Calls 2 and 3 (same pattern -- each is a genuinely separate real HTTP round trip to Gemini
that gets rejected, and each reconciles the shared counter up by its own real
`gemini_call_count: 1`):

```
$ curl ... /v1/videos/live-verify-2/audio ...   -> 502, gemini_call_count:1
$ redis-cli GET df:quota:gemini:rpd:2026-09-08  -> 2

$ curl ... /v1/videos/live-verify-3/audio ...   -> 502, gemini_call_count:1
$ redis-cli GET df:quota:gemini:rpd:2026-09-08  -> 3   (== GEMINI_RPD_LIMIT)
```

Call 4, budget now exhausted (limit=3, counter=3) -- real 429, **and the agent's own access
log proves zero requests reached it** for this call:

```
$ docker exec deepfake-final-redis redis-cli GET "df:quota:gemini:rpd:2026-09-08"
3
$ date -u +%Y-%m-%dT%H:%M:%SZ
2026-09-08T03:16:17Z
$ curl -sS -i -X POST http://127.0.0.1:8003/v1/videos/live-verify-4/audio \
    -F "scan_id=scan-live-4" -F "mime_type=audio/webm" \
    -F "audio=@evidence_audio_sample.webm;type=audio/webm"
HTTP/1.1 429 Too Many Requests
{"detail":{"code":"quota_exhausted","message":"Daily analysis budget reached. Try again tomorrow."}}
$ docker exec deepfake-final-redis redis-cli GET "df:quota:gemini:rpd:2026-09-08"
3
```

Agent access log for the whole session (grepped from `scripts/start.sh`'s foreground output),
exactly 3 entries -- one per successful reservation (calls 1-3), none for call 4:

```
2026-09-08 09:15:59,824 deepfake_grid_analyzer.server 127.0.0.1 - "POST /v1/analyze/audio HTTP/1.1" 500 606.5ms
2026-09-08 09:16:07,944 deepfake_grid_analyzer.server 127.0.0.1 - "POST /v1/analyze/audio HTTP/1.1" 500 526.4ms
2026-09-08 09:16:12,446 deepfake_grid_analyzer.server 127.0.0.1 - "POST /v1/analyze/audio HTTP/1.1" 500 153.4ms
```

(Local server times are UTC+6; `09:15:59` local = the `03:15:58Z` first call. Three real agent
calls for three reservations, zero for the fourth -- the 429 fires before the agent is ever
contacted, exactly as `try_acquire_gemini_quota` is designed to.)

### Acceptance criterion 2 — counter not inflated by a forced agent failure

Reset the day counter to 0 to isolate this case from the exhausted state above (the day-key
value itself, not application code, is what's under test here), then killed the real agent
process outright:

```
$ docker exec deepfake-final-redis redis-cli SET "df:quota:gemini:rpd:2026-09-08" "0"
OK
$ kill <agent pid>
$ curl -sS -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8002/health --max-time 2
000   # connection refused -- agent is genuinely down, not simulated
```

Real request against the now-unreachable agent:

```
$ curl -sS -i -X POST http://127.0.0.1:8003/v1/videos/live-verify-5/audio \
    -F "scan_id=scan-live-5" -F "mime_type=audio/webm" \
    -F "audio=@evidence_audio_sample.webm;type=audio/webm"
HTTP/1.1 502 Bad Gateway
{"detail":"Agent audio analysis failed: All connection attempts failed"}

$ docker exec deepfake-final-redis redis-cli GET "df:quota:gemini:rpd:2026-09-08"
0
```

The reservation `try_acquire_gemini_quota` took was fully released (`adjust_gemini_quota(-1, ...)`)
-- counter is back to exactly 0, not 1. This is the live equivalent of
`test_audio_network_failure_leaves_counter_unchanged`, run against a genuinely killed process
rather than a monkeypatched exception.

### Acceptance criterion 3 — normal (non-exhausted) audio analysis still returns a verdict

**Not reproducible live in this environment** -- see "Deviations" above for why (no Gemini
credential available without spending against the production GCP project's billing, which was
avoided absent an explicit go-ahead). Proven instead by
`test_audio_quota.py::test_audio_success_moves_counter_by_exact_reported_call_count` (a 2xx
agent response with `gemini_call_count: 3` reconciles the counter to exactly 3, and the route
returns `{"ok": true, "verdict": "authentic", ...}`) and the pre-existing
`test_audio_upload.py::test_audio_upload_under_cap_reaches_agent`, both against the real
`analyze_audio` route with only Gemini itself faked out.

### Audio failure does not block the video verdict (non-fatal, per the issue's "Don't")

Structural, not newly tested by this issue (it was already true and remains true): audio
analysis is a wholly separate HTTP endpoint (`/v1/videos/{id}/audio`) and a separate extension
message type (`AUDIO_ANALYSIS_REQUEST`) from the frame pipeline (`/v1/videos/{id}/frames` ->
`job_runner.process_job` -> `/v1/jobs/{id}/stream`). This change touches zero lines in the frame
path (`upload_frames`, `process_job`, `routes/jobs.py`) other than relocating an unrelated
helper function; the full pre-existing frame/job test suite (all `test_app.py`,
`test_pipeline_integration.py`, `test_job_runner_*.py`, `test_job_endpoint_auth.py` tests) passes
unchanged. In the extension, `content/audio-analysis.ts`'s `AUDIO_ANALYSIS_REQUEST` failure
branch (lines ~204-224 and ~235-254) only ever updates the audio-specific UI state (`source:
'audio'`) and never touches the frame-derived verdict already displayed -- a 429 or 502 from
`/v1/videos/{id}/audio` cannot fail or retract the video's own scan result.

## Cleanup

`agent/.env` and `backend/.env` (both created only for this live run, gitignored, never
committed) were removed and the full backend suite re-run to confirm no local-env leakage:
**165 passed, 16 skipped**, matching the automated-suite run above.
