from __future__ import annotations

import asyncio
import base64
import binascii
import json
from collections.abc import AsyncIterator
from typing import Any

from fastapi import Depends, HTTPException, Request, Response, status
from fastapi.responses import StreamingResponse

from ..auth import AuthUser, get_optional_auth_user
from ..config import Settings, get_settings
from ..contracts import JobStatusResponse
from ..job_helpers import job_status_from_redis_hash
from ..job_runner import _AGENT_TIMEOUT_SECONDS, mark_dead_lettered, process_job
from ..pubsub_client import verify_pubsub_push_request
from ..redis_store import JobStore
from ..deps import get_job_store

from fastapi import APIRouter

router = APIRouter()

_JOB_STREAM_DEADLINE_SECONDS = _AGENT_TIMEOUT_SECONDS + 15


def _job_id_from_push_envelope(body: dict) -> str:
    """Pull the job id back out of a Pub/Sub push envelope (base64 message.data)."""
    message = body.get("message") or {}
    raw = message.get("data")
    if not raw:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "missing message data")
    try:
        return base64.b64decode(raw).decode("utf-8")
    except (binascii.Error, UnicodeDecodeError) as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "malformed message data") from exc


@router.post("/v1/jobs/push")
async def push_job(
    request: Request,
    job_store: JobStore = Depends(get_job_store),
    settings: Settings = Depends(get_settings),
) -> Response:
    """Pub/Sub push delivery target — runs the same pipeline the old poll loop ran.

    Returning 2xx acks the message; anything else tells Pub/Sub to redeliver
    with backoff (quota exhausted, or the agent call itself failed).
    """
    verify_pubsub_push_request(
        request.headers.get("authorization"), audience=settings.pubsub_push_audience, settings=settings
    )
    body = await request.json()
    job_id = _job_id_from_push_envelope(body)
    handled = await process_job(job_store, job_id, agent_base_url=settings.agent_base_url, settings=settings)
    if not handled:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "retry")
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/v1/jobs/push/dead-letter")
async def push_job_dead_letter(
    request: Request,
    job_store: JobStore = Depends(get_job_store),
    settings: Settings = Depends(get_settings),
) -> Response:
    """Terminal disposition for a job whose message exhausted the main subscription's retries."""
    verify_pubsub_push_request(
        request.headers.get("authorization"), audience=settings.pubsub_push_dead_letter_audience, settings=settings
    )
    body = await request.json()
    job_id = _job_id_from_push_envelope(body)
    await mark_dead_lettered(job_store, job_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


async def _get_authorized_job(
    job_id: str,
    job_store: JobStore,
    auth_user: AuthUser | None,
    settings: Settings,
) -> dict[str, Any]:
    """Fetch a job, gated the same way `_enforce_account_gates` gates spend endpoints.

    404 on both "no such job" and "exists but belongs to someone else" — a 403
    would confirm the job's existence to a caller who doesn't own it. Anonymous
    local-dev (USER_DB_ENABLED=false) has no user to compare against, so it is
    left open exactly as it is today.
    """
    if settings.user_db_enabled and auth_user is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authorization Bearer token required",
        )
    data = await job_store.get_job(job_id)
    if not data:
        raise HTTPException(status_code=404, detail="job not found")
    if settings.user_db_enabled and data.get("user_id") != auth_user.user_id:  # type: ignore[union-attr]
        raise HTTPException(status_code=404, detail="job not found")
    return data


@router.get("/v1/jobs/{job_id}")
async def get_job(
    job_id: str,
    auth_user: AuthUser | None = Depends(get_optional_auth_user),
    job_store: JobStore = Depends(get_job_store),
    settings: Settings = Depends(get_settings),
) -> JobStatusResponse:
    data = await _get_authorized_job(job_id, job_store, auth_user, settings)
    return job_status_from_redis_hash(data)


@router.get("/v1/jobs/{job_id}/stream")
async def stream_job(
    job_id: str,
    auth_user: AuthUser | None = Depends(get_optional_auth_user),
    job_store: JobStore = Depends(get_job_store),
    settings: Settings = Depends(get_settings),
) -> StreamingResponse:
    await _get_authorized_job(job_id, job_store, auth_user, settings)

    # Anonymous local-dev has no user id to cap by; the cap only applies once
    # USER_DB_ENABLED requires (and _get_authorized_job above enforced) a token.
    slot_user_id = auth_user.user_id if auth_user is not None else None
    if slot_user_id is not None:
        acquired = await job_store.acquire_job_stream_slot(slot_user_id, settings.max_job_streams_per_user)
        if not acquired:
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail="too many concurrent job streams",
            )

    async def generate() -> AsyncIterator[str]:
        try:
            loop = asyncio.get_event_loop()
            deadline = loop.time() + _JOB_STREAM_DEADLINE_SECONDS
            poll_delay = 0.4
            while loop.time() < deadline:
                data = await job_store.get_job(job_id)
                if not data:
                    yield f"event: error\ndata: {json.dumps({'error': 'job not found'})}\n\n"
                    return
                st = data.get("status", "queued")
                if st not in ("queued", "running", "completed", "failed"):
                    st = "failed"
                if st in ("completed", "failed"):
                    payload = job_status_from_redis_hash(data).model_dump()
                    yield f"event: done\ndata: {json.dumps(payload)}\n\n"
                    return
                yield f"event: status\ndata: {json.dumps({'status': st})}\n\n"
                await asyncio.sleep(poll_delay)
                poll_delay = min(poll_delay * 1.5, 3.0)
            yield f"event: error\ndata: {json.dumps({'error': 'stream timed out'})}\n\n"
        finally:
            if slot_user_id is not None:
                await job_store.release_job_stream_slot(slot_user_id)

    return StreamingResponse(
        generate(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
