from __future__ import annotations

import json
from typing import Any

from .contracts import JobStatusResponse, UserCheckHistoryItem


def uid_from_job_data(data: dict[str, Any]) -> str | None:
    raw_payload = data.get("agent_payload")
    if not raw_payload:
        return None
    try:
        return json.loads(raw_payload).get("uid")
    except json.JSONDecodeError:
        return None


def job_status_from_redis_hash(data: dict[str, Any]) -> JobStatusResponse:
    st = data.get("status", "queued")
    if st not in ("queued", "running", "completed", "failed"):
        st = "failed"
    agent_response = None
    raw_ar = data.get("agent_response")
    if raw_ar:
        try:
            agent_response = json.loads(raw_ar)
        except json.JSONDecodeError:
            agent_response = None
    history_item = None
    raw_hi = data.get("history_item")
    if raw_hi:
        try:
            history_item = UserCheckHistoryItem(**json.loads(raw_hi))
        except (json.JSONDecodeError, TypeError, ValueError):
            history_item = None
    return JobStatusResponse(
        job_id=data["job_id"],
        status=st,  # type: ignore[arg-type]
        user_id=data.get("user_id"),
        video_id=data.get("video_id"),
        scan_id=data.get("scan_id"),
        batch_index=int(data["batch_index"]) if data.get("batch_index") else None,
        error=data.get("error") or None,
        agent_response=agent_response,
        history_item=history_item,
        total_gemini_call_count=int(data["total_gemini_call_count"]) if data.get("total_gemini_call_count") else 0,
    )
