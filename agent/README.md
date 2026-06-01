# Deepfake Batch Agent Contract

> Stateless HTTP service for video batch verification. Receives raw frames, builds a contact sheet, calls Gemini, returns a verdict with confidence.

**Quick Facts:**
- Raw frames only (no prebuilt grids)
- Continuous, global frame numbering
- JSON request/response contract
- Batch-level analysis (backend owns uid-level finalization)
- Python 3.11+ HTTP service w/ Gemini integration

---

## Table of Contents

- [Quick Start](#quick-start)
- [Architecture](#architecture)
- [End-to-End Flow](#end-to-end-flow)
- [Agent Interface & Contracts](#agent-interface--contracts)
  - [Request Format](#request-contract)
  - [Response Format](#agent-response-contract)
- [JSON Validation Rules](#json-validation-rules)
- [Batch Lifecycle](#batch-lifecycle)
- [Visual Frame Policy](#visual-frame-policy)
- [Team Handoff Guide](#team-handoff-guide)
- [Testing & CI](#testing--ci)
- [Implementation Notes](#implementation-notes)
- [Example Responses](#example-responses)

---

## Quick Start

This document covers the `agent` module in the monorepo.

If you are at repository root, use the root wrapper scripts in `scripts/`.
If you are inside `agent/`, use the local scripts shown below.

### Prerequisites

- **Python 3.11+**
- **GEMINI_API_KEY** (required; get from [Google AI Studio](https://aistudio.google.com))

### Setup

```bash
cd agent
uv sync
cp .env.example .env
# Edit .env and set GEMINI_API_KEY
```

### Run the Service

```bash
# Start HTTP server on localhost:8080 (default) or set AGENT_PORT=8002
deepfake-agent serve

# Or specify custom host/port:
deepfake-agent serve --host 127.0.0.1 --port 8002
```

### Test It

```bash
# Analyze a single batch from file
deepfake-agent analyze --input request.json

# Or from stdin
cat request.json | deepfake-agent analyze

# Analyze local images directly (files and/or folders)
deepfake-agent analyze-images ./frames
deepfake-agent analyze-images ./frame1.jpg ./frame2.png --uid demo_video_001

# Optionally save generated contact sheets + manifest for inspection
deepfake-agent analyze-images ./frames --save-grid-dir ./artifacts/manual_grids

# Exercise the production multipart frame flow with a local channel video.
# Requires a running agent service and ffmpeg/ffprobe on PATH.
# Note: test-channel uses 4 fps for first 5 s then 1 fps (CLI tool sampling schedule).
deepfake-agent serve --host 127.0.0.1 --port 8002
deepfake-agent test-channel ./channels/Unbox-Therapy --video V9 --agent-url http://127.0.0.1:8002

# Diagnostic variant: sample the whole video at 4 fps
deepfake-agent test-channel-4fps ./channels/Unbox-Therapy --video V9 --agent-url http://127.0.0.1:8002

# Run every video in a channel with normal sampling
deepfake-agent test-channel-all ./channels/Unbox-Therapy --agent-url http://127.0.0.1:8002

# Run every video in a channel at full-video 4 fps
deepfake-agent test-channel-all-4fps ./channels/Unbox-Therapy --agent-url http://127.0.0.1:8002

# Optionally write batch responses as JSONL and keep extracted test frames
deepfake-agent test-channel ./channels/Unbox-Therapy --video V9 \
  --output ./artifacts/channel-tests/unbox-v9.jsonl \
  --save-frame-dir ./artifacts/channel-tests/frames
```

### Environment Variables

Copy `.env.example` to `.env` and update:

```bash
GEMINI_API_KEY=your_key_here                        # REQUIRED
GEMINI_MODEL=gemini-3.1-flash-lite-preview          # default
GEMINI_FALLBACK_MODEL=gemini-3-flash-preview        # fallback
REQUEST_TIMEOUT_SECONDS=90                          # timeout per request
AGENT_PORT=8080                                     # default port
```

---

## Architecture

```
Browser Extension (YouTube)
  → captures frames at constant 4 fps (270×480 JPEG), 20-frame batches

Backend API
  → checks check_first cache; on miss stores frames in S3, enqueues Redis jobs

Agent Service  (this service)
  → receives batch of raw frames via multipart/form-data
  → builds 5×4 contact sheet (PNG, in RAM, never written to disk)
  → calls Gemini API
  → returns { batch_verdict, confidence, suspicious_frame_numbers }

Backend API
  → aggregates batch results, writes final verdict to check_first table
  → extension polls GET /v1/jobs/{id} → shows verdict overlay
```

### Roles & Responsibilities

#### Extension

| What | How |
|------|-----|
| Capture frames | Constant 4 fps, 270×480 JPEG |
| Batch & flush | 20 frames per batch; flush final partial batch |
| Numbering | Continuous 1-based global frame numbers across video |

#### Backend

| What | How |
|------|-----|
| Cache check | Lookup check_first for uid; return immediately on hit |
| Frame storage | Upload frames to Supabase S3 |
| Job dispatch | Enqueue Redis jobs; call agent for each batch |
| Finalization | Aggregate batch verdicts; write final result to check_first |

#### Agent (this service)

| What | How |
|------|-----|
| Receive batch | Accept raw frame images with global frame numbers |
| Build grid | Internally create contact sheet (5×4) in RAM |
| Analyze | Check temporal consistency, facial identity, plausibility via Gemini |
| Return verdict | Respond with strict JSON (deepfake/authentic + confidence) |
| No persistence | Never make uid-level or final decisions |

---

## End-to-End Flow

```
1️⃣  Extension captures frames at constant 4 fps, batches 20 at a time
    ↓
2️⃣  Backend checks check_first cache for uid
    ├─ HIT: Return immediately
    └─ MISS: Continue
    ↓
3️⃣  Backend stores batch frames in Supabase S3, enqueues Redis job
    ↓
4️⃣  Backend worker sends batch to Agent Service
    ↓
5️⃣  Agent builds contact sheet (5×4 grid), analyzes with Gemini
    ↓
6️⃣  Agent returns: deepfake | authentic (with confidence)
    ↓
7️⃣  Backend stores result
    ├─ Deepfake: Write to check_first, return to extension
    └─ Authentic: Continue with next batch
    ↓
8️⃣  After all batches: Backend writes final authentic to check_first
    ↓
9️⃣  Extension receives final verdict
```

---

## Agent Interface & Contracts

The agent is exposed as an HTTP service. Visual batches should use multipart binary transport. Legacy JSON/base64 requests remain supported during migration.

**Endpoint:** `POST /v1/analyze/batch`

**Headers:**
```
Content-Type: multipart/form-data; boundary=<boundary>
Accept: application/json
X-Request-Id: <request-id>
```

### Request Contract

Preferred transport is `multipart/form-data`:

- Part `metadata`: JSON object with batch fields and frame metadata.
- One binary part per frame.
- Each `metadata.frames[].field_name` must match exactly one binary frame part name.

```json
{
  "request_id": "req_01J9X7K8V3Q8M8R1D4A5B6C7D8",
  "uid": "youtube:yt_abc123",
  "video_total_seconds": 183,
  "batch_index": 4,
  "batch_start_frame": 61,
  "batch_end_frame": 80,
  "is_final_batch": false,
  "frame_count": 20,
  "frames": [
    {
      "frame_number": 61,
      "timestamp_ms": 15250,
      "field_name": "frame_61",
      "content_type": "image/jpeg"
    },
    {
      "frame_number": 62,
      "timestamp_ms": 15500,
      "field_name": "frame_62",
      "content_type": "image/jpeg"
    }
  ]
}
```

Legacy `application/json` requests are also accepted. In that mode each frame uses `content_type` and `image_base64` instead of `field_name` plus a binary part.

**Field Reference:**

| Field | Type | Required | Rule |
|-------|------|----------|------|
| `request_id` | string | ✅ | Unique request-scoped idempotency key |
| `uid` | string | ✅ | Stable video identifier (e.g. `youtube:{video_id}`) |
| `video_total_seconds` | integer | ✅ | Total duration reported by extension |
| `batch_index` | integer | ✅ | 1-based batch sequence number |
| `batch_start_frame` | integer | ✅ | Global 1-based frame number of first frame |
| `batch_end_frame` | integer | ✅ | Global 1-based frame number of last frame |
| `is_final_batch` | boolean | ✅ | True only for final partial or final full batch |
| `frame_count` | integer | ✅ | Number of frames in batch |
| `frames` | array | ✅ | Ordered list of raw frames |
| `frames[].frame_number` | integer | ✅ | Continuous 1-based frame number (global) |
| `frames[].timestamp_ms` | integer | ✅ | Capture time in milliseconds |
| `frames[].field_name` | string | ✅ multipart | Matching multipart frame part name |
| `frames[].content_type` | string | ❌ multipart / ✅ JSON | MIME type (e.g., `image/jpeg`) |
| `frames[].image_base64` | string | ✅ JSON only | Base64-encoded image bytes for legacy clients |
| `vector_match` | object | ❌ | Optional backend metadata; agent accepts but does not act on it |

**Frame Ordering Rules:**
- Frames sorted by `frame_number` ascending
- Frame numbers never reset between batches
- Batch 1 begins with first sampled frame
- Treat batch as part of larger timeline (not isolated set)

### Agent Response Contract

The agent returns a single JSON object.

```json
{
  "request_id": "req_01J9X7K8V3Q8M8R1D4A5B6C7D8",
  "uid": "youtube:yt_abc123",
  "batch_index": 4,
  "batch_verdict": "deepfake",
  "confidence": 91,
  "suspicious_frame_numbers": [63, 64, 65, 72],
  "status": "ok",
  "model_version": "agent-v1",
  "notes": "Optional debug-only text for logs"
}
```

**Field Reference:**

| Field | Type | Required | Rule |
|-------|------|----------|------|
| `request_id` | string | ✅ | Must echo request id exactly |
| `uid` | string | ✅ | Must echo request uid exactly |
| `batch_index` | integer | ✅ | Must echo batch index exactly |
| `batch_verdict` | string | ✅ | Either `deepfake` or `authentic` |
| `confidence` | integer | ✅ | 0–100 confidence score |
| `suspicious_frame_numbers` | array | ✅ | Sorted, unique, global frame numbers |
| `status` | string | ✅ | `ok` for success; `error` for agent failure |
| `model_version` | string | ❌ | Traceability field (e.g., `gemini-v1`) |
| `notes` | string | ❌ | Debug-only text; backend ignores for decisions |

**Verdict Semantics:**

- **`deepfake`** → Current batch contains forensic evidence of manipulation
- **`authentic`** → Current batch does not contain evidence of manipulation
- **`confidence`** → Agent's confidence in verdict (batch-level, not video-level)
- **`suspicious_frame_numbers`** → Global frame numbers (empty array if authentic)

---

## JSON Validation Rules

The backend should validate the response before acting on it:

- ✅ Response is valid JSON
- ✅ Echo fields (`request_id`, `uid`, `batch_index`) match request
- ✅ `batch_verdict` is `deepfake` or `authentic`
- ✅ `confidence` is integer 0–100
- ✅ `suspicious_frame_numbers` sorted, unique, ascending
- ✅ Frame numbers within batch range
- ✅ Extra fields logged but don't affect verdict

---

## Batch Lifecycle

### 1️⃣ Cache Hit Path
```
Final verdict exists in check_first for uid → Return immediately; agent not called
```

### 2️⃣ Agent Deepfake Path
```
No cache hit → Forward batch to agent → Agent returns deepfake
→ Write result to check_first → Return to extension
```

### 3️⃣ Agent Authentic Path
```
No cache hit → Forward batch to agent → Agent returns authentic
→ Store as transient → Continue with next batch
```

### 4️⃣ Final Promotion Path
```
All batches processed + no deepfakes found
→ Write final authentic to check_first → Return to extension
```

---

## Visual Frame Policy

Treat the batch as a **timeline**, not a collage:

- ✅ Keep original frame geometry
- ✅ Do not crop content
- ✅ Preserve full frame in internal grids
- ✅ Preserve supplied frame order exactly
- ✅ Build internal grids in RAM as lossless PNG
- ✅ Prefer temporal evidence over single-frame semantics

---

## Team Handoff Guide

### For The Extension Team

- Send `uid`, `video_total_seconds`, and continuous frame batches
- Preserve 1-based global frame numbering
- Use 20-frame batches; flush final partial batch
- Do not attempt verdict logic in client

### For The Backend Team

- Treat uid-level verdict storage (`check_first`) as authoritative
- Treat agent as batch-level analysis service only
- Reject malformed responses (don't guess)
- Persist metadata for replay and audit

### For The Agent Team

- Accept multipart/form-data; legacy JSON/base64 also supported
- Expect raw frame payloads with continuous numbering
- Return JSON only
- Keep output small, deterministic, machine-parseable
- Separate batch verdict from video-level finalization

---

## Testing & CI

GitHub Actions runs the test suite on both Linux and Windows across Python 3.11+ using [../.github/workflows/tests.yml](../.github/workflows/tests.yml).

Run tests locally:
```bash
pytest -v
```

---

## Implementation Notes

1. **Stateless HTTP service** – No session state; idempotent on request_id
2. **Schema validation at API boundary** – Reject invalid requests early
3. **Single internal interface** – Keep model logic behind one abstraction
4. **Response serializer owns output shape** – Single source of truth
5. **Observability first** – Log `uid`, `request_id`, `batch_index` always
6. **Separate debug from contract** – Store reasoning in `notes`, not verdict fields
7. **Rich test fixtures** – Cache-hit, authentic-batch, deepfake-batch scenarios

---

## Example Responses

### Authentic Verdict

```json
{
  "request_id": "req_01J9X7K8V3Q8M8R1D4A5B6C7D8",
  "uid": "youtube:yt_abc123",
  "batch_index": 4,
  "batch_verdict": "authentic",
  "confidence": 78,
  "suspicious_frame_numbers": [],
  "status": "ok"
}
```

### Deepfake Verdict

```json
{
  "request_id": "req_01J9X7K8V3Q8M8R1D4A5B6C7D8",
  "uid": "youtube:yt_abc123",
  "batch_index": 4,
  "batch_verdict": "deepfake",
  "confidence": 93,
  "suspicious_frame_numbers": [63, 64, 65, 72],
  "status": "ok"
}
```
