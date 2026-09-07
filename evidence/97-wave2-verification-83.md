# #97 wave-2 verification — #83 (scan_id binding, backend half only)

Run 2026-09-08, by an Orca-dispatched Claude worker (run `run_3a3c305bbb4d`, task
`task_41db335be084`), against production.

## Item 1 — migration 012 applied + PRODUCTION_READINESS_PLAN.md updated: CONFIRMED

Independently re-confirmed (not trusted blindly from evidence/97-wave1-verification-92.md):
`schema_migrations` has `version='012'`, `user_video_checks.scan_id` exists as nullable text,
both supporting indexes present. All 34 production rows currently have `scan_id IS NULL` (no
extension build sends one yet — #98). Added a factual follow-up paragraph to
`PRODUCTION_READINESS_PLAN.md` in the file's existing style (see commit diff) — this is the one
docs file this worker was permitted to edit directly.

## Item 2 — NULL fallback still resolves correctly post-migration: CONFIRMED, fresh proof point

Ran one full real scan against production (`check/start` with no `scan_id` → history row 552 →
`frames` upload with `enqueue: true`, a `scan_id` in the frames body → job completes, one real
Gemini call). Confirmed at the DB level: the completed job's `history_item.id` = 552, the exact
row `check/start` created, and that row's own `scan_id` is `NULL` (never received one) — meaning
`find_latest_session`'s first (exact-scan_id) query necessarily missed and fell through to the
`started_at DESC` fallback, which is the specific behavior item 2 asks to confirm. Not a
coincidental match — traced at the query level.

**Incidental finding (not a #83 defect)**: the worker's first test attempt used a malformed PNG;
the agent correctly rejected it, Pub/Sub redelivered a few times, and it dead-lettered on its
own, correctly flipping that session to `failed` via the existing failure-sync path. No manual
cleanup, no cost — a nice confirmation that #88's failure path behaves sanely under bad input,
found for free while doing #83's work.

## Item 3 — deferred to #98: correctly not attempted

Confirmed the reordering gap is real and unclosable from the client side today (frames endpoint
requires `scan_id`, `check/start` doesn't populate one, no extension build sends one at either
call). Per the followup comment's own text, not forced or faked.

## Not verified / left for others

- The `migrations/run.py` runner itself remains unusable against the pooled prod `DATABASE_URL`
  until #100 lands — this used direct `asyncpg` calls with `statement_cache_size=0`, matching
  #92's workaround, not the checked-in tool.
- Production `odin-backend` was not redeployed or otherwise touched — read-only DB checks plus
  existing live endpoints only.
