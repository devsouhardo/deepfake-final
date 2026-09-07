# #97 wave-2 verification — #81 (stranded jobs / money path)

Run 2026-09-07/08, by an Orca-dispatched Claude worker (run `run_3a3c305bbb4d`, task
`task_0e5391305327`) — the hardest item in this wave (real fault injection after a real
Gemini call, and a real Pub/Sub dead-letter cycle). Independently re-verified clean afterward:
serving revision `odin-backend-00017-wlb` at 100% traffic, all temporary Pub/Sub topics and
subscriptions deleted, real `df-jobs-push` untouched.

## Structural finding: Pub/Sub push can't be scoped to a `--no-traffic` tagged revision

Discovered the hard way: Pub/Sub delivers to the service's *base* URL, which Cloud Run always
routes by traffic split — never to a tagged revision directly, regardless of tag. A first test
job, created via a tagged revision's own URL, still got *processed* by the healthy main
revision once Pub/Sub delivered it (one small, harmless real Gemini call). Worked around this
without ever touching the real `df-jobs`/`df-jobs-push` pair or the serving revision: deployed
a `--no-traffic` tagged revision with a broken `AGENT_BASE_URL` **and its own isolated
Pub/Sub topic + push subscription + dead-letter subscription**, mirroring `df-jobs-push`'s
ack-deadline/backoff/`max-delivery-attempts=5` config exactly. This is a real, generally
useful technique for testing Pub/Sub-driven code paths against a broken config without any
production risk — worth remembering for future verification work in this repo.

## Item 1 — stubbed AGENT_BASE_URL → job reaches failed, no hang: CONFIRMED, full real dead-letter cycle observed

One real job, created and polled against the isolated tagged-revision setup above:

```
[    0.4s] status=queued
[  73.0s] status=failed error=exceeded max Pub/Sub delivery attempts (dead-lettered)
```

Cloud Run logs confirm exactly 5 real delivery attempts (each a real connection failure →
real 503 telling Pub/Sub to redeliver), then the real dead-letter forward. Matches
`max-delivery-attempts=5` exactly; real 73s total is faster than the several-minute worst case
because the 10s min-retry-delay dominated before backoff could grow. `mark_dead_lettered`
correctly flipped the job to `failed` — never stuck `queued` or `running` forever, which is
exactly what the extension needs to surface an error instead of hanging.

All temporary infra (2 revisions, 2 topics, 2 subscriptions, IAM bindings) deleted afterward;
one harmless 0%-traffic cleanup revision remains (same Cloud-Run "can't delete latest created
revision" pattern as #85's evidence), config-identical to live.

## Item 2 — quota-counter proof against a real post-200 failure: CONFIRMED live, first attempt

Local stack, real Gemini creds, `backend/.env` moved aside (matching evidence-78's pattern).
A one-off test script (not committed) built a `queued` job the same way
`test_job_runner_failure_paths.py`'s own test helper does, called the real `process_job(...)`,
and monkeypatched `httpx.AsyncClient.post` *inside the test script only* to `docker pause` the
local Redis container for 6 seconds the instant the real agent's 200 landed — a real,
deterministic fault right after a real Gemini call, no data loss (pause, not kill).

```
real agent responded 200; pausing redis for 6.0s
post-agent-call failure: Timeout reading from 127.0.0.1:6379
final status='failed'; agent_response: null (never persisted)
quota counter: None -> 1; redelivery: 0 additional agent calls, quota stays 1
```

Confirmed live: the job ends `failed` (never reverts to `queued`), and redelivering the same
job id afterward makes zero additional real agent calls — the quota counter never double-bills
for one real batch. Cross-checked via `GET /v1/jobs/{id}` too (`agent_response: null`, matching
the "nothing past this point may revert_job_to_queued" comment in `job_runner.py`).

Also ran and cites `test_completion_failure_after_agent_success_fails_job_not_requeue`
(`backend/tests/test_job_runner_failure_paths.py`) as corroborating unit-level evidence — full
backend suite on `dev` tip, no `.env` present: **154 passed, 16 skipped**. Note: 16 skipped is
higher than CLAUDE.md's original 8-skip baseline; that baseline predates waves 1–2 and wasn't
investigated further here — just flagging the drift as an observation.

## Cost / side effects

Two real Gemini calls total (one unintentional misrouted item-1 attempt, one intentional
item-2 local test), both tiny. Two real check-history rows written under the funded test
account (item 1's video/scan, prefixed `verify-97-81-`). Item 2 used a synthetic local
`user_id` (no `USER_DB_ENABLED` locally), so no check-history row there.

## Not verified / caveats

- Item 2's fault was forced via test-harness timing precision (`docker pause` triggered from a
  monkeypatch at the exact `httpx` return point), not an unmodified real-world Redis outage —
  strong supporting evidence alongside the existing unit test, not a substitute for either.
- Item 1's dead-letter cycle ran through a temporary parallel Pub/Sub topic/subscription pair
  rather than the real `df-jobs`/`df-jobs-push`, since there's no way to scope real production
  Pub/Sub delivery to one tagged revision. The code path exercised (`push_job` →
  `process_job` → `mark_dead_lettered`) is identical; only the topic/subscription plumbing
  was substituted, mirroring the real config exactly.
