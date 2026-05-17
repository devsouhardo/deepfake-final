from __future__ import annotations

import asyncio
import contextlib
import json
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

from fastapi import Depends, FastAPI, HTTPException, Path, Query, Request, status
from fastapi.middleware.cors import CORSMiddleware

from .check_first_logic import video_uuid_from_job
from .check_first_store import CheckFirstStore
from .config import Settings, get_settings
from .contracts import (
    AnalyzeRequest,
    CheckFirstResponse,
    CheckedRange,
    DeepfakeEvidenceRange,
    FramesUploadBody,
    JobStatusResponse,
    VideoResultsResponse,
)
from .db import close_pool, init_pool
from .redis_store import JobStore, run_worker_loop
from .storage import decode_image_base64, upload_frame_bytes

logger = logging.getLogger(__name__)


def get_job_store(request: Request) -> JobStore:
    return request.app.state.job_store


def get_check_first_store(request: Request) -> CheckFirstStore | None:
    return getattr(request.app.state, "check_first_store", None)


def row_to_check_first_response(row: dict[str, Any]) -> CheckFirstResponse:
    evidence = row.get("deepfake_evidence_range")
    return CheckFirstResponse(
        video_uuid=row["video_uuid"],
        url=row.get("url"),
        channel_id=row.get("channel_id"),
        platform_name=row.get("platform_name"),
        video_length_seconds=row.get("video_length_seconds"),
        final_status=row.get("final_status"),
        coverage_status=row.get("coverage_status", "none"),
        analysis_status=row.get("analysis_status", "pending"),
        checked_ranges=[CheckedRange(**r) for r in (row.get("checked_ranges") or [])],
        deepfake_found_at_second=row.get("deepfake_found_at_second"),
        deepfake_evidence_range=DeepfakeEvidenceRange(**evidence) if evidence else None,
        confidence_score=row.get("confidence_score"),
        search_count=int(row.get("search_count") or 0),
        first_checked_at=row.get("first_checked_at"),
        last_checked_at=row.get("last_checked_at"),
        last_searched_at=row.get("last_searched_at"),
        error_message=row.get("error_message"),
    )


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    settings: Settings = app.state.settings
    app.state.worker_stop = asyncio.Event()
    app.state.worker_tasks = []
    app.state.check_first_store = None
    if settings.check_first_enabled:
        await init_pool(settings)
        app.state.check_first_store = CheckFirstStore.from_settings(settings)
    app.state.job_store = await JobStore.connect(settings)
    app.state.worker_stop.clear()
    for _ in range(settings.worker_concurrency):
        t = asyncio.create_task(
            run_worker_loop(
                app.state.job_store,
                agent_base_url=settings.agent_base_url,
                stop_event=app.state.worker_stop,
            )
        )
        app.state.worker_tasks.append(t)
    logger.info("Backend started with %s workers", settings.worker_concurrency)
    yield
    app.state.worker_stop.set()
    for t in app.state.worker_tasks:
        t.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await t
    await app.state.job_store.close()
    await close_pool()


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or get_settings()
    app = FastAPI(title="Deepfake Backend", version="0.1.0", lifespan=lifespan)
    app.state.settings = settings
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.parsed_cors_allow_origins,
        allow_origin_regex=settings.cors_allow_origin_regex or None,
        allow_methods=["GET", "POST", "OPTIONS"],
        allow_headers=["*"],
        max_age=86400,
    )

    @app.get("/healthz")
    async def healthz() -> dict[str, str]:
        return {"status": "ok"}

    @app.post("/v1/videos/{video_id}/frames")
    async def upload_frames(
        video_id: str = Path(..., min_length=1, max_length=256),
        body: FramesUploadBody = ...,
        settings: Settings = Depends(get_settings),
        job_store: JobStore = Depends(get_job_store),
        cf_store: CheckFirstStore | None = Depends(get_check_first_store),
    ) -> dict[str, Any]:
        frames_out: list[dict[str, Any]] = []
        for frame in body.frames:
            if not frame.image_base64:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                    detail=f"Frame {frame.sequence_id} missing image_base64",
                )
            raw = decode_image_base64(frame.image_base64)
            key = await asyncio.to_thread(
                upload_frame_bytes,
                user_id=body.user_id,
                video_id=video_id,
                scan_id=body.scan_id,
                sequence_id=frame.sequence_id,
                body=raw,
                content_type=frame.mime_type,
                settings=settings,
            )
            frames_out.append(
                {
                    "sequence_id": frame.sequence_id,
                    "timestamp_seconds": frame.timestamp_seconds,
                    "mime_type": frame.mime_type,
                    "object_key": key,
                }
            )

        channel_id = body.channel_id or body.channel_name
        manifest = {
            "metadata": {
                "video_total_seconds": body.video_total_seconds,
                "batch_index": body.batch_index,
                "batch_start_frame": body.batch_start_frame,
                "batch_end_frame": body.batch_end_frame,
                "is_final_batch": body.is_final_batch,
                "frame_count": body.frame_count,
                "url": body.url,
                "page_url": body.page_url,
                "platform_name": body.platform_name,
                "channel_id": channel_id,
                "channel_name": body.channel_name,
            },
            "frames": frames_out,
        }
        await job_store.register_batch_manifest(
            video_id=video_id,
            scan_id=body.scan_id,
            batch_index=body.batch_index,
            manifest=manifest,
        )
        job_id: str | None = None
        job_created = False
        if body.enqueue:
            try:
                job_id, job_created = await job_store.enqueue_job_if_absent(
                    user_id=body.user_id,
                    video_id=video_id,
                    scan_id=body.scan_id,
                    batch_index=body.batch_index,
                    uid=body.uid,
                )
            except ValueError as exc:
                raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

        if cf_store is not None:
            video_uuid = video_uuid_from_job(video_id=video_id, uid=body.uid)
            await cf_store.touch_processing(
                video_uuid=video_uuid,
                url=body.url,
                platform_name=body.platform_name,
                channel_id=channel_id,
                video_length_seconds=float(body.video_total_seconds),
            )

        return {
            "ok": True,
            "video_id": video_id,
            "scan_id": body.scan_id,
            "batch_index": body.batch_index,
            "stored_frames": len(frames_out),
            "job_id": job_id,
            "job_created": job_created,
        }

    @app.post("/v1/videos/{video_id}/analyze")
    async def analyze_video(
        video_id: str = Path(..., min_length=1, max_length=256),
        body: AnalyzeRequest = ...,
        job_store: JobStore = Depends(get_job_store),
    ) -> dict[str, Any]:
        job_ids = await job_store.enqueue_analyze_scan(
            user_id=body.user_id,
            video_id=video_id,
            scan_id=body.scan_id,
            uid=body.uid,
        )
        if not job_ids:
            return {
                "ok": True,
                "video_id": video_id,
                "scan_id": body.scan_id,
                "job_ids": [],
                "message": "No new jobs enqueued (batches may already be queued or no manifests found).",
            }
        return {"ok": True, "video_id": video_id, "scan_id": body.scan_id, "job_ids": job_ids}

    @app.get("/v1/jobs/{job_id}")
    async def get_job(
        job_id: str,
        job_store: JobStore = Depends(get_job_store),
    ) -> JobStatusResponse:
        data = await job_store.get_job(job_id)
        if not data:
            raise HTTPException(status_code=404, detail="job not found")
        st = data.get("status", "queued")
        if st not in ("queued", "running", "completed", "failed", "rate_limited"):
            st = "failed"
        agent_response = None
        raw_ar = data.get("agent_response")
        if raw_ar:
            try:
                agent_response = json.loads(raw_ar)
            except json.JSONDecodeError:
                agent_response = None
        return JobStatusResponse(
            job_id=data["job_id"],
            status=st,  # type: ignore[arg-type]
            user_id=data.get("user_id"),
            video_id=data.get("video_id"),
            scan_id=data.get("scan_id"),
            batch_index=int(data["batch_index"]) if data.get("batch_index") else None,
            error=data.get("error") or None,
            agent_response=agent_response,
        )

    @app.get("/v1/check-first/{video_uuid:path}")
    async def get_check_first_by_uuid(
        video_uuid: str = Path(..., min_length=1),
        cf_store: CheckFirstStore | None = Depends(get_check_first_store),
    ) -> CheckFirstResponse:
        if cf_store is None:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="check_first is not enabled",
            )
        row = await cf_store.get_by_video_uuid(video_uuid)
        if not row:
            raise HTTPException(status_code=404, detail="video not found in check_first")
        return row_to_check_first_response(row)

    @app.get("/v1/check-first")
    async def get_check_first_by_url(
        url: str = Query(..., min_length=1),
        cf_store: CheckFirstStore | None = Depends(get_check_first_store),
    ) -> CheckFirstResponse:
        if cf_store is None:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="check_first is not enabled",
            )
        row = await cf_store.get_by_url(url)
        if not row:
            raise HTTPException(status_code=404, detail="video not found in check_first")
        return row_to_check_first_response(row)

    @app.get("/v1/videos/{video_id}/results")
    async def video_results(
        video_id: str,
        scan_id: str = Query(..., min_length=1),
        job_store: JobStore = Depends(get_job_store),
    ) -> VideoResultsResponse:
        raw = await job_store.get_scan_results(video_id, scan_id)
        if not raw:
            raise HTTPException(status_code=404, detail="no results for this scan")
        job_ids = raw.pop("job_ids", []) or []
        verdict = raw.get("verdict", "pending")
        if verdict not in ("pending", "deepfake", "authentic", "error"):
            verdict = "pending"
        try:
            suspicious = json.loads(raw.get("suspicious_frame_numbers", "[]"))
        except json.JSONDecodeError:
            suspicious = []
        return VideoResultsResponse(
            video_id=video_id,
            scan_id=scan_id,
            user_id=None,
            total_jobs=int(raw.get("total_jobs", "0")),
            completed_jobs=int(raw.get("completed_jobs", "0")),
            failed_jobs=int(raw.get("failed_jobs", "0")),
            verdict=verdict,  # type: ignore[arg-type]
            max_confidence=int(raw.get("max_confidence", "0")),
            suspicious_frame_numbers=suspicious,
            job_ids=job_ids,
        )

    return app


app = create_app()


def run() -> None:
    import uvicorn

    s = get_settings()
    uvicorn.run(
        "deepfake_backend.main:app",
        host=s.backend_host,
        port=s.backend_port,
        factory=False,
    )
