# #97 verification — #82 (agent per-request wall-clock deadline)

Run 2026-09-07/08 by an Orca-dispatched Claude worker (run `run_c7afe53c1760`, task
`task_11ffbaa7620d`), in parallel with #85's worker and the coordinator's #92 work, against
live `odin-backend`/`odin-agent` at dev tip `6fcd0eb`.

## Configured value — confirmed, not assumed

Domain README's "35s" (from memory) checked against actual code + deployed config:
`_AGENT_TIMEOUT_SECONDS = 130.0` (backend httpx ceiling) − `REQUEST_TIMEOUT_SECONDS` default
`90` − `5` = **35s**, confirmed unset (defaults apply) in both live Cloud Run env and Doppler
`prd`. Mechanism: the deadline is **soft/cooperative** — checked in `gemini_client.py` only
before *starting* a new Gemini attempt (primary/fallback/repair), never preempting one already
in flight. A single slow call is not interrupted by it; only a request needing a *second*
attempt after the deadline has passed gets cut short (504 `deadline_exceeded`).

## Item 2 — normal scan not clipped, real cold start: VERIFIED

Confirmed a genuine cold start, not inferred: agent's last traffic was 24 minutes prior; sent
one job and Cloud Run logs show `Starting new instance` → container boot (~5s) → real Gemini
call (1.46s) → 200 OK, 6.1s total end-to-end, `gemini_call_count: 1`. Well inside 35s.

## Item 1 — wall-clock timing under load: PARTIALLY VERIFIED

Could not organically force a request past 130s (previously) / trip the 35s deadline. Real
Gemini calls (`gemini-3.5-flash-lite`) stayed 1–4s even at the product's own maximum
(50 frames/batch, up to 26MB payload — one call handles the whole batch, frame count doesn't
multiply Gemini calls within a job). Forcing a trip would need malformed input or a temporary
code change, both out of scope for verification-only work. **What's actually confirmed**: real
requests never hang, consistently single-digit-second latency. **What's not confirmed**: the
deadline itself firing against live traffic — covered instead by
`agent/tests/test_request_deadline.py`'s scripted-slow-client unit tests, which is exactly the
unit-only proof #97 exists to supplement, not replace.

## Item 3 — `gemini_call_count` accuracy on a deadline-expiry run: NOT VERIFIED (structural finding)

Couldn't produce a live 504 (see item 1). More importantly, traced the code and found this
would be **structurally unobservable via the job API even if it did happen**: a 504 from the
agent is treated as any other failure by `job_runner.py` — the job reverts to `queued` for
Pub/Sub redelivery, and `agent_response` (which carries `gemini_call_count`) is only ever
written on a 200. `mark_job_failed` (reached only after 5 exhausted delivery attempts) stores
just an error string, never the agent's JSON body. The only place the count would ever surface
is a Cloud Run log line in the agent itself — which isn't an independent cross-check, just the
same self-reported number in a different place. For the three successful (non-deadline) runs
in this session, that self-reported count did match one real `generateContent` call each time.

## Not verified this run

- A live `deadline_exceeded` trip against the real deployed agent.
- `gemini_call_count` accuracy specifically during such a run — and per the finding above, this
  isn't just untested, the current design has no path to observe it via the API at all.
- What happens across repeated redelivery attempts (5 attempts, up to ~10 min backoff) until a
  chronically-deadline-tripping job dead-letters.

## Test artifacts

Three real jobs (`verify-97-82-cold1`, `-big1`, `-big3`), all completed normally with cheap
real Gemini calls, visible in the shared test account's check history. One `-big2` attempt hit
a 413 from the front proxy before any cost was incurred.
