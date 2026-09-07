from __future__ import annotations

import logging
from typing import Any

from .check_first_logic import video_uuid_from_job
from .config import get_settings
from .job_helpers import uid_from_job_data
from .user_accounts_store import UserAccountsStore
from .user_video_checks_store import UserVideoChecksStore

logger = logging.getLogger(__name__)


def _result_from_check_first(row: dict[str, Any]) -> str | None:
    final_status = row.get("final_status")
    if final_status in ("Deepfake", "Real", "Not Sure"):
        return str(final_status)
    if row.get("coverage_status") == "partial":
        return "Partial Clean"
    return None


async def sync_user_tables_after_job(
    job_store: Any,
    job_id: str,
    *,
    failed: bool = False,
    check_first_row: dict[str, Any] | None = None,
) -> dict[str, Any] | None:
    accounts = UserAccountsStore.from_settings()
    sessions = UserVideoChecksStore.from_settings()
    if accounts is None or sessions is None:
        return None

    data = await job_store.get_job(job_id)
    if not data:
        return None
    user_id = (data.get("user_id") or "").strip()
    if not user_id:
        return None

    uid = uid_from_job_data(data)
    video_uuid = video_uuid_from_job(video_id=data.get("video_id", ""), uid=uid)
    scan_id = data.get("scan_id") or None
    session = await sessions.find_latest_session(user_id, video_uuid, scan_id=scan_id)
    if session is None:
        return None

    session_id = int(session["id"])
    await sessions.increment_batches(session_id)
    settings = get_settings()

    if failed:
        await sessions.complete_session(session_id, result_shown=None, checked_to_second=None, session_status="failed")
        await job_store.invalidate_user_check_history_cache(user_id)
        from .helpers import publish_user_check_history_update

        return await publish_user_check_history_update(
            job_store, user_id, sessions, session_id, settings
        )

    if check_first_row:
        result = _result_from_check_first(check_first_row)
        checked_to = None
        ranges = check_first_row.get("checked_ranges") or []
        if ranges:
            checked_to = max(float(r.get("end_seconds", 0)) for r in ranges)
        if check_first_row.get("deepfake_found_at_second") is not None:
            checked_to = float(check_first_row["deepfake_found_at_second"])

        status = "processing"
        if check_first_row.get("final_status") == "Deepfake":
            status = "completed"
        elif check_first_row.get("analysis_status") == "completed":
            status = "completed"
        elif (
            check_first_row.get("coverage_status") == "full"
            and check_first_row.get("final_status") == "Real"
        ):
            status = "completed"
        elif check_first_row.get("analysis_status") == "paused":
            status = "interrupted"

        await sessions.complete_session(
            session_id,
            result_shown=result,
            checked_to_second=checked_to,
            session_status=status,
        )
        if status in ("completed", "interrupted"):
            await sessions.interrupt_stale_started_sessions(
                user_id, video_uuid, resolved_session_id=session_id
            )
        await job_store.invalidate_user_check_history_cache(user_id)
        if status == "completed" and result:
            await accounts.record_result_counters(user_id, result_shown=result)

        from .helpers import publish_user_check_history_update

        return await publish_user_check_history_update(
            job_store, user_id, sessions, session_id, settings
        )

    return None
