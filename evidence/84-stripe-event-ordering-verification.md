# #84 — Stripe webhook event ordering: verification evidence

Branch: `Sou-hardo/issue-84-stripe-ordering`, off `dev` @ `396a9ca`.

**Decision: branch (b), re-fetch on each event.** On every `customer.subscription.updated`,
`customer.subscription.deleted`, and `invoice.payment_failed` webhook, the backend now fetches the
subscription's current state from the Stripe API and applies *that*, ignoring the event payload's
own `status`/`created`. This matches the issue's own recommended default and Stripe's documented
recommendation for unordered delivery, and removes the ordering question entirely rather than
tracking a high-water mark. Webhook volume here is low, so the one extra API call per event is
free.

## TDD: failing first

`backend/tests/test_stripe_event_ordering.py` was run against unmodified `dev` (before touching
`stripe_service.py`) and 5 of 6 new tests failed, as expected — only the in-order "genuine
downgrade" case incidentally passed against the old last-write-wins code, since that case doesn't
exercise the bug:

```
FAILED tests/test_stripe_event_ordering.py::test_stale_past_due_event_cannot_downgrade_a_paying_user
FAILED tests/test_stripe_event_ordering.py::test_stale_active_event_cannot_restore_a_cancelled_subscription
FAILED tests/test_stripe_event_ordering.py::test_duplicate_event_id_still_a_no_op
FAILED tests/test_stripe_event_ordering.py::test_applied_state_comes_from_the_live_fetch_not_the_payload
FAILED tests/test_stripe_event_ordering.py::test_invoice_payment_failed_applies_live_fetched_state
5 failed, 1 passed in 4.83s
```

(`test_duplicate_event_id_still_a_no_op` and `test_applied_state_comes_from_the_live_fetch_not_the_payload`
failed because they assert `stripe.Subscription.retrieve` was called at all — unmodified `dev`
never calls it.)

After implementing `_apply_live_subscription_state` in `stripe_service.py`, all 6 pass:

```
tests/test_stripe_event_ordering.py::test_stale_past_due_event_cannot_downgrade_a_paying_user PASSED
tests/test_stripe_event_ordering.py::test_stale_active_event_cannot_restore_a_cancelled_subscription PASSED
tests/test_stripe_event_ordering.py::test_newer_event_applies_a_genuine_downgrade PASSED
tests/test_stripe_event_ordering.py::test_duplicate_event_id_still_a_no_op PASSED
tests/test_stripe_event_ordering.py::test_applied_state_comes_from_the_live_fetch_not_the_payload PASSED
tests/test_stripe_event_ordering.py::test_invoice_payment_failed_applies_live_fetched_state PASSED
6 passed in 0.57s
```

Full backend suite before → after: **171 passed / 16 skipped → 177 passed / 16 skipped**, zero
regressions (`common`: 7 passed, `agent`: 75 passed, both unaffected — this issue only touches
`backend/`).

Note: verifying this locally requires `backend/.env` to *not* set `USER_DB_ENABLED=true` — this is
the documented footgun in `PRODUCTION_READINESS_PLAN.md` (pydantic-settings loads `.env` by default
regardless of shell `unset`). Hit it firsthand while setting up the live stack below: the full
`.env` used for the live server (with `USER_DB_ENABLED=true` for the real Postgres) made 22
unrelated tests fail with 401s when left in place for a `pytest` run; moving `.env` aside restored
the clean 177/16 baseline. Not a code regression, confirmed by re-running with `.env` absent.

## Live-stack verification

**Environment credential gap, resolved.** This sandboxed environment initially had **no** Stripe
key of any kind — checked the Doppler `odin-deepfake` project's `dev`, `dev_personal`, and `stg`
configs (none had `STRIPE_*`), no local `backend/.env`, and the Stripe CLI wasn't
installed/authenticated. `prd` holds live keys, which are off-limits per the ground rules. Asked
the coordinator (via `orca orchestration ask`) whether to proceed with TestClient-only proof or
wait for credentials; the coordinator added `STRIPE_SECRET_KEY` / `STRIPE_WEBHOOK_SECRET` /
`STRIPE_PRICE_ID` (real Stripe **test-mode** keys, confirmed `sk_test_...` prefix) to the Doppler
`dev` config. Pulled via `doppler secrets get --project odin-deepfake --config dev`, used only as
process env / in a gitignored `backend/.env` (never printed in full above, never committed — the
key shown below is truncated to its prefix only).

### Stack brought up

