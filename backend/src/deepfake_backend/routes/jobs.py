from __future__ import annotations

import asyncio
import base64
import binascii
import json
from collections.abc import AsyncIterator

from fastapi import Depends, HTTPException, Request, Response, status
from fastapi.responses import StreamingResponse

from ..config import Settings, get_settings
from ..contracts import JobStatusResponse
from ..job_helpers import job_status_from_redis_hash
from ..job_runner import mark_dead_lettered, process_job
from ..pubsub_client import verify_pubsub_push_request
from ..redis_store import JobStore
from ..deps import get_job_store

from fastapi import APIRouter

router = APIRouter()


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


@router.get("/v1/jobs/{job_id}")
async def get_job(
    job_id: str,
    job_store: JobStore = Depends(get_job_store),
) -> JobStatusResponse:
    data = await job_store.get_job(job_id)
    if not data:
        raise HTTPException(status_code=404, detail="job not found")
    return job_status_from_redis_hash(data)


@router.get("/v1/jobs/{job_id}/stream")
async def stream_job(
    job_id: str,
    job_store: JobStore = Depends(get_job_store),
) -> StreamingResponse:
    async def generate() -> AsyncIterator[str]:
        loop = asyncio.get_event_loop()
        deadline = loop.time() + 90.0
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

    return StreamingResponse(
        generate(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
