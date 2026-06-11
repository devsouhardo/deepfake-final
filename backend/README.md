# Deepfake orchestrator backend

Receives frame batches from clients, stores images in **Supabase Storage (S3-compatible)**, enqueues analysis jobs in **Redis**, and runs workers that call the Python **agent** `/v1/analyze/batch/s3` under global Gemini-style quotas (RPM / TPM / RPD).

## Run

```bash
cd backend
uv sync
cp .env.example .env
# Start Redis locally, configure .env, then:
uv run deepfake-backend
```

Workers start in-process with the API (configurable via `WORKER_CONCURRENCY`).

## Environment

See [.env.example](.env.example).

## API

- `GET /healthz`
- `POST /v1/check/start` — begin a user check session; prepares `check_first` and records user video check (requires auth + user DB + `check_first`)
- `POST /v1/videos/{video_id}/frames` — upload a batch of frames (base64 or raw bytes + JSON metadata); jobs enqueue inline when `enqueue=true`
- `POST /v1/videos/{video_id}/audio` — upload audio clip; forwards synchronously to agent `/v1/analyze/audio` and updates `check_first` audio fields
- `GET /v1/jobs/{job_id}` — job status and agent result when complete
- `GET /v1/jobs/{job_id}/stream` — SSE stream of job status until terminal state (`completed`, `failed`, or `rate_limited`)
- `GET /v1/check-first/{video_uuid}` — global verification state (e.g. `youtube:VIDEO_ID`)
- `GET /v1/check-first?url=...` — same lookup by canonical video URL
- `GET /billing/return/success` — Stripe checkout success page (close tab, return to extension)
- `GET /billing/return/cancel` — Stripe checkout canceled
- `GET /billing/return/portal` — Stripe customer portal return
- `GET /v1/me/checks` — user check history (requires auth when `USER_DB_ENABLED=true`)
- `GET /v1/me/account` — user account status (requires auth when `USER_DB_ENABLED=true`)
- `POST /v1/billing/checkout-session` — create Stripe Checkout URL
- `POST /v1/billing/portal-session` — create Stripe Customer Portal URL
- `POST /v1/webhooks/stripe` — Stripe webhook handler (signature-verified; checkout, subscription, invoice events)

## Supabase Postgres (`check_first`)

Global per-video verification is stored in **`public.check_first`** (not user-specific).

1. In Supabase Dashboard → **SQL Editor**, run [`migrations/001_check_first.sql`](migrations/001_check_first.sql).
2. Copy your **Session pooler** connection URI (port `5432`) from Project Settings → Database.
3. Set in `.env`:

```env
DATABASE_URL=postgresql://postgres.[ref]:[password]@....pooler.supabase.com:5432/postgres
CHECK_FIRST_ENABLED=true
```

If you use the **Transaction pooler** (port `6543`), also set `DATABASE_USE_TRANSACTION_POOLER=true`.

Workers update `check_first` after each batch job completes or fails. The Chrome extension reads via `GET /v1/check-first/...` when `VITE_BACKEND_BASE` is set.

### History thumbnails

1. Create a **`thumbnails`** bucket in Supabase Storage and enable **public read** on that bucket only (keep `frames` private).
2. Run [`migrations/007_check_first_thumbnail.sql`](migrations/007_check_first_thumbnail.sql) after prior migrations.
3. Set `SUPABASE_S3_THUMBNAILS_BUCKET=thumbnails` in `.env`.

On the first frame batch of a scan (`batch_start_frame == 1`), the backend stores the first captured frame in the thumbnails bucket and records its key on `check_first`. History API responses include a public `thumbnail_url`.

Set `CHECK_FIRST_ENABLED=false` to run without Postgres (Redis-only mode).
