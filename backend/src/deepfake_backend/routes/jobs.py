from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator

from fastapi import Depends, HTTPException
from fastapi.responses import StreamingResponse

from ..contracts import JobStatusResponse
from ..job_helpers import job_status_from_redis_hash
from ..redis_store import JobStore
from ..deps import get_job_store

from fastapi import APIRouter

router = APIRouter()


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
            if st not in ("queued", "running", "completed", "failed", "rate_limited"):
                st = "failed"
            if st in ("completed", "failed", "rate_limited"):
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
