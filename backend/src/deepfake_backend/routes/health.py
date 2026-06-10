from __future__ import annotations

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from ..db import get_pool
from ..redis_store import JobStore

router = APIRouter()


@router.get("/healthz")
async def healthz(request: Request) -> JSONResponse:
    job_store_: JobStore = request.app.state.job_store
    try:
        await job_store_._r.ping()
    except Exception as exc:
        return JSONResponse(
            status_code=503,
            content={"status": "error", "detail": f"redis: {exc}"},
        )
    pool = get_pool()
    if pool is not None:
        try:
            async with pool.acquire() as conn:
                await conn.fetchval("SELECT 1")
        except Exception as exc:
            return JSONResponse(
                status_code=503,
                content={"status": "error", "detail": f"db: {exc}"},
            )
    return JSONResponse(status_code=200, content={"status": "ok"})
