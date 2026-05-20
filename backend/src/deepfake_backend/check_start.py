from __future__ import annotations

from typing import Any, Literal

from .account_gates import assert_account_gates
from .auth import AuthUser
from .check_first_store import CheckFirstStore
from .config import Settings
from .contracts import (
    AccountSnapshot,
    CheckStartRequest,
    CheckStartResponse,
    CheckedRange,
)
from .response_mappers import row_to_check_first_response
from .user_accounts_store import UserAccountsStore
from .user_video_checks_store import UserVideoChecksStore


def _partial_message(ranges: list[dict[str, Any]]) -> str:
    if not ranges:
        return "Part of this video was checked previously; continue from your current position."
    parts: list[str] = []
    for r in ranges:
        start = r.get("start_seconds", r.get("start"))
        end = r.get("end_seconds", r.get("end"))
        if start is not None and end is not None:
            parts.append(f"{float(start):.0f}s–{float(end):.0f}s")
    if parts:
        return (
            f"No deepfake found in verified ranges ({', '.join(parts)}). "
            "Remaining segments are unchecked."
        )
    return "Part of this video was checked previously; continue from your current position."


async def perform_check_start(
    *,
    body: CheckStartRequest,
    auth_user: AuthUser,
    settings: Settings,
    cf_store: CheckFirstStore | None,
    accounts: UserAccountsStore | None,
    sessions: UserVideoChecksStore | None,
) -> CheckStartResponse:
    if accounts is None or sessions is None or cf_store is None:
        raise RuntimeError("User database and check_first must be enabled for /v1/check/start")

    account = await accounts.sync_phone_from_auth(auth_user)
    assert_account_gates(account, settings)

    row = await cf_store.record_search_start(
        video_uuid=body.video_uuid,
        url=body.url,
        platform_name=body.platform_name,
        channel_id=body.channel_id,
        video_length_seconds=body.video_length_seconds,
    )
    cf_response = row_to_check_first_response(row)

    await accounts.increment_videos_checked_today(auth_user.user_id)

    outcome: Literal["deepfake", "real", "partial", "new"]
    message: str | None = None
    result_shown: str | None = None
    session_status = "started"

    if row.get("final_status") == "Deepfake":
        outcome = "deepfake"
        message = "Deepfake"
        result_shown = "Deepfake"
        session_status = "completed"
    elif row.get("coverage_status") == "full" and row.get("final_status") == "Real":
        outcome = "real"
        message = "Real"
        result_shown = "Real"
        session_status = "completed"
    elif row.get("coverage_status") == "partial" or (row.get("checked_ranges") or []):
        outcome = "partial"
        message = _partial_message(row.get("checked_ranges") or [])
        result_shown = "Partial Clean"
    else:
        outcome = "new"
        message = "Starting new verification from current playback position."

    session = await sessions.create_session(
        user_id=auth_user.user_id,
        video_uuid=body.video_uuid,
        checked_from_second=body.current_timestamp_seconds,
        result_shown=result_shown if session_status == "completed" else None,
        session_status=session_status,
    )
    if session_status == "completed" and result_shown:
        await sessions.complete_session(
            int(session["id"]),
            result_shown=result_shown,
            checked_to_second=body.current_timestamp_seconds,
            session_status="completed",
        )
        await accounts.record_result_counters(auth_user.user_id, result_shown=result_shown)

    checked_ranges = [
        CheckedRange(
            start_seconds=float(r.get("start_seconds", r.get("start", 0))),
            end_seconds=float(r.get("end_seconds", r.get("end", 0))),
        )
        for r in (row.get("checked_ranges") or [])
        if r.get("start_seconds") is not None or r.get("start") is not None
    ]

    snapshot = AccountSnapshot(
        user_id=auth_user.user_id,
        email=account.get("email"),
        phone_number=account.get("phone_number"),
        phone_verified_at=account.get("phone_verified_at"),
        onboarding_status=str(account.get("onboarding_status")),
        payment_status=str(account.get("payment_status")),
        access_status=str(account.get("access_status")),
        trial_ends_at=account.get("trial_ends_at"),
        videos_checked_today=int(account.get("videos_checked_today") or 0) + 1,
        daily_limit=settings.daily_limit_for_access(str(account.get("access_status"))),
        usage_date=account.get("usage_date"),
    )

    return CheckStartResponse(
        outcome=outcome,
        session_id=int(session["id"]),
        message=message,
        final_status=row.get("final_status"),
        checked_ranges=checked_ranges,
        check_first=cf_response,
        account=snapshot,
    )
