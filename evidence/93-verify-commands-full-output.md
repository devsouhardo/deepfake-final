=== common: ruff check ===
All checks passed!

=== common: mypy src ===
Success: no issues found in 3 source files
=== agent: ruff check ===
All checks passed!

=== agent: mypy src ===
Success: no issues found in 13 source files

=== agent: pytest ===
........................................................................ [ 96%]
...                                                                      [100%]
75 passed in 14.19s
=== backend: ruff check ===
All checks passed!

=== backend: mypy src ===
Success: no issues found in 32 source files

=== backend: pytest ===
............................ssssssss.................................... [ 36%]
........................................ssss..........................ss [ 72%]
ss....................................................                   [100%]
=============================== warnings summary ===============================
tests/test_agent_auth.py::test_get_agent_id_token_caches_across_calls
tests/test_agent_auth.py::test_get_agent_id_token_refreshes_when_near_expiry
tests/test_agent_auth.py::test_get_agent_id_token_remints_for_new_audience
tests/test_agent_auth.py::test_agent_auth_headers_enabled_returns_bearer
  /Users/sou-hardo/orca/workspaces/deepfake-final/wave4-93-add-linters/backend/.venv/lib/python3.13/site-packages/jwt/api_jwt.py:147: InsecureKeyLengthWarning: The HMAC key is 6 bytes long, which is below the minimum recommended length of 32 bytes for SHA256. See RFC 7518 Section 3.2.
    return self._jws.encode(

tests/test_app.py::test_upload_frames_offloads_s3_upload
tests/test_app.py::test_upload_frames_first_batch_stores_thumbnail
tests/test_app.py::test_upload_frames_later_batch_skips_thumbnail
tests/test_frames_upload_cap.py::test_frames_upload_under_cap_succeeds
tests/test_pipeline_integration.py::test_frames_upload_worker_syncs_check_first
  /Users/sou-hardo/orca/workspaces/deepfake-final/wave4-93-add-linters/backend/.venv/lib/python3.13/site-packages/jwt/api_jwt.py:147: InsecureKeyLengthWarning: The HMAC key is 11 bytes long, which is below the minimum recommended length of 32 bytes for SHA256. See RFC 7518 Section 3.2.
    return self._jws.encode(

tests/test_app.py::test_upload_frames_offloads_s3_upload
tests/test_app.py::test_upload_frames_first_batch_stores_thumbnail
tests/test_app.py::test_upload_frames_later_batch_skips_thumbnail
tests/test_frames_upload_cap.py::test_frames_upload_under_cap_succeeds
tests/test_pipeline_integration.py::test_frames_upload_worker_syncs_check_first
  /Users/sou-hardo/orca/workspaces/deepfake-final/wave4-93-add-linters/backend/.venv/lib/python3.13/site-packages/jwt/api_jwt.py:365: InsecureKeyLengthWarning: The HMAC key is 11 bytes long, which is below the minimum recommended length of 32 bytes for SHA256. See RFC 7518 Section 3.2.
    decoded = self.decode_complete(

tests/test_auth.py::test_require_auth_user_valid_token
tests/test_auth.py::test_require_auth_user_expired
  /Users/sou-hardo/orca/workspaces/deepfake-final/wave4-93-add-linters/backend/.venv/lib/python3.13/site-packages/jwt/api_jwt.py:147: InsecureKeyLengthWarning: The HMAC key is 15 bytes long, which is below the minimum recommended length of 32 bytes for SHA256. See RFC 7518 Section 3.2.
    return self._jws.encode(

tests/test_auth.py::test_require_auth_user_valid_token
tests/test_auth.py::test_require_auth_user_expired
  /Users/sou-hardo/orca/workspaces/deepfake-final/wave4-93-add-linters/backend/.venv/lib/python3.13/site-packages/jwt/api_jwt.py:365: InsecureKeyLengthWarning: The HMAC key is 15 bytes long, which is below the minimum recommended length of 32 bytes for SHA256. See RFC 7518 Section 3.2.
    decoded = self.decode_complete(

tests/test_check_first_read_access.py: 8 warnings
tests/test_check_start.py: 3 warnings
tests/test_video_spend_gates.py: 10 warnings
  /Users/sou-hardo/orca/workspaces/deepfake-final/wave4-93-add-linters/backend/.venv/lib/python3.13/site-packages/jwt/api_jwt.py:147: InsecureKeyLengthWarning: The HMAC key is 16 bytes long, which is below the minimum recommended length of 32 bytes for SHA256. See RFC 7518 Section 3.2.
    return self._jws.encode(

tests/test_check_first_read_access.py: 5 warnings
tests/test_check_start.py: 2 warnings
tests/test_video_spend_gates.py: 8 warnings
  /Users/sou-hardo/orca/workspaces/deepfake-final/wave4-93-add-linters/backend/.venv/lib/python3.13/site-packages/jwt/api_jwt.py:365: InsecureKeyLengthWarning: The HMAC key is 16 bytes long, which is below the minimum recommended length of 32 bytes for SHA256. See RFC 7518 Section 3.2.
    decoded = self.decode_complete(

tests/test_check_history_events.py: 2 warnings
tests/test_check_history_stream_limits.py: 1 warning
tests/test_stripe_checkout.py: 8 warnings
tests/test_thumbnail_url_gating.py: 3 warnings
tests/test_user_checks_history.py: 3 warnings
  /Users/sou-hardo/orca/workspaces/deepfake-final/wave4-93-add-linters/backend/.venv/lib/python3.13/site-packages/jwt/api_jwt.py:147: InsecureKeyLengthWarning: The HMAC key is 22 bytes long, which is below the minimum recommended length of 32 bytes for SHA256. See RFC 7518 Section 3.2.
    return self._jws.encode(

tests/test_check_history_stream_limits.py: 1 warning
tests/test_stripe_checkout.py: 8 warnings
tests/test_thumbnail_url_gating.py: 3 warnings
tests/test_user_checks_history.py: 3 warnings
  /Users/sou-hardo/orca/workspaces/deepfake-final/wave4-93-add-linters/backend/.venv/lib/python3.13/site-packages/jwt/api_jwt.py:365: InsecureKeyLengthWarning: The HMAC key is 22 bytes long, which is below the minimum recommended length of 32 bytes for SHA256. See RFC 7518 Section 3.2.
    decoded = self.decode_complete(

tests/test_frame_decode_errors.py::test_non_base64_character_returns_422_naming_sequence_id
tests/test_frame_decode_errors.py::test_non_ascii_character_returns_422
  /Users/sou-hardo/orca/workspaces/deepfake-final/wave4-93-add-linters/backend/.venv/lib/python3.13/site-packages/fastapi/routing.py:328: DeprecationWarning: 'HTTP_422_UNPROCESSABLE_ENTITY' is deprecated. Use 'HTTP_422_UNPROCESSABLE_CONTENT' instead.
    return await dependant.call(**values)

tests/test_job_endpoint_auth.py::test_get_job_404s_on_ownership_mismatch
tests/test_job_endpoint_auth.py::test_get_job_returns_200_for_owner
tests/test_job_endpoint_auth.py::test_stream_job_404s_on_ownership_mismatch
tests/test_job_endpoint_auth.py::test_stream_job_returns_done_for_owner
tests/test_job_endpoint_auth.py::test_stream_job_returns_429_past_cap
tests/test_job_endpoint_auth.py::test_stream_job_releases_slot_on_abrupt_disconnect
  /Users/sou-hardo/orca/workspaces/deepfake-final/wave4-93-add-linters/backend/.venv/lib/python3.13/site-packages/jwt/api_jwt.py:147: InsecureKeyLengthWarning: The HMAC key is 20 bytes long, which is below the minimum recommended length of 32 bytes for SHA256. See RFC 7518 Section 3.2.
    return self._jws.encode(

tests/test_job_endpoint_auth.py::test_get_job_404s_on_ownership_mismatch
tests/test_job_endpoint_auth.py::test_get_job_returns_200_for_owner
tests/test_job_endpoint_auth.py::test_stream_job_404s_on_ownership_mismatch
tests/test_job_endpoint_auth.py::test_stream_job_returns_done_for_owner
tests/test_job_endpoint_auth.py::test_stream_job_returns_429_past_cap
tests/test_job_endpoint_auth.py::test_stream_job_releases_slot_on_abrupt_disconnect
  /Users/sou-hardo/orca/workspaces/deepfake-final/wave4-93-add-linters/backend/.venv/lib/python3.13/site-packages/jwt/api_jwt.py:365: InsecureKeyLengthWarning: The HMAC key is 20 bytes long, which is below the minimum recommended length of 32 bytes for SHA256. See RFC 7518 Section 3.2.
    decoded = self.decode_complete(

-- Docs: https://docs.pytest.org/en/stable/how-to/capture-warnings.html
182 passed, 16 skipped, 100 warnings in 95.34s (0:01:35)
=== extension: pnpm lint ===

> odin-extension@0.1.0 lint /Users/sou-hardo/orca/workspaces/deepfake-final/wave4-93-add-linters/extension
> eslint .


/Users/sou-hardo/orca/workspaces/deepfake-final/wave4-93-add-linters/extension/src/entrypoints/sidepanel/App.tsx
  251:6  warning  React Hook useEffect has a missing dependency: 'history'. Either include it or remove the dependency array  react-hooks/exhaustive-deps

✖ 1 problem (0 errors, 1 warning)


=== extension: pnpm compile ===

> odin-extension@0.1.0 compile /Users/sou-hardo/orca/workspaces/deepfake-final/wave4-93-add-linters/extension
> tsc --noEmit


=== extension: pnpm test ===

> odin-extension@0.1.0 test /Users/sou-hardo/orca/workspaces/deepfake-final/wave4-93-add-linters/extension
> vitest run


 RUN  v3.2.7 /Users/sou-hardo/orca/workspaces/deepfake-final/wave4-93-add-linters/extension

 ✓ src/content/__tests__/tiktok-api-intercept.test.ts (7 tests) 2ms
stderr | src/background/__tests__/message-logging.test.ts > registerMessageHandlers logging > never logs frame data URLs from a VIDEO_FRAMES_BATCH message
[ODIN] Agent frame batch forwarding failed: DOMException [InvalidCharacterError]: Invalid character
[90m    at atob (node:buffer:1468:13)[39m
    at dataUrlToBlob [90m(/Users/sou-hardo/orca/workspaces/deepfake-final/wave4-93-add-linters/extension/[39msrc/background/agent-client.ts:105:18[90m)[39m
    at buildAgentBatchFormData [90m(/Users/sou-hardo/orca/workspaces/deepfake-final/wave4-93-add-linters/extension/[39msrc/background/agent-client.ts:82:7[90m)[39m
    at postFrameBatchToAgent [90m(/Users/sou-hardo/orca/workspaces/deepfake-final/wave4-93-add-linters/extension/[39msrc/background/agent-client.ts:26:13[90m)[39m
    at handleVideoFramesBatch [90m(/Users/sou-hardo/orca/workspaces/deepfake-final/wave4-93-add-linters/extension/[39msrc/background/check-first-sync.ts:223:22[90m)[39m
    at [90m/Users/sou-hardo/orca/workspaces/deepfake-final/wave4-93-add-linters/extension/[39msrc/background/message-handlers.ts:226:32
    at [90m/Users/sou-hardo/orca/workspaces/deepfake-final/wave4-93-add-linters/extension/[39msrc/background/message-handlers.ts:241:7
    at [90m/Users/sou-hardo/orca/workspaces/deepfake-final/wave4-93-add-linters/extension/[39msrc/background/__tests__/message-logging.test.ts:109:7
    at new Promise (<anonymous>)
    at [90m/Users/sou-hardo/orca/workspaces/deepfake-final/wave4-93-add-linters/extension/[39msrc/background/__tests__/message-logging.test.ts:108:11

 ✓ src/background/__tests__/message-logging.test.ts (2 tests) 44ms
 ✓ src/lib/check-history-stream.test.ts (3 tests) 120ms

 Test Files  3 passed (3)
      Tests  12 passed (12)
   Start at  15:07:59
   Duration  304ms (transform 82ms, setup 0ms, collect 77ms, tests 166ms, environment 0ms, prepare 124ms)


=== extension: pnpm build ===

> odin-extension@0.1.0 build /Users/sou-hardo/orca/workspaces/deepfake-final/wave4-93-add-linters/extension
> pnpm compile && wxt build


> odin-extension@0.1.0 compile /Users/sou-hardo/orca/workspaces/deepfake-final/wave4-93-add-linters/extension
> tsc --noEmit


WXT 0.20.27
ℹ Building chrome-mv3 for production with Vite 8.1.3
- Preparing...
[1G✔ Built extension in 247 ms
  ├─ .output/chrome-mv3/manifest.json                   1.59 kB  
  ├─ .output/chrome-mv3/sidepanel.html                  649 B    
  ├─ .output/chrome-mv3/background.js                   13.49 kB 
  ├─ .output/chrome-mv3/chunks/sidepanel-CvsUtJpS.js    383.83 kB
  ├─ .output/chrome-mv3/content-scripts/content.js      95.94 kB 
  ├─ .output/chrome-mv3/content-scripts/tiktok-hook.js  2.12 kB  
  ├─ .output/chrome-mv3/assets/sidepanel-3CkRbDjb.css   25.15 kB 
  ├─ .output/chrome-mv3/icons/icon128.png               24.64 kB 
  ├─ .output/chrome-mv3/icons/icon16.png                971 B    
  ├─ .output/chrome-mv3/icons/icon32.png                2.65 kB  
  ├─ .output/chrome-mv3/icons/icon48.png                4.81 kB  
  ├─ .output/chrome-mv3/icons/icon6.png                 24.64 kB 
  ├─ .output/chrome-mv3/icons/odin-ghost.webm           925.61 kB
  └─ .output/chrome-mv3/icons/odin-icon.png             530.41 kB
Σ Total size: 2.04 MB                                 
✔ Finished in 309 ms
=== landing: pnpm lint ===

> odin-landing@0.1.0 lint /Users/sou-hardo/orca/workspaces/deepfake-final/wave4-93-add-linters/landing
> eslint .


=== landing: pnpm build ===

> odin-landing@0.1.0 build /Users/sou-hardo/orca/workspaces/deepfake-final/wave4-93-add-linters/landing
> tsc -b && vite build

vite v5.4.21 building for production...
transforming...
✓ 68 modules transformed.
rendering chunks...
computing gzip size...
dist/index.html                                  1.91 kB │ gzip:  0.85 kB
dist/assets/odin-ghost-poster-F1KsUBVQ.webp      8.47 kB
dist/assets/proof-shorts-poster-MpWTnOdZ.webp   20.69 kB
dist/assets/proof-tiktok-poster-pGAOwrEK.webp   36.64 kB
dist/assets/proof-x-poster-TGW2pMkM.webp        39.95 kB
dist/assets/demo-real-poster-y2ZLKMhw.webp      48.98 kB
dist/assets/demo-fake-poster-BhtldffZ.webp      54.60 kB
dist/assets/demo-fake-still-UkZTD4ln.webp       69.80 kB
dist/assets/demo-real-still-C2HcuV_o.webp       85.47 kB
dist/assets/odin-ghost-CMIUA3Pg.webm           184.34 kB
dist/assets/proof-x-h264-CdWsCf3G.mp4          239.50 kB
dist/assets/proof-x-av1-NhrRc5Fo.mp4           247.94 kB
dist/assets/proof-shorts-av1-4O6Xxe1V.mp4      310.45 kB
dist/assets/proof-shorts-h264-Bzk_pP_b.mp4     316.97 kB
dist/assets/demo-fake-h264-DZRU921i.mp4        468.07 kB
dist/assets/proof-tiktok-av1-hEr8aiTk.mp4      477.36 kB
dist/assets/proof-tiktok-h264-D9yYCXCh.mp4     518.45 kB
dist/assets/demo-fake-av1-DGpWh1ZI.mp4         521.38 kB
dist/assets/demo-real-av1-C8B4bXVD.mp4         732.98 kB
dist/assets/demo-real-h264-HRTVCGIn.mp4        854.96 kB
dist/assets/index-D74CHtQr.css                  21.70 kB │ gzip:  5.72 kB
dist/assets/index-0GM14PPE.js                  194.21 kB │ gzip: 63.17 kB
✓ built in 261ms
