from __future__ import annotations

import base64
import json
from dataclasses import dataclass
from typing import Any, Mapping


class ValidationError(ValueError):
    pass


@dataclass(frozen=True, slots=True)
class FramePayload:
    frame_number: int
    timestamp_ms: int
    content_type: str
    image_bytes: bytes
    field_name: str | None = None


@dataclass(frozen=True, slots=True)
class VectorMatchInfo:
    enabled: bool
    match_found: bool
    matched_verdict: str | None
    matched_uid: str | None


@dataclass(frozen=True, slots=True)
class BatchAnalysisRequest:
    request_id: str
    uid: str
    video_total_seconds: int
    batch_index: int
    batch_start_frame: int
    batch_end_frame: int
    is_final_batch: bool
    frame_count: int
    frames: tuple[FramePayload, ...]
    vector_match: VectorMatchInfo | None = None


@dataclass(frozen=True, slots=True)
class BatchAnalysisResponse:
    request_id: str
    uid: str
    batch_index: int
    batch_verdict: str
    confidence: int
    suspicious_frame_numbers: tuple[int, ...]
    status: str = "ok"
    model_version: str | None = None
    notes: str | None = None

    def to_dict(self) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "request_id": self.request_id,
            "uid": self.uid,
            "batch_index": self.batch_index,
            "batch_verdict": self.batch_verdict,
            "confidence": self.confidence,
            "suspicious_frame_numbers": list(self.suspicious_frame_numbers),
            "status": self.status,
        }
        if self.model_version is not None:
            payload["model_version"] = self.model_version
        if self.notes is not None:
            payload["notes"] = self.notes
        return payload

    def to_json(self) -> str:
        return json.dumps(self.to_dict(), ensure_ascii=False, separators=(",", ":"))


@dataclass(frozen=True, slots=True)
class AudioAnalysisRequest:
    request_id: str
    video_uuid: str
    audio_bytes: bytes
    mime_type: str
    duration_seconds: float | None = None


@dataclass(frozen=True, slots=True)
class AudioAnalysisResponse:
    request_id: str
    video_uuid: str
    verdict: str
    confidence: int | None = None
    notes: str | None = None
    model_version: str | None = None
    status: str = "ok"

    def to_dict(self) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "request_id": self.request_id,
            "video_uuid": self.video_uuid,
            "verdict": self.verdict,
            "status": self.status,
        }
        if self.confidence is not None:
            payload["confidence"] = self.confidence
        if self.notes is not None:
            payload["notes"] = self.notes
        if self.model_version is not None:
            payload["model_version"] = self.model_version
        return payload


def _require_mapping(data: Any, field: str) -> Mapping[str, Any]:
    if not isinstance(data, Mapping):
        raise ValidationError(f"{field} must be an object")
    return data


def _require_str(data: Mapping[str, Any], field: str) -> str:
    value = data.get(field)
    if not isinstance(value, str) or not value.strip():
        raise ValidationError(f"{field} must be a non-empty string")
    return value.strip()


def _require_int(data: Mapping[str, Any], field: str, *, min_value: int | None = None) -> int:
    value = data.get(field)
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValidationError(f"{field} must be an integer")
    if min_value is not None and value < min_value:
        raise ValidationError(f"{field} must be >= {min_value}")
    return value


def _require_bool(data: Mapping[str, Any], field: str) -> bool:
    value = data.get(field)
    if not isinstance(value, bool):
        raise ValidationError(f"{field} must be a boolean")
    return value


def _decode_base64(value: str, *, field: str) -> bytes:
    try:
        return base64.b64decode(value.encode("ascii"), validate=True)
    except Exception as exc:  # pragma: no cover - base64 decoder error text varies
        raise ValidationError(f"{field} must be valid base64") from exc


