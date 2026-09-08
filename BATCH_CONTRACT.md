# Batch Analysis Contract

Canonical contract for frame-batch analysis across the Chrome extension background modules, backend orchestrator (`redis_store`), and agent (`contracts.parse_batch_request`).

## Transport surfaces

| Producer | Consumer | Transport |
|----------|----------|-----------|
| Extension (`agent-client.ts` → `buildAgentBatchFormData`) | Agent `/v1/analyze/batch` | `multipart/form-data` (`metadata` JSON + `frame_N` blobs) |
| Extension (`backend-client.ts` → `postFrameBatchThroughBackend`) | Backend `/v1/videos/{id}/frames` | JSON (`sequence_id`, `image_base64`, …) |
| Backend (`_build_agent_gcs_payload`) | Agent `/v1/analyze/batch/s3` | JSON (`frame_number`, `object_key`, …) |

All three converge on the same logical batch schema before the agent runs Gemini analysis.

## Top-level batch fields

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `request_id` | string | yes | Correlation id, e.g. `{scan_id}:batch:{batch_index}` or `{scan_id}:job:{job_id}` |
| `uid` | string | yes | Stable video identity, e.g. `youtube:{video_id}` |
| `video_total_seconds` | int (≥1) | yes | Full video duration |
| `batch_index` | int (≥0) | yes | Batch sequence within a scan. Schema allows 0-based (`ge=0`); the Chrome extension sends **1-based** values starting at `1`. |
| `batch_start_frame` | int (≥1) | yes | Global frame number of first frame in this batch |
| `batch_end_frame` | int (≥batch_start) | yes | Global frame number of last frame in this batch |
| `is_final_batch` | bool | yes | `true` when this is the last batch for the scan |
| `frame_count` | int (≥1) | yes | Number of frames; must equal `len(frames)` |
| `frames` | array | yes | Per-frame metadata (see below) |

## Per-frame fields

| Field | Type | Extension upload | Backend GCS job | Agent parse |
|-------|------|------------------|----------------|-------------|
| Global frame index | `frame_number` (int) | maps from `sequence_id` | maps from `sequence_id` | `frame_number` |
| Timestamp | `timestamp_ms` (int) | `round(timestamp_seconds * 1000)` | `round(timestamp_seconds * 1000)` | `timestamp_ms` |
| Image (multipart) | `field_name` + blob | `frame_{sequence_id}` | — | `field_name` |
| Image (inline) | `image_base64` | via extension→backend JSON | — | `image_base64` |
| Image (GCS) | `object_key` | — | from upload manifest | `object_key` |
| MIME | `content_type` | `mime_type` | `mime_type` | `content_type` |

### `sequence_id` vs `frame_number`

- **Extension and backend storage** use `sequence_id` (1-based global frame index within the video scan).
- **Agent contract** uses `frame_number` for the same value.
- Producers must map `sequence_id → frame_number` when building agent payloads.
- Frames must be **contiguous** from `batch_start_frame` through `batch_end_frame` with no gaps.

## Agent response (batch result)

| Field | Type | Description |
|-------|------|-------------|
| `request_id` | string | Echo of request |
| `uid` | string | Echo of request |
| `batch_index` | int | Echo of request |
| `batch_verdict` | `"deepfake"` \| `"authentic"` | Per-batch visual verdict |
| `confidence` | int (0–100) | Model confidence |
| `suspicious_frame_numbers` | int[] | Subset of `frame_number` values flagged in this batch |
| `status` | string | `"ok"` on success |

## Verdict source of truth (production)

When `VITE_BACKEND_BASE` is set (backend orchestrator enabled):

1. Extension uploads frames to the backend; the worker enqueues agent jobs.
2. After each batch completes, the service worker fetches `GET /v1/check-first/{video_uuid}`.
3. **Badge and aggregate trust state** come from the Postgres `check_first` record (`checkFirstToVerifyResult`), not the extension’s local `videoAgentAnalysisState` rollup.
4. **Per-batch seekbar markers** still use the latest agent batch response for frame-level detail; when `check_first` reports full authentic coverage, all frames in the batch are marked authentic.

Local `videoAgentAnalysisState` rollup remains for **agent-only dev mode** (`VITE_BACKEND_BASE` empty).

## References

- Extension (agent-only dev): `extension/src/background/agent-client.ts` — `buildAgentBatchFormData`
- Extension (orchestrator): `extension/src/background/backend-client.ts` — `postFrameBatchThroughBackend`
- Extension (batch handler): `extension/src/background/check-first-sync.ts` — `handleVideoFramesBatch`
- Backend: `backend/src/deepfake_backend/redis_store.py` — `_build_agent_gcs_payload`
- Agent: `agent/src/deepfake_grid_analyzer/contracts.py` — `parse_batch_request`
