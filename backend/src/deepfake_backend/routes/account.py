from __future__ import annotations

import json
from collections.abc import AsyncIterator

from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import StreamingResponse

from ..auth import AuthUser, get_current_user
from ..config import Settings, get_settings
from ..contracts import AccountResponse, UserCheckHistoryResponse
from ..redis_store import JobStore
from ..user_accounts_store import UserAccountsStore
from ..user_video_checks_store import UserVideoChecksStore
from ..deps import get_job_store, get_user_accounts_store, get_user_video_checks_store
from ..helpers import account_to_response, history_row_to_item, resolve_account_for_user

router = APIRouter()


@router.get("/v1/me/account")
async def get_my_account(
    user: AuthUser = Depends(get_current_user),
    settings: Settings = Depends(get_settings),
    accounts: UserAccountsStore | None = Depends(get_user_accounts_store),
) -> AccountResponse:
    if accounts is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="user database is not enabled",
        )
    account = await resolve_account_for_user(user, accounts, settings)
    return account_to_response(account, settings)


@router.get("/v1/me/checks", response_model=UserCheckHistoryResponse)
async def get_my_checks(
    user: AuthUser = Depends(get_current_user),
    limit: int = Query(default=10, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    cursor: str | None = Query(default=None),
    show_all: bool = Query(default=False, alias="all"),
    refresh: bool = Query(default=False),
    sessions: UserVideoChecksStore | None = Depends(get_user_video_checks_store),
    job_store: JobStore = Depends(get_job_store),
    settings: Settings = Depends(get_settings),
) -> UserCheckHistoryResponse:
    if sessions is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="user database is not enabled",
        )

    if show_all:
        if refresh:
            await job_store.invalidate_user_check_history_cache(user.user_id)
        cached = await job_store.get_user_check_history_cache(user.user_id)
        if cached is not None:
            checks = [history_row_to_item(row, settings=settings) for row in cached]
            total = len(checks)
            return UserCheckHistoryResponse(
                checks=checks,
                total=total,
                limit=total,
                offset=0,
            )
        rows = await sessions.list_all_for_user(
            user.user_id,
            max_rows=settings.history_cache_max_rows,
        )
        await job_store.set_user_check_history_cache(user.user_id, rows)
        checks = [history_row_to_item(row, settings=settings) for row in rows]
        total = len(checks)
        return UserCheckHistoryResponse(
            checks=checks,
            total=total,
            limit=total,
            offset=0,
        )

    total = await sessions.count_for_user(user.user_id)
    rows = await sessions.list_recent_for_user(
        user.user_id,
        limit=limit,
        offset=offset,
        before_started_at=cursor,
    )
    checks = [history_row_to_item(row, settings=settings) for row in rows]
    next_cursor: str | None = None
    if len(rows) == limit and rows:
        last_started = rows[-1].get("started_at")
        if last_started:
            next_cursor = str(last_started)
    return UserCheckHistoryResponse(
        checks=checks,
        total=total,
        limit=limit,
        offset=offset,
        next_cursor=next_cursor,
    )


@router.get("/v1/me/checks/events")
async def stream_check_history_events(
    user: AuthUser = Depends(get_current_user),
    job_store: JobStore = Depends(get_job_store),
    settings: Settings = Depends(get_settings),
) -> StreamingResponse:
    acquired = await job_store.acquire_check_history_stream_slot(
        user.user_id, settings.max_check_history_streams_per_user
    )
    if not acquired:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="too many concurrent check history streams",
        )

    async def generate() -> AsyncIterator[str]:
        events = job_store.iter_check_history_events(user.user_id)
        try:
            async for kind, payload in events:
                if kind == "event" and payload is not None:
                    yield f"event: check_updated\ndata: {json.dumps(payload)}\n\n"
                else:
                    yield ": heartbeat\n\n"
        finally:
            # Must run on normal completion (deadline) and on abrupt client
            # disconnect (GeneratorExit) alike, or both the pub/sub connection
            # and the slot leak. `async for` does not close `events` on its own
            # when this generator is torn down mid-iteration, so it needs an
            # explicit aclose() here.
            await events.aclose()
            await job_store.release_check_history_stream_slot(user.user_id)

    return StreamingResponse(
        generate(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