def parse_batch_request(
    payload: Any,
    *,
    frame_bytes_by_field: Mapping[str, bytes] | None = None,
    frame_content_types_by_field: Mapping[str, str] | None = None,
) -> BatchAnalysisRequest:
    data = _require_mapping(payload, "request payload")

    request_id = _require_str(data, "request_id")
    uid = _require_str(data, "uid")
    video_total_seconds = _require_int(data, "video_total_seconds", min_value=1)
    batch_index = _require_int(data, "batch_index", min_value=0)
    batch_start_frame = _require_int(data, "batch_start_frame", min_value=1)
    batch_end_frame = _require_int(data, "batch_end_frame", min_value=batch_start_frame)
    is_final_batch = _require_bool(data, "is_final_batch")
    frame_count = _require_int(data, "frame_count", min_value=1)

    raw_frames = data.get("frames")
    if not isinstance(raw_frames, list) or not raw_frames:
        raise ValidationError("frames must be a non-empty array")

    frames: list[FramePayload] = []
    referenced_field_names: set[str] = set()
    expected_frame_number = batch_start_frame
    for index, raw_frame in enumerate(raw_frames):
        frame_data = _require_mapping(raw_frame, f"frames[{index}]")
        frame_number = _require_int(frame_data, "frame_number", min_value=1)
        timestamp_ms = _require_int(frame_data, "timestamp_ms", min_value=0)

        field_name: str | None = None
        if frame_bytes_by_field is None:
            content_type = _require_str(frame_data, "content_type")
            image_base64 = _require_str(frame_data, "image_base64")
            image_bytes = _decode_base64(image_base64, field="image_base64")
        else:
            field_name = _require_str(frame_data, "field_name")
            if field_name in referenced_field_names:
                raise ValidationError("frames must not reference the same field_name more than once")
            referenced_field_names.add(field_name)

            if field_name not in frame_bytes_by_field:
                raise ValidationError(f"missing multipart frame part: {field_name}")
            image_bytes = frame_bytes_by_field[field_name]
            if not image_bytes:
                raise ValidationError(f"multipart frame part is empty: {field_name}")

            raw_content_type = frame_data.get("content_type")
            if raw_content_type is not None:
                if not isinstance(raw_content_type, str) or not raw_content_type.strip():
                    raise ValidationError("content_type must be a non-empty string when provided")
                content_type = raw_content_type.strip()
            else:
                content_type = (frame_content_types_by_field or {}).get(field_name, "application/octet-stream")

        if frame_number != expected_frame_number:
            raise ValidationError("frames must use continuous global frame numbers")

        frames.append(
            FramePayload(
                frame_number=frame_number,
                timestamp_ms=timestamp_ms,
                content_type=content_type,
                image_bytes=image_bytes,
                field_name=field_name,
            )
        )
        expected_frame_number += 1

    if frame_bytes_by_field is not None and set(frame_bytes_by_field) != referenced_field_names:
        raise ValidationError("multipart frame parts must match metadata field_name values exactly")

    if len(frames) != frame_count:
        raise ValidationError("frame_count must match the number of frames")
    if frames[0].frame_number != batch_start_frame:
        raise ValidationError("batch_start_frame must match the first frame number")
    if frames[-1].frame_number != batch_end_frame:
        raise ValidationError("batch_end_frame must match the last frame number")

    vector_match_value = data.get("vector_match")
    vector_match: VectorMatchInfo | None = None
    if vector_match_value is not None:
        vector_match_data = _require_mapping(vector_match_value, "vector_match")
        enabled = _require_bool(vector_match_data, "enabled")
        match_found = _require_bool(vector_match_data, "match_found")
        matched_verdict = vector_match_data.get("matched_verdict")
        if matched_verdict is not None and matched_verdict not in {"deepfake", "authentic"}:
            raise ValidationError("matched_verdict must be deepfake, authentic, or null")
        matched_uid = vector_match_data.get("matched_uid")
        if matched_uid is not None and (not isinstance(matched_uid, str) or not matched_uid.strip()):
            raise ValidationError("matched_uid must be a non-empty string or null")
        vector_match = VectorMatchInfo(
            enabled=enabled,
            match_found=match_found,
            matched_verdict=matched_verdict,
            matched_uid=matched_uid.strip() if isinstance(matched_uid, str) else None,
        )

    return BatchAnalysisRequest(
        request_id=request_id,
        uid=uid,
        video_total_seconds=video_total_seconds,
        batch_index=batch_index,
        batch_start_frame=batch_start_frame,
        batch_end_frame=batch_end_frame,
        is_final_batch=is_final_batch,
        frame_count=frame_count,
        frames=tuple(frames),
        vector_match=vector_match,
    )


