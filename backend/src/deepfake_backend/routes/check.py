from __future__ import annotations

import logging
import time

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Path, Query, status

from ..account_gates import assert_account_gates
from ..auth import AuthUser, get_current_user, get_optional_auth_user
from ..check_first_store import CheckFirstStore
from ..check_start_service import execute_check_start
from ..config import Settings, get_settings
from ..contracts import CheckFirstResponse, CheckStartRequest, CheckStartResponse
from ..deps import get_check_first_store, get_job_store, get_user_accounts_store, get_user_video_checks_store
from ..helpers import build_check_start_response, publish_user_check_history_update, resolve_account_for_user
from ..db import get_pool
from ..redis_store import JobStore
from ..response_mappers import row_to_check_first_response
from ..user_accounts_store import UserAccountsStore
from ..user_video_checks_store import UserVideoChecksStore

logger = logging.getLogger(__name__)

router = APIRouter()


async def _defer_check_start_history(
    job_store: JobStore,
    user_id: str,
    sessions: UserVideoChecksStore,
    session_id: int,
    settings: Settings,
) -> None:
    await job_store.invalidate_user_check_history_cache(user_id)
    await publish_user_check_history_update(
        job_store,
        user_id,
        sessions,
        session_id,
        settings,
    )


@router.post("/v1/check/start", response_model=CheckStartResponse)
async def check_start(
    body: CheckStartRequest,
    background_tasks: BackgroundTasks,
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

    started = time.perf_counter()
    pool = get_pool()
    if pool is None:
        account = await resolve_account_for_user(user, accounts)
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
            scan_id=body.scan_id,
        )
        session_id = int(session["id"]) if session.get("id") is not None else None
        background_tasks.add_task(
            cf_store.record_view_bucket_if_eligible,
            video_uuid=body.video_uuid,
            url=body.url,
            platform_name=body.platform_name,
            view_count=body.view_count,
        )
        response = build_check_start_response(row, session_id=session_id)
        if session_id is not None:
            background_tasks.add_task(
                _defer_check_start_history,
                job_store,
                user.user_id,
                sessions,
                session_id,
                settings,
            )
        total_ms = (time.perf_counter() - started) * 1000
        logger.info(
            "check_start user=%s video=%s total_ms=%.1f outcome=%s (store-fallback)",
            user.user_id,
            body.video_uuid,
            total_ms,
            response.outcome,
        )
        return response

    try:
        _account, row, session_id = await execute_check_start(
            auth_user=user,
            settings=settings,
            video_uuid=body.video_uuid,
            url=body.url,
            platform_name=body.platform_name,
            channel_id=body.channel_id,
            video_length_seconds=body.video_length_seconds,
            checked_from_second=body.current_timestamp_seconds,
            scan_id=body.scan_id,
        )
    except RuntimeError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    background_tasks.add_task(
        cf_store.record_view_bucket_if_eligible,
        video_uuid=body.video_uuid,
        url=body.url,
        platform_name=body.platform_name,
        view_count=body.view_count,
    )
    db_ms = (time.perf_counter() - started) * 1000
    response = build_check_start_response(row, session_id=session_id or None)
    if session_id:
        background_tasks.add_task(
            _defer_check_start_history,
            job_store,
            user.user_id,
            sessions,
            session_id,
            settings,
        )
    total_ms = (time.perf_counter() - started) * 1000
    logger.info(
        "check_start user=%s video=%s db_ms=%.1f total_ms=%.1f outcome=%s",
        user.user_id,
        body.video_uuid,
        db_ms,
        total_ms,
        response.outcome,
    )
    return response


async def _enforce_check_first_read_gates(
    auth_user: AuthUser | None,
    accounts: UserAccountsStore | None,
    settings: Settings,
) -> None:
    """Server-side account gate check for check-first reads.

    Mirrors `_enforce_account_gates` in routes/videos.py exactly (same 401/503/403
    shape), applied here because the cached verdict is the expensive artifact this
    service produces — reading it must clear the same bar as spending to produce it.
    Only enforced when USER_DB_ENABLED, matching every other gated endpoint so
    anonymous/local-dev mode is unaffected.
    """
    if not settings.user_db_enabled:
        return
    if auth_user is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authorization Bearer token required",
        )
    if accounts is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="user database is not enabled",
        )
    account = await resolve_account_for_user(auth_user, accounts)
    assert_account_gates(account, settings)


@router.get("/v1/check-first/{video_uuid:path}")
async def get_check_first_by_uuid(
    video_uuid: str = Path(..., min_length=1),
    auth_user: AuthUser | None = Depends(get_optional_auth_user),
    settings: Settings = Depends(get_settings),
    accounts: UserAccountsStore | None = Depends(get_user_accounts_store),
    cf_store: CheckFirstStore | None = Depends(get_check_first_store),
) -> CheckFirstResponse:
    await _enforce_check_first_read_gates(auth_user, accounts, settings)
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
    auth_user: AuthUser | None = Depends(get_optional_auth_user),
    settings: Settings = Depends(get_settings),
    accounts: UserAccountsStore | None = Depends(get_user_accounts_store),
    cf_store: CheckFirstStore | None = Depends(get_check_first_store),
) -> CheckFirstResponse:
    await _enforce_check_first_read_gates(auth_user, accounts, settings)
    if cf_store is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="check_first is not enabled",
        )
    row = await cf_store.get_by_url(url, increment_search=False)
    if not row:
        raise HTTPException(status_code=404, detail="video not found in check_first")
    return row_to_check_first_response(row)
