from __future__ import annotations

from typing import Any

from .contracts import CheckFirstResponse, CheckedRange, DeepfakeEvidenceRange


def row_to_check_first_response(row: dict[str, Any]) -> CheckFirstResponse:
    evidence = row.get("deepfake_evidence_range")
    return CheckFirstResponse(
        video_uuid=row["video_uuid"],
        url=row.get("url"),
        channel_id=row.get("channel_id"),
        platform_name=row.get("platform_name"),
        video_length_seconds=row.get("video_length_seconds"),
        final_status=row.get("final_status"),
        coverage_status=row.get("coverage_status", "none"),
        analysis_status=row.get("analysis_status", "pending"),
        checked_ranges=[CheckedRange(**r) for r in (row.get("checked_ranges") or [])],
        deepfake_found_at_second=row.get("deepfake_found_at_second"),
        deepfake_evidence_range=DeepfakeEvidenceRange(**evidence) if evidence else None,
        confidence_score=row.get("confidence_score"),
        search_count=int(row.get("search_count") or 0),
        first_checked_at=row.get("first_checked_at"),
        last_checked_at=row.get("last_checked_at"),
        last_searched_at=row.get("last_searched_at"),
        error_message=row.get("error_message"),
    )