def parse_audio_request(payload: Any) -> AudioAnalysisRequest:
    data = _require_mapping(payload, "request payload")
    request_id = _require_str(data, "request_id")
    video_uuid = _require_str(data, "video_uuid")
    audio_base64 = _require_str(data, "audio_base64")
    mime_type = _require_str(data, "mime_type")
    audio_bytes = _decode_base64(audio_base64, field="audio_base64")

    duration_seconds = data.get("duration_seconds")
    if duration_seconds is not None:
        if not isinstance(duration_seconds, (int, float)) or duration_seconds < 0:
            raise ValidationError("duration_seconds must be a non-negative number")
        duration_seconds = float(duration_seconds)

    return AudioAnalysisRequest(
        request_id=request_id,
        video_uuid=video_uuid,
        audio_bytes=audio_bytes,
        mime_type=mime_type,
        duration_seconds=duration_seconds,
    )


def parse_multipart_audio_request(raw_body: bytes, content_type: str) -> AudioAnalysisRequest:
    from email import policy as email_policy
    from email.parser import BytesParser

    message_bytes = (
        f"Content-Type: {content_type}\r\n"
        "MIME-Version: 1.0\r\n"
        "\r\n"
    ).encode("utf-8") + raw_body
    message = BytesParser(policy=email_policy.default).parsebytes(message_bytes)
    if not message.is_multipart():
        raise ValidationError("multipart audio request must contain form-data parts")

    fields: dict[str, str] = {}
    audio_bytes: bytes | None = None
    seen: set[str] = set()

    for part in message.iter_parts():
        name = part.get_param("name", header="content-disposition")
        if not name:
            raise ValidationError("multipart part is missing a form-data name")
        if name in seen:
            raise ValidationError(f"duplicate multipart field: {name}")
        seen.add(name)
        payload_bytes = part.get_payload(decode=True) or b""
        if name == "audio":
            audio_bytes = payload_bytes
        else:
            try:
                fields[name] = payload_bytes.decode("utf-8").strip()
            except UnicodeDecodeError as exc:
                raise ValidationError(f"multipart field {name} must be UTF-8 text") from exc

    if audio_bytes is None:
        raise ValidationError("multipart audio request must include audio part")
    if not audio_bytes:
        raise ValidationError("audio part must not be empty")

    request_id = fields.get("request_id", "").strip()
    if not request_id:
        raise ValidationError("request_id must be a non-empty string")
    video_uuid = fields.get("video_uuid", "").strip()
    if not video_uuid:
        raise ValidationError("video_uuid must be a non-empty string")
    mime_type = fields.get("mime_type", "").strip()
    if not mime_type:
        raise ValidationError("mime_type must be a non-empty string")

    duration_seconds: float | None = None
    raw_dur = fields.get("duration_seconds")
    if raw_dur is not None:
        try:
            duration_seconds = float(raw_dur)
            if duration_seconds < 0:
                raise ValueError
        except ValueError as exc:
            raise ValidationError("duration_seconds must be a non-negative number") from exc

    return AudioAnalysisRequest(
        request_id=request_id,
        video_uuid=video_uuid,
        audio_bytes=audio_bytes,
        mime_type=mime_type,
        duration_seconds=duration_seconds,
    )
