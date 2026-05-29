from __future__ import annotations

import base64
from io import BytesIO

import pytest
from PIL import Image

from deepfake_grid_analyzer.contracts import (
    AudioAnalysisResponse,
    BatchAnalysisResponse,
    ValidationError,
    parse_audio_request,
    parse_batch_request,
)


def _encode_image(color: str) -> str:
    buffer = BytesIO()
    Image.new("RGB", (32, 32), color=color).save(buffer, format="PNG")
    return base64.b64encode(buffer.getvalue()).decode("ascii")


def _make_request(*, frame_numbers: list[int] | None = None) -> dict[str, object]:
    numbers = frame_numbers or [1, 2]
    return {
        "request_id": "req_test_001",
        "uid": "uid_123",
        "video_total_seconds": 180,
        "batch_index": 1,
        "batch_start_frame": numbers[0],
        "batch_end_frame": numbers[-1],
        "is_final_batch": False,
        "frame_count": len(numbers),
        "frames": [
            {
                "frame_number": number,
                "timestamp_ms": (number - 1) * 1000,
                "content_type": "image/png",
                "image_base64": _encode_image("white"),
            }
            for number in numbers
        ],
    }


def test_parse_batch_request_accepts_valid_payload() -> None:
    request = parse_batch_request(_make_request())

    assert request.uid == "uid_123"
    assert request.frame_count == 2
    assert request.frames[0].frame_number == 1
    assert request.frames[0].image_bytes


def test_parse_batch_request_accepts_binary_frame_parts() -> None:
    payload = _make_request(frame_numbers=[61, 62])
    for index, frame in enumerate(payload["frames"]):
        frame.pop("image_base64")
        frame.pop("content_type")
        frame["field_name"] = f"frame_{index}"

    request = parse_batch_request(
        payload,
        frame_bytes_by_field={
            "frame_0": base64.b64decode(_encode_image("white")),
            "frame_1": base64.b64decode(_encode_image("black")),
        },
        frame_content_types_by_field={"frame_0": "image/png", "frame_1": "image/png"},
    )

    assert request.batch_start_frame == 61
    assert request.frames[0].frame_number == 61
    assert request.frames[0].content_type == "image/png"
    assert request.frames[0].field_name == "frame_0"


def test_parse_batch_request_rejects_non_contiguous_frame_numbers() -> None:
    payload = _make_request(frame_numbers=[1, 3])

    with pytest.raises(ValidationError, match="continuous global frame numbers"):
        parse_batch_request(payload)


def test_parse_batch_request_rejects_missing_binary_frame_part() -> None:
    payload = _make_request()
    for index, frame in enumerate(payload["frames"]):
        frame.pop("image_base64")
        frame["field_name"] = f"frame_{index}"

    with pytest.raises(ValidationError, match="missing multipart frame part"):
        parse_batch_request(payload, frame_bytes_by_field={"frame_0": b"bytes"})


def test_parse_batch_request_rejects_extra_binary_frame_part() -> None:
    payload = _make_request(frame_numbers=[1])
    payload["frames"][0].pop("image_base64")
    payload["frames"][0]["field_name"] = "frame_0"

    with pytest.raises(ValidationError, match="match metadata field_name values exactly"):
        parse_batch_request(payload, frame_bytes_by_field={"frame_0": b"bytes", "frame_1": b"bytes"})


def test_parse_batch_request_rejects_frame_count_mismatch_for_binary_parts() -> None:
    payload = _make_request(frame_numbers=[1, 2])
    payload["frame_count"] = 3
    for index, frame in enumerate(payload["frames"]):
        frame.pop("image_base64")
        frame["field_name"] = f"frame_{index}"

    with pytest.raises(ValidationError, match="frame_count must match"):
        parse_batch_request(payload, frame_bytes_by_field={"frame_0": b"bytes", "frame_1": b"bytes"})


def test_response_serializes_to_compact_json() -> None:
    response = BatchAnalysisResponse(
        request_id="req_test_001",
        uid="uid_123",
        batch_index=1,
        batch_verdict="authentic",
        confidence=92,
        suspicious_frame_numbers=tuple(),
    )

    assert response.to_json() == (
        '{"request_id":"req_test_001","uid":"uid_123","batch_index":1,'
        '"batch_verdict":"authentic","confidence":92,"suspicious_frame_numbers":[],"status":"ok"}'
    )


def test_parse_audio_request_accepts_valid_payload() -> None:
    payload = {
        "request_id": "req_audio_001",
        "video_uuid": "video_123",
        "audio_base64": base64.b64encode(b"audio").decode("ascii"),
        "mime_type": "audio/webm",
        "duration_seconds": 4.2,
    }

    request = parse_audio_request(payload)

    assert request.video_uuid == "video_123"
    assert request.audio_bytes == b"audio"
    assert request.duration_seconds == 4.2


def test_audio_response_serializes_to_dict() -> None:
    response = AudioAnalysisResponse(
        request_id="req_audio_002",
        video_uuid="video_456",
        verdict="unknown",
        confidence=44,
        notes="inconclusive",
    )

    assert response.to_dict()["verdict"] == "unknown"
