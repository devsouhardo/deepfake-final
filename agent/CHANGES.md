# Agent Changes

This document summarizes the recent agent-only upgrades.

## Binary Frame Transport

`POST /v1/analyze/batch` supported multipart binary frame uploads. The route was removed in
#118 once its only two callers (the CLI harness and the extension's agent-only mode) were gone;
`POST /v1/analyze/audio` still accepts multipart. Kept here as history.

Preferred request format:

```http
Content-Type: multipart/form-data
```

Multipart parts:

- `metadata`: JSON batch metadata.
- One binary image part per frame.
- Each `metadata.frames[].field_name` must match exactly one binary part name.

Example metadata:

```json
{
  "request_id": "req_123",
  "uid": "video_001",
  "video_total_seconds": 120,
  "batch_index": 1,
  "batch_start_frame": 1,
  "batch_end_frame": 20,
  "is_final_batch": false,
  "frame_count": 20,
  "frames": [
    {
      "frame_number": 1,
      "timestamp_ms": 0,
      "field_name": "frame_1",
      "content_type": "image/jpeg"
    }
  ]
}
```

Legacy `application/json` requests with `image_base64` are still supported for migration compatibility.

## In-Memory Visual Pipeline

Previous flow:

```text
base64 JSON -> decode -> temp JPEG files -> JPEG grids -> Gemini
```

Current flow:

```text
binary frame bytes -> RAM image decode -> RAM PNG grids -> Gemini
```

Visual batch analysis no longer writes temporary JPEG frame files. Debug grid export is still available and now writes:

```text
grid_001.png
grid_manifest.json
```

## Grid Quality And Frame Labels

The default contact sheet remains:

```text
5 columns x 4 rows = 20 frames per grid
```

Changes:

- Grids are generated as lossless PNG bytes.
- Gemini receives grids as `image/png`.
- Grid labels use the actual request frame numbers.
- Partial final grids are supported.

## Frame Bounds

Gemini now receives actual visible frame bounds, not only `1..N`.

Example:

```text
Valid frame indices are 61 to 80 only.
```

The parser validates suspicious frame numbers against those bounds. If a batch contains frames `61..80`, a model response referencing frame `1` or `81` is rejected and repaired.

## Local Channel Test Harness

A new diagnostic CLI command exercises the production multipart flow using local channel videos.

Start the agent:

```bash
cd agent
uv sync
deepfake-agent serve --host 127.0.0.1 --port 8002
```

Run a local video through the multipart frame path:

```bash
deepfake-agent test-channel ./channels/Unbox-Therapy \
  --video V9 \
  --agent-url http://127.0.0.1:8002
```

Run a local video at 4 fps for the full duration:

```bash
deepfake-agent test-channel ./channels/Unbox-Therapy \
  --video V9 \
  --fps 4 \
  --agent-url http://127.0.0.1:8002
```

Run every video in a channel:

```bash
deepfake-agent test-channel ./channels/Unbox-Therapy \
  --all \
  --agent-url http://127.0.0.1:8002
```

Run every video in a channel at 4 fps:

```bash
deepfake-agent test-channel ./channels/Unbox-Therapy \
  --all \
  --fps 4 \
  --agent-url http://127.0.0.1:8002
```

Optional report and extracted-frame output:

```bash
deepfake-agent test-channel ./channels/Unbox-Therapy \
  --video V9 \
  --output ./artifacts/channel-tests/unbox-v9.jsonl \
  --save-frame-dir ./artifacts/channel-tests/frames
```

Sampling policy:

```text
test-channel (default): first 5 seconds at 4 fps, then 1 fps
test-channel --fps 4: full video at 4 fps
batch size: 20 frames
```

This command requires `ffmpeg` and `ffprobe` on `PATH`.

## Unchanged Behavior

- Audio analysis remains JSON/base64.
- The agent response contract remains JSON.
- The agent still returns batch-level verdicts only.
- No Git remote operations are required for these changes.

## Verification

The updated agent test suite passed locally:

```text
42 passed
```
