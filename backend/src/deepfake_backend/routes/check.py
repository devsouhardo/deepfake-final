from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Path, Query, status

from ..account_gates import assert_account_gates
from ..auth import AuthUser, get_current_user
from ..check_first_store import CheckFirstStore
from ..config import Settings, get_settings
from ..contracts import CheckFirstResponse, CheckStartRequest, CheckStartResponse
from ..redis_store import JobStore
from ..response_mappers import row_to_check_first_response
from ..user_accounts_store import UserAccountsStore
from ..user_video_checks_store import UserVideoChecksStore
from ..deps import get_check_first_store, get_job_store, get_user_accounts_store, get_user_video_checks_store
from ..helpers import build_check_start_response, publish_user_check_history_update, resolve_account_for_user

router = APIRouter()


@router.post("/v1/check/start", response_model=CheckStartResponse)
async def check_start(
    body: CheckStartRequest,
    user: AuthUser = Depends(get_current_user),
    settings: Settings = Depends(get_settings),
    accounts: UserAccountsStore | None = Depends(get_user_accounts_store),
    sessions: UserVideoChecksStore | None = Depends(get_user_video_checks_store),
    cf_store: CheckFirstStore | None = Depends(get_check_first_store),
    job_store: JobStore = Depends(get_job_store),
) -> CheckStartResponse:
    if accounts is None or sessions is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="user database is not enabled",
        )
    if cf_store is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="check_first is not enabled",
        )
    account = await resolve_account_for_user(user, accounts, settings)
    assert_account_gates(account, settings)
    await accounts.record_check_started(user.user_id)

    row = await cf_store.prepare_for_check_start(
        video_uuid=body.video_uuid,
        url=body.url,
        platform_name=body.platform_name,
        channel_id=body.channel_id,
        video_length_seconds=body.video_length_seconds,
    )
    session = await sessions.create_session(
        user_id=user.user_id,
        video_uuid=body.video_uuid,
        checked_from_second=body.current_timestamp_seconds,
    )
    await job_store.invalidate_user_check_history_cache(user.user_id)
    session_id = int(session["id"]) if session.get("id") is not None else None
    response = build_check_start_response(row, session_id=session_id)
    if session_id is not None:
        history_payload = await publish_user_check_history_update(
            job_store,
            user.user_id,
            sessions,
            session_id,
            settings,
        )
        if history_payload:
            from ..contracts import UserCheckHistoryItem

            response.history_item = UserCheckHistoryItem(**history_payload)
    return response


@router.get("/v1/check-first/{video_uuid:path}")
async def get_check_first_by_uuid(
    video_uuid: str = Path(..., min_length=1),
    cf_store: CheckFirstStore | None = Depends(get_check_first_store),
) -> CheckFirstResponse:
    if cf_store is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="check_first is not enabled",
        )
    row = await cf_store.get_by_video_uuid(video_uuid, increment_search=False)
    if not row:
        raise HTTPException(status_code=404, detail="video not found in check_first")
    return row_to_check_first_response(row)


@router.get("/v1/check-first")
async def get_check_first_by_url(
    url: str = Query(..., min_length=1),
    cf_store: CheckFirstStore | None = Depends(get_check_first_store),
) -> CheckFirstResponse:
    if cf_store is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="check_first is not enabled",
        )
    row = await cf_store.get_by_url(url, increment_search=False)
    if not row:
        raise HTTPException(status_code=404, detail="video not found in check_first")
    return row_to_check_first_response(row)
