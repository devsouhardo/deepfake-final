from __future__ import annotations

from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator, model_validator


class CheckedRange(BaseModel):
    start_seconds: float = Field(..., ge=0)
    end_seconds: float = Field(..., ge=0)


class DeepfakeEvidenceRange(BaseModel):
    batch_index: int
    start_seconds: float
    end_seconds: float


class FrameInBatch(BaseModel):
    """One frame in an upload batch."""

    sequence_id: int = Field(..., ge=1, description="Global frame index within the scan")
    timestamp_seconds: float = Field(..., ge=0)
    mime_type: str = Field(default="image/jpeg")
    image_base64: str | None = None
    """Raw base64 without data URL prefix."""

    @field_validator("mime_type")
    @classmethod
    def mime_ok(cls, v: str) -> str:
        if not v or not v.strip():
            return "image/jpeg"
        return v.strip()


class FramesUploadBody(BaseModel):
    user_id: str = Field(..., min_length=1, max_length=256)
    scan_id: str = Field(..., min_length=1, max_length=256)
    url: str | None = None
    page_url: str | None = None
    uid: str | None = Field(
        default=None,
        description="Forwarded to agent metadata (e.g. youtube:VIDEO_ID). Defaults to youtube:{video_id} on the agent.",
    )
    video_total_seconds: int = Field(..., ge=1)
    batch_index: int = Field(..., ge=0)
    batch_start_frame: int = Field(..., ge=1)
    batch_end_frame: int = Field(..., ge=1)
    is_final_batch: bool
    frame_count: int = Field(..., ge=1)
    frames: list[FrameInBatch]
    platform_name: str | None = None
    channel_id: str | None = None
    channel_name: str | None = None
    enqueue: bool = Field(
        default=True,
        description="If true, enqueue one analysis job for this batch immediately after upload.",
    )

    @model_validator(mode="after")
    def frames_continuous(self) -> FramesUploadBody:
        start = self.batch_start_frame
        end = self.batch_end_frame
        if end < start:
            raise ValueError("batch_end_frame must be >= batch_start_frame")
        if len(self.frames) != end - start + 1:
            raise ValueError("frames length must match batch_start_frame..batch_end_frame inclusive")
        expected = start
        for f in self.frames:
            if f.sequence_id != expected:
                raise ValueError("frames must have continuous sequence_id matching batch range")
            expected += 1
        if self.frame_count != len(self.frames):
            raise ValueError("frame_count must match number of frames")
        return self


class AnalyzeRequest(BaseModel):
    user_id: str = Field(..., min_length=1)
    scan_id: str = Field(..., min_length=1)
    """Enqueue agent jobs for all batches previously uploaded for this scan."""

    uid: str | None = Field(
        default=None,
        description="Optional uid forwarded to agent metadata (e.g. youtube:VIDEO_ID)",
    )


class JobStatusResponse(BaseModel):
    job_id: str
    status: Literal["queued", "running", "completed", "failed", "rate_limited"]
    user_id: str | None = None
    video_id: str | None = None
    scan_id: str | None = None
    batch_index: int | None = None
    error: str | None = None
    agent_response: dict[str, Any] | None = None


class VideoResultsResponse(BaseModel):
    video_id: str
    scan_id: str
    user_id: str | None = None
    total_jobs: int
    completed_jobs: int
    failed_jobs: int
    verdict: Literal["pending", "deepfake", "authentic", "error"] = "pending"
    max_confidence: int = 0
    suspicious_frame_numbers: list[int] = Field(default_factory=list)
    job_ids: list[str] = Field(default_factory=list)


class CheckFirstResponse(BaseModel):
    video_uuid: str
    url: str | None = None
    channel_id: str | None = None
    platform_name: str | None = None
    video_length_seconds: float | None = None
    final_status: Literal["Deepfake", "Real", "Not Sure"] | None = None
    coverage_status: Literal["none", "partial", "full"] = "none"
    analysis_status: Literal[
        "pending", "processing", "paused", "completed", "failed"
    ] = "pending"
    checked_ranges: list[CheckedRange] = Field(default_factory=list)
    deepfake_found_at_second: float | None = None
    deepfake_evidence_range: DeepfakeEvidenceRange | None = None
    confidence_score: float | None = None
    search_count: int = 0
    first_checked_at: datetime | str | None = None
    last_checked_at: datetime | str | None = None
    last_searched_at: datetime | str | None = None
    error_message: str | None = None


class CheckStartRequest(BaseModel):
    video_uuid: str = Field(..., min_length=1)
    url: str | None = None
    channel_id: str | None = None
    platform_name: str | None = None
    video_length_seconds: float | None = Field(default=None, ge=0)
    current_timestamp_seconds: float | None = Field(default=None, ge=0)


class AccountResponse(BaseModel):
    user_id: str
    email: str | None = None
    phone_number: str | None = None
    phone_verified_at: datetime | str | None = None
    phone_verification_required: bool = False
    onboarding_status: str
    payment_status: str
    access_status: str
    trial_ends_at: datetime | str | None = None
    videos_checked_today: int = 0
    daily_limit: int
    usage_date: str | None = None


class UserCheckHistoryItem(BaseModel):
    id: int
    video_uuid: str
    url: str | None = None
    platform_name: str | None = None
    channel_id: str | None = None
    result_shown: str | None = None
    session_status: str
    final_status: str | None = None
    confidence_score: float | None = None
    started_at: datetime | str
    ended_at: datetime | str | None = None
    checked_from_second: float | None = None
    checked_to_second: float | None = None
    thumbnail_url: str | None = None


class UserCheckHistoryResponse(BaseModel):
    checks: list[UserCheckHistoryItem]
    total: int
    limit: int
    offset: int
    next_cursor: str | None = None


class CheckStartResponse(BaseModel):
    ok: bool = True
    outcome: Literal["deepfake", "real", "partial", "new"]
    session_id: int | None = None
    message: str | None = None
    final_status: Literal["Deepfake", "Real", "Not Sure"] | None = None
    checked_ranges: list[CheckedRange] = Field(default_factory=list)
    check_first: CheckFirstResponse | None = None
    account: AccountResponse | None = None


class CheckoutSessionResponse(BaseModel):
    url: str


# Alias used by check_start module
AccountSnapshot = AccountResponse
