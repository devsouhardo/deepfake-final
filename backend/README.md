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
- `POST /v1/videos/{video_id}/frames` — upload a batch of frames (base64 or raw bytes + JSON metadata)
- `POST /v1/videos/{video_id}/analyze` — enqueue one agent job per stored batch (from prior frame uploads)
- `GET /v1/jobs/{job_id}` — job status and agent result when complete
- `GET /v1/videos/{video_id}/results?scan_id=...` — aggregate progress for a scan
