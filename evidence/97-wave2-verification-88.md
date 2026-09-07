# #97 wave-2 verification — #88 (retry classification)

Run 2026-09-08, by an Orca-dispatched Claude worker (run `run_3a3c305bbb4d`, task
`task_2ef4dc03875e`), against a **local** agent instance only (real Gemini API key via
`agent/.env`, direct API path not Vertex) — production `odin-agent`/`odin-backend` untouched.

## Code path confirmed first

`_is_permanent_gemini_error` classifies only `{400, 401, 403, 429}` as permanent (skip
fallback). **404 is deliberately excluded** — it's how the SDK reports "model not served,"
which the fallback model exists specifically to recover from. The fallback is only attempted
at all if `GEMINI_FALLBACK_MODEL` is non-empty and differs from `GEMINI_MODEL`; otherwise the
primary's raw exception re-raises immediately with `gemini_call_count` still in the body (the
generic `except Exception` handler includes it even on a 500).

## Item 1 — invalid model, one call, accurate count: CONFIRMED, with an important nuance flagged

**The checklist's literal wording only holds when `GEMINI_FALLBACK_MODEL` is *also*
invalid/unset alongside `GEMINI_MODEL`.** With both set to the same nonexistent model:

```
HTTP 500 {"error_code":"internal_error", ...,"gemini_call_count":1}
```

— exactly one real outbound `generateContent` call (confirmed via agent stdout), not the
pre-#88 all-permanent-errors-retry-to-6 behavior.

**But**: with only `GEMINI_MODEL` invalid and `GEMINI_FALLBACK_MODEL` left at its real
production default (`gemini-3-flash-preview`), the *same* 404 does **not** cost one call — it
triggers item 2's fallback-recovery path instead (2 calls on success, or up to 6 if the
fallback model's own response happens to be non-strict-format, which is unrelated real-world
flakiness, not a #88 regression). **As shipped in production, a typo'd/broken `GEMINI_MODEL`
would hit the fallback-recovery path, not the fail-fast path** — 404 is never classified
differently between the two scenarios; the only variable is whether a distinct working
fallback is configured. This isn't a bug (a bad-but-fixable primary model self-healing via
fallback is the intended design), but the checklist's two items read as testing different
error classes when they're actually testing the same error class under two different
`GEMINI_FALLBACK_MODEL` configurations. Worth knowing for whoever wrote or relies on this
checklist wording next time.

## Item 2 — 404 recovers via fallback: CONFIRMED CLEANLY

```
GEMINI_MODEL=<invalid> GEMINI_FALLBACK_MODEL=gemini-3.5-flash-lite (distinct, real, working)
-> HTTP 200, real verdict, gemini_call_count: 2
```

Agent stdout shows exactly one failed primary call (404) then one successful fallback call
(200). The classification split does not make 404 (or errors generally) all non-retryable —
only 400/401/403/429 are.

## Not verified

- A live 5xx (`ServerError`, e.g. quota exhaustion or model-overloaded 503) against the real
  API — hard to force organically without abusing the real API. Relies on the existing unit
  test (`test_model_overloaded_error_falls_back_and_succeeds`) rather than a live repro.
- No existing unit test exercises 404-specifically-recovers-via-fallback either (per the
  worker's read of `test_gemini_retry_classification.py`) — this run's item-2 confirmation is
  the first live *and* the first test-level proof of that specific path.

All local agent processes (ports 8002–8005) killed at the end; `agent/.env` untouched
(overrides were shell-env only for each run); no production traffic touched.