- Local Postgres 16 (`docker run postgres:16-alpine`, port 55433) — a throwaway container for this
  verification only, not the shared `issue80-postgres` container already running from another
  worktree. Ran `uv run python -m migrations.run` against it (`DATABASE_URL` pointed at it) —
  applied all 8 non-excluded migrations cleanly, including `010_stripe_webhook_events.sql` (the
  idempotency table from #52) and `012_user_video_checks_scan_id.sql`. Added a minimal local
  `auth.users` stub table (Postgres FK target `user_accounts.user_id REFERENCES auth.users`,
  normally Supabase-managed) purely so the migration's foreign key resolves outside Supabase —
  not part of any shipped migration, local-only scratch setup.
- Backend (`uv run deepfake-backend`) on `:8003`, `USER_DB_ENABLED=true`,
  `CHECK_FIRST_ENABLED=false`, pointed at the local Postgres above and the shared local Redis
  (`deepfake-final-redis`, already running, generic queue/cache — safe to share since this
  verification creates no scan jobs).
- **Real Stripe test-mode API calls** (confirmed in the backend's own log lines below:
  `stripe: message='Request to Stripe api' ... url=https://api.stripe.com/v1/subscriptions/...`)
  — the `stripe.Subscription.retrieve` call this fix adds is never mocked here; it hits the real
  Stripe test-mode network endpoint every time.
- A real Stripe test-mode `Customer` + active `Subscription` created via the real API
  (`cus_VDiLnj24OdmvSG` / `sub_1UDGuuLJ4pJGBKC3aEoqAODv`, price `STRIPE_PRICE_ID` from Doppler),
  attached a test payment method (`pm_card_visa`, Stripe's stock test PM id). This is a genuine
  paying test-mode subscription, not a fixture.
- One `user_accounts` row in the local Postgres, `stripe_customer_id`/`stripe_subscription_id` set
  to the real IDs above, seeded `payment_status='active'`, `access_status='paid'` to represent a
  currently-paying user.

### Why the webhook *payload* is synthetic but the proof is real

The Stripe CLI (`stripe trigger`) can only fire events that reflect Stripe's *actual* current
state — it cannot fabricate a stale/wrong status in the payload, which is exactly the scenario this
issue is about. So, per the coordinator's fallback guidance, the webhook envelope JSON was
constructed by hand (`replay_event.py`) but **signed with the real `STRIPE_WEBHOOK_SECRET`** via
the exact HMAC-SHA256 scheme Stripe's docs specify (`t=<ts>,v1=<hmac>`), so the running backend's
real, unmocked `stripe.Webhook.construct_event` signature check accepts it — the only
non-organically-produced part is the event payload's own claimed `status`, which is precisely what
this fix is supposed to discard in favor of a live fetch.

### Scenario 1 — stale `past_due` cannot downgrade a paying user

Account starts `active`/`paid`, backed by a real active Stripe subscription. Delivered a
signed-but-synthetic `customer.subscription.updated` event claiming `status=past_due`,
`created` timestamp far in the past (simulating a long-delayed retry).

Backend log (real, unmocked Stripe API round trip visible):

```
2026-09-08 10:48:18,768 INFO stripe: message='Request to Stripe api' method=get url=https://api.stripe.com/v1/subscriptions/sub_1UDGuuLJ4pJGBKC3aEoqAODv
2026-09-08 10:48:19,296 INFO stripe: message='Stripe API response' path=https://api.stripe.com/v1/subscriptions/sub_1UDGuuLJ4pJGBKC3aEoqAODv response_code=200
2026-09-08 10:48:19,301 INFO deepfake_backend.billing.stripe_service: Stripe event evt_84_stale_past_due_2 (customer.subscription.updated) carried status=past_due for subscription sub_1UDGuuLJ4pJGBKC3aEoqAODv, but a live fetch returned status=active; applying the live status and discarding the event payload's status as stale.
INFO:     127.0.0.1:53092 - "POST /v1/webhooks/stripe HTTP/1.1" 200 OK
```

Resulting account row:

```
 payment_status | access_status
----------------+---------------
 active         | paid
```

The stale event was a **logged no-op**, not silent, and the paying user was not downgraded.

### Scenario 2 — genuine in-order downgrade still applies, then a stale `active` cannot restore it

Genuinely canceled the real Stripe subscription via the real API
(`stripe.Subscription.cancel('sub_1UDGuuLJ4pJGBKC3aEoqAODv')` → `status: "canceled"`).

**2a — in-order downgrade.** Delivered a real-shaped `customer.subscription.deleted` event
(`created` recent, matching payload status) — account row went to:

```
 payment_status | access_status
----------------+---------------
 canceled       | blocked
```

A genuine downgrade takes effect when delivered normally.

**2b — stale `active` retry (older `created`) after the genuine cancel.** Delivered a
signed-but-synthetic `customer.subscription.updated` event claiming `status=active`:

```
2026-09-08 10:48:49,877 INFO stripe: message='Request to Stripe api' method=get url=https://api.stripe.com/v1/subscriptions/sub_1UDGuuLJ4pJGBKC3aEoqAODv
2026-09-08 10:48:50,158 INFO stripe: message='Stripe API response' path=https://api.stripe.com/v1/subscriptions/sub_1UDGuuLJ4pJGBKC3aEoqAODv response_code=200
2026-09-08 10:48:50,159 INFO deepfake_backend.billing.stripe_service: Stripe event evt_84_stale_active_1 (customer.subscription.updated) carried status=active for subscription sub_1UDGuuLJ4pJGBKC3aEoqAODv, but a live fetch returned status=canceled; applying the live status and discarding the event payload's status as stale.
INFO:     127.0.0.1:53288 - "POST /v1/webhooks/stripe HTTP/1.1" 200 OK
```

Account row unchanged:

```
 payment_status | access_status
----------------+---------------
 canceled       | blocked
```

The commercially worse direction (a stale `active` un-cancelling a subscription) is also blocked.

Re-confirmed the same 2b result a second time via a raw `curl -i` transcript (own signature
computed the same way, fresh event id `evt_84_curl_transcript_1`):

```
$ curl -i -sS -X POST http://127.0.0.1:8003/v1/webhooks/stripe \
    -H "Stripe-Signature: t=1788842976,v1=bf9efdb3cc78cbefa0d266c440afa3e7ce4c6ff02bf3d048081998c928b7a0a6" \
    -H "Content-Type: application/json" \
    --data-binary @curl_payload.json
HTTP/1.1 200 OK
date: Tue, 08 Sep 2026 04:49:36 GMT
server: uvicorn
content-length: 13
content-type: application/json

{"ok":"true"}
```

```
 payment_status | access_status
----------------+---------------
 canceled       | blocked
```

### Scenario 3 — duplicate delivery is still a no-op (#52 preserved)

Redelivered the exact same `event.id` (`evt_84_stale_active_1`) a second time:

```
2026-09-08 10:48:59,985 INFO deepfake_backend.billing.stripe_service: Skipping already-processed Stripe webhook event evt_84_stale_active_1 (customer.subscription.updated)
INFO:     127.0.0.1:53358 - "POST /v1/webhooks/stripe HTTP/1.1" 200 OK
```

No second `Request to Stripe api` log line — the duplicate never re-dispatched, so it never
re-fetched. `stripe_webhook_events` confirms exactly one row for that id:

```
        event_id        |          event_type           |         processed_at
-------------------------+-------------------------------+-------------------------------
 evt_84_stale_active_1   | customer.subscription.updated | 2026-09-08 04:48:50.15...+00
(1 row)
```

## Acceptance criteria checklist

- [x] **Out-of-order delivery cannot downgrade a paying user** — Scenario 1, proven against a real
      Stripe test-mode subscription and a real (unmocked) `stripe.Subscription.retrieve` call.
- [x] **Out-of-order delivery cannot restore a cancelled subscription** (the reverse, commercially
      worse direction the issue calls out) — Scenario 2b, same real-API method.
- [x] **A genuine downgrade still takes effect in order** — Scenario 2a.
- [x] **Duplicate delivery is still a no-op (#52 behavior preserved)** — Scenario 3.
- [x] **A stale event is a logged no-op, not silent** — every mismatch between the payload's status
      and the live-fetched status is logged at INFO (`stripe_service.py`'s
      `_apply_live_subscription_state`); visible in every scenario's backend log excerpt above.

`invoice.payment_failed` re-fetching (previously hardcoded `past_due`/`blocked`) is covered by
`test_invoice_payment_failed_applies_live_fetched_state` (mocked-Stripe unit test) rather than a
second live replay — the live scenarios above already exercise the identical
`_apply_live_subscription_state` code path that `invoice.payment_failed` now shares with the
subscription events, so a second live round trip through the same function would not add new
coverage.

## Cleanup

- Backend process, throwaway Postgres container (`df84-postgres`), and the real Stripe test
  customer/subscription's local references were all local/test-mode only.
- `backend/.env` (containing the real Stripe test keys pulled from Doppler) stayed gitignored
  throughout and was removed after verification; nothing was committed.
- Shared resources touched: the pre-existing `deepfake-final-redis` container (read/write only for
  this process's own job-queue connection, no scan jobs created) — left running as found. The
  pre-existing `issue80-postgres` container (another worktree's) was never touched.
- No production/`prd` Doppler config, GCP project, or Supabase database was touched.
