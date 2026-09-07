from __future__ import annotations

import logging
from typing import Any

from fastapi import HTTPException, status

from .auth import AuthUser
from .config import Settings
from .contracts import AccountResponse, CheckStartResponse, CheckedRange, FramesUploadBody, UserCheckHistoryItem
from .check_first_store import CheckFirstStore
from .redis_store import JobStore
from .response_mappers import row_to_check_first_response
from .storage import thumbnail_public_url, upload_thumbnail_bytes_async
from .user_accounts_store import UserAccountsStore
from .user_video_checks_store import UserVideoChecksStore

logger = logging.getLogger(__name__)


async def sync_phone_if_needed(
    user: AuthUser,
    accounts: UserAccountsStore | None,
) -> dict[str, Any] | None:
    if accounts is None:
        return None
    return await accounts.sync_phone_from_auth(user)


async def resolve_account_for_user(
    user: AuthUser,
    accounts: UserAccountsStore,
    settings: Settings,
) -> dict[str, Any]:
    account = await sync_phone_if_needed(user, accounts)
    if not account:
        raise HTTPException(status_code=404, detail="account not found")
    return await accounts.advance_past_phone_if_disabled(user.user_id, settings)


def account_to_response(account: dict[str, Any], settings: Settings) -> AccountResponse:
    access = account.get("access_status") or "trial"
    return AccountResponse(
        user_id=str(account["user_id"]),
        email=account.get("email"),
        phone_number=account.get("phone_number"),
        phone_verified_at=account.get("phone_verified_at"),
        phone_verification_required=settings.phone_verification_required,
        onboarding_status=account.get("onboarding_status", "phone_required"),
        payment_status=account.get("payment_status", "trialing"),
        access_status=access,
        trial_ends_at=account.get("trial_ends_at"),
        videos_checked_today=int(account.get("videos_checked_today") or 0),
        daily_limit=settings.daily_limit_for_access(access),
        usage_date=account.get("usage_date"),
    )


def history_row_to_item(row: dict[str, Any], *, settings: Settings) -> UserCheckHistoryItem:
    data = dict(row)
    object_key = data.pop("thumbnail_object_key", None)
    thumbnail_url: str | None = None
    if object_key and settings.thumbnail_cdn_base.strip():
        try:
            thumbnail_url = thumbnail_public_url(str(object_key), settings=settings)
        except RuntimeError:
            logger.warning("Degrading thumbnail_url to null for object key %s", object_key)
    return UserCheckHistoryItem(**data, thumbnail_url=thumbnail_url)


async def publish_user_check_history_update(
    job_store: JobStore,
    user_id: str,
    sessions: UserVideoChecksStore,
    session_id: int,
    settings: Settings,
) -> dict[str, Any] | None:
    row = await sessions.get_history_row_by_session_id(session_id)
    if row is None:
        return None
    item = history_row_to_item(row, settings=settings)
    payload = item.model_dump(mode="json")
    await job_store.publish_check_history_event(user_id, payload)
    return payload


async def maybe_save_scan_thumbnail(
    *,
    body: FramesUploadBody,
    video_id: str,
    cf_store: CheckFirstStore,
    job_store: JobStore,
    auth_user_id: str,
    settings: Settings,
    first_frame_bytes: bytes,
    first_frame_mime: str,
) -> None:
    from .check_first_logic import video_uuid_from_job

    if body.batch_start_frame != 1 or not body.frames:
        return
    if not settings.gcs_thumbnails_bucket.strip():
        logger.warning("GCS_THUMBNAILS_BUCKET not configured; skipping thumbnail upload")
        return
    video_uuid = video_uuid_from_job(video_id=video_id, uid=body.uid)
    try:
        existing = await cf_store.get_thumbnail_object_key(video_uuid)
        if existing:
            return
        key = await upload_thumbnail_bytes_async(
            video_uuid=video_uuid,
            body=first_frame_bytes,
            content_type=first_frame_mime,
            settings=settings,
        )
        updated = await cf_store.set_thumbnail_if_absent(video_uuid, key)
        if updated:
            await job_store.invalidate_user_check_history_cache(auth_user_id)
            logger.info("Stored scan thumbnail for %s at %s", video_uuid, key)
    except Exception:
        logger.exception("Failed to store scan thumbnail for %s", video_uuid)


def build_check_start_response(
    row: dict[str, Any],
    *,
    session_id: int | None,
) -> CheckStartResponse:
    cf = row_to_check_first_response(row)
    final_status = row.get("final_status")
    coverage = row.get("coverage_status", "none")

    if final_status == "Deepfake":
        return CheckStartResponse(
            session_id=session_id,
            outcome="deepfake",
            message="Deepfake",
            check_first=cf,
        )
    if final_status == "Real" and coverage == "full":
        return CheckStartResponse(
            session_id=session_id,
            outcome="real",
            message="Real",
            check_first=cf,
        )

    ranges = [CheckedRange(**r) for r in (row.get("checked_ranges") or [])]
    message: str | None = None
    if ranges:
        start = min(r.start_seconds for r in ranges)
        end = max(r.end_seconds for r in ranges)
        message = (
            f"No deepfake found from {start:g}s to {end:g}s. "
            "Remaining parts are still unchecked."
        )
    elif coverage == "none":
        message = "Start sending frames from the current playback position."

    outcome: str = "partial" if ranges or coverage == "partial" else "new"
    return CheckStartResponse(
        session_id=session_id,
        outcome=outcome,  # type: ignore[arg-type]
        message=message,
        checked_ranges=ranges,
        check_first=cf,
    )
