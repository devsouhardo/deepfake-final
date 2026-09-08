from __future__ import annotations

from typing import Any

from .config import Settings
from .contracts import BatchAnalysisRequest, ValidationError, parse_batch_request
from .gcs_io import GCSDownloadError, download_frames_parallel


def parse_s3_batch_request(payload: Any, settings: Settings) -> BatchAnalysisRequest:
    if not isinstance(payload, dict):
        raise ValidationError("request payload must be a JSON object")
    frames_raw = payload.get("frames")
    if not isinstance(frames_raw, list) or not frames_raw:
        raise ValidationError("frames must be a non-empty array")

    validated_frames: list[dict[str, Any]] = []
    for index, raw_frame in enumerate(frames_raw):
        if not isinstance(raw_frame, dict):
            raise ValidationError(f"frames[{index}] must be an object")
        for field in ("frame_number", "timestamp_ms", "object_key"):
            if field not in raw_frame:
                raise ValidationError(f"frames[{index}] missing {field}")
        validated_frames.append(raw_frame)

    try:
        resolved_frames = download_frames_parallel(validated_frames, settings)
    except GCSDownloadError as exc:
        raise ValidationError(str(exc)) from exc

    merged: dict[str, Any] = {k: v for k, v in payload.items() if k != "frames"}
    merged["frames"] = resolved_frames
    return parse_batch_request(merged)
