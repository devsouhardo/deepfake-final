from __future__ import annotations

import asyncio
import contextlib
import json
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

import httpx
from fastapi import Body, Depends, FastAPI, File, Form, HTTPException, Path, Query, Request, UploadFile, status
from fastapi.responses import HTMLResponse, JSONResponse, StreamingResponse
from pydantic import BaseModel
from fastapi.middleware.cors import CORSMiddleware

from .account_gates import evaluate_account_gates
from .auth import AuthUser, get_current_user, get_optional_auth_user, phone_from_claims, resolve_user_id
from .billing.stripe_service import StripeService
from .check_first_logic import video_uuid_from_job
from .check_first_store import CheckFirstStore
from .config import Settings, get_settings
from .contracts import (
    AccountResponse,
    AnalyzeRequest,
    CheckFirstResponse,
    CheckedRange,
    CheckoutSessionResponse,
    CheckStartRequest,
    CheckStartResponse,
    FramesUploadBody,
    JobStatusResponse,
    UserCheckHistoryItem,
    UserCheckHistoryResponse,
    VideoResultsResponse,
)
from .db import close_pool, init_pool
from .redis_store import JobStore, run_worker_loop
from .response_mappers import row_to_check_first_response
from .storage import (
    DecodedFrameUpload,
    decode_image_base64,
    thumbnail_public_url,
    upload_frames_parallel,
    upload_thumbnail_bytes_async,
)
from .user_accounts_store import UserAccountsStore
from .user_video_checks_store import UserVideoChecksStore

logger = logging.getLogger(__name__)



def get_job_store(request: Request) -> JobStore:
    return request.app.state.job_store


def get_check_first_store(request: Request) -> CheckFirstStore | None:
    return getattr(request.app.state, "check_first_store", None)


def get_user_accounts_store(request: Request) -> UserAccountsStore | None:
    return getattr(request.app.state, "user_accounts_store", None)


def get_user_video_checks_store(request: Request) -> UserVideoChecksStore | None:
    return getattr(request.app.state, "user_video_checks_store", None)


def get_stripe_service(request: Request) -> StripeService | None:
    return getattr(request.app.state, "stripe_service", None)


async def sync_phone_if_needed(
    user: AuthUser,
    accounts: UserAccountsStore | None,
) -> dict[str, Any] | None:
    if accounts is None:
        return None
    sync_auth = getattr(accounts, "sync_phone_from_auth", None)
    if callable(sync_auth):
        return await sync_auth(user)
    phone, verified = phone_from_claims(user.claims)
    if phone and verified:
        return await accounts.sync_phone_from_jwt(
            user.user_id,
            phone_number=phone,
            verified=True,
        )
    return await accounts.get_account(user.user_id)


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
    if object_key and settings.supabase_url.strip():
        thumbnail_url = thumbnail_public_url(str(object_key), settings=settings)
    return UserCheckHistoryItem(**data, thumbnail_url=thumbnail_url)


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
    # Extension uses 1-based batch_index; first scan batch always starts at global frame 1.
    if body.batch_start_frame != 1 or not body.frames:
        return
    if not settings.supabase_s3_thumbnails_bucket.strip():
        logger.warning("SUPABASE_S3_THUMBNAILS_BUCKET not configured; skipping thumbnail upload")
        return
    if not settings.supabase_url.strip():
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


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    settings: Settings = app.state.settings
    app.state.worker_stop = asyncio.Event()
    app.state.worker_tasks = []
    app.state.check_first_store = None
    app.state.user_accounts_store = None
    app.state.user_video_checks_store = None
    app.state.stripe_service = None
    if settings.check_first_enabled or settings.user_db_enabled:
        await init_pool(settings)
    if settings.check_first_enabled:
        app.state.check_first_store = CheckFirstStore.from_settings(settings)
    if settings.user_db_enabled:
        app.state.user_accounts_store = UserAccountsStore.from_settings(settings)
        app.state.user_video_checks_store = UserVideoChecksStore.from_settings(settings)
        accounts = app.state.user_accounts_store
        if accounts is not None:
            app.state.stripe_service = StripeService.from_settings(settings, accounts)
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

    def _billing_return_html(title: str, message: str) -> str:
        return f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>{title}</title>
  <style>
    body {{
      font-family: system-ui, sans-serif;
      background: #0d1520;
      color: #e2e8f0;
      display: grid;
      place-items: center;
      min-height: 100vh;
      margin: 0;
      padding: 24px;
    }}
    main {{
      max-width: 420px;
      text-align: center;
      line-height: 1.5;
    }}
    h1 {{ color: #07c7aa; font-size: 1.25rem; }}
    p {{ color: #94a3b8; }}
  </style>
</head>
<body>
  <main>
    <h1>{title}</h1>
    <p>{message}</p>
  </main>
</body>
</html>"""

    @app.get("/billing/return/success", response_class=HTMLResponse)
    async def billing_return_success() -> HTMLResponse:
        return HTMLResponse(
            _billing_return_html(
                "Payment received",
                "Close this tab and return to the VERI-Real extension.",
            )
        )

    @app.get("/billing/return/cancel", response_class=HTMLResponse)
    async def billing_return_cancel() -> HTMLResponse:
        return HTMLResponse(
            _billing_return_html(
                "Checkout canceled",
                "Return to the VERI-Real extension to try again.",
            )
        )

    @app.get("/billing/return/portal", response_class=HTMLResponse)
    async def billing_return_portal() -> HTMLResponse:
        return HTMLResponse(
            _billing_return_html(
                "Billing updated",
                "Close this tab and return to the VERI-Real extension.",
            )
        )

    @app.get("/v1/me/account")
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

    @app.get("/v1/me/checks", response_model=UserCheckHistoryResponse)
    async def get_my_checks(
        user: AuthUser = Depends(get_current_user),
        limit: int = Query(default=10, ge=1, le=100),
        offset: int = Query(default=0, ge=0),
        cursor: str | None = Query(default=None),
        all: bool = Query(default=False, alias="all"),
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

        if all:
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

    @app.post("/v1/check/start", response_model=CheckStartResponse)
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
        evaluate_account_gates(account, settings)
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
        return build_check_start_response(row, session_id=session_id)

    @app.post("/v1/billing/checkout-session", response_model=CheckoutSessionResponse)
    async def billing_checkout_session(
        user: AuthUser = Depends(get_current_user),
        stripe_svc: StripeService | None = Depends(get_stripe_service),
    ) -> CheckoutSessionResponse:
        if stripe_svc is None:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="stripe is not configured",
            )
        email = user.claims.get("email")
        if isinstance(email, str):
            email = email.strip() or None
        else:
            email = None
        try:
            url = await stripe_svc.create_checkout_session(
                user_id=user.user_id,
                email=email,
            )
        except ValueError as exc:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
        return CheckoutSessionResponse(url=url)

    @app.post("/v1/billing/portal-session", response_model=CheckoutSessionResponse)
    async def billing_portal_session(
        user: AuthUser = Depends(get_current_user),
        stripe_svc: StripeService | None = Depends(get_stripe_service),
    ) -> CheckoutSessionResponse:
        if stripe_svc is None:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="stripe is not configured",
            )
        try:
            url = await stripe_svc.create_portal_session(user.user_id)
        except ValueError as exc:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
        return CheckoutSessionResponse(url=url)

    @app.post("/v1/webhooks/stripe")
    async def stripe_webhook(
        request: Request,
        stripe_svc: StripeService | None = Depends(get_stripe_service),
    ) -> dict[str, str]:
        if stripe_svc is None:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="stripe is not configured",
            )
        payload = await request.body()
        signature = request.headers.get("Stripe-Signature")
        return await stripe_svc.handle_webhook(payload, signature)

    @app.post("/v1/videos/{video_id}/frames")
    async def upload_frames(
        video_id: str = Path(..., min_length=1, max_length=256),
        body: FramesUploadBody = ...,
        auth_user: AuthUser | None = Depends(get_optional_auth_user),
        settings: Settings = Depends(get_settings),
        job_store: JobStore = Depends(get_job_store),
        cf_store: CheckFirstStore | None = Depends(get_check_first_store),
        accounts: UserAccountsStore | None = Depends(get_user_accounts_store),
    ) -> dict[str, Any]:
        if auth_user is not None:
            await sync_phone_if_needed(auth_user, accounts)
        auth_user_id = await resolve_user_id(body.user_id, auth_user, settings=settings)
        decoded_frames: list[DecodedFrameUpload] = []
        first_frame_bytes: bytes | None = None
        first_frame_mime: str | None = None
        for frame in body.frames:
            if not frame.image_base64:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                    detail=f"Frame {frame.sequence_id} missing image_base64",
                )
            raw = decode_image_base64(frame.image_base64)
            if first_frame_bytes is None:
                first_frame_bytes = raw
                first_frame_mime = frame.mime_type
            decoded_frames.append(
                DecodedFrameUpload(
                    sequence_id=frame.sequence_id,
                    timestamp_seconds=frame.timestamp_seconds,
                    mime_type=frame.mime_type,
                    body=raw,
                )
            )
        frames_out = await upload_frames_parallel(
            decoded_frames,
            user_id=auth_user_id,
            video_id=video_id,
            scan_id=body.scan_id,
            settings=settings,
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
                    user_id=auth_user_id,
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
            if first_frame_bytes is not None and first_frame_mime is not None:
                await maybe_save_scan_thumbnail(
                    body=body,
                    video_id=video_id,
                    cf_store=cf_store,
                    job_store=job_store,
                    auth_user_id=auth_user_id,
                    settings=settings,
                    first_frame_bytes=first_frame_bytes,
                    first_frame_mime=first_frame_mime,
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
        auth_user: AuthUser | None = Depends(get_optional_auth_user),
        settings: Settings = Depends(get_settings),
        accounts: UserAccountsStore | None = Depends(get_user_accounts_store),
        job_store: JobStore = Depends(get_job_store),
    ) -> dict[str, Any]:
        if auth_user is not None:
            await sync_phone_if_needed(auth_user, accounts)
        user_id = await resolve_user_id(body.user_id, auth_user, settings=settings)
        job_ids = await job_store.enqueue_analyze_scan(
            user_id=user_id,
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

    @app.get("/v1/jobs/{job_id}/stream")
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
                    agent_response = None
                    raw_ar = data.get("agent_response")
                    if raw_ar:
                        with contextlib.suppress(json.JSONDecodeError):
                            agent_response = json.loads(raw_ar)
                    payload = {
                        "job_id": data["job_id"],
                        "status": st,
                        "user_id": data.get("user_id"),
                        "video_id": data.get("video_id"),
                        "scan_id": data.get("scan_id"),
                        "batch_index": int(data["batch_index"]) if data.get("batch_index") else None,
                        "error": data.get("error") or None,
                        "agent_response": agent_response,
                    }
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
        row = await cf_store.get_by_video_uuid(video_uuid, increment_search=False)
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
        row = await cf_store.get_by_url(url, increment_search=False)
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

    @app.post("/v1/videos/{video_id}/audio")
    async def analyze_audio(
        video_id: str = Path(..., min_length=1, max_length=256),
        audio: UploadFile = File(...),
        scan_id: str = Form(...),
        mime_type: str = Form(...),
        duration_seconds: float | None = Form(None),
        uid: str | None = Form(None),
        auth_user: AuthUser | None = Depends(get_optional_auth_user),
        settings: Settings = Depends(get_settings),
        cf_store: CheckFirstStore | None = Depends(get_check_first_store),
    ) -> dict[str, Any]:
        audio_bytes = await audio.read()
        video_uuid = video_uuid_from_job(video_id=video_id, uid=uid)
        async with httpx.AsyncClient(
            base_url=settings.agent_base_url.rstrip("/"), timeout=130.0
        ) as client:
            files = {"audio": ("audio.webm", audio_bytes, mime_type.split(";")[0].strip())}
            data: dict[str, str] = {
                "request_id": f"{scan_id}:audio",
                "video_uuid": video_uuid,
                "mime_type": mime_type,
            }
            if duration_seconds is not None:
                data["duration_seconds"] = str(duration_seconds)
            resp = await client.post("/v1/analyze/audio", files=files, data=data)
        if not resp.is_success:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"Agent audio analysis failed: {resp.text}",
            )
        data = resp.json()
        verdict: str = data.get("verdict", "authentic")
        confidence = data.get("confidence")
        if cf_store is not None:
            await cf_store.update_audio_result(
                video_uuid=video_uuid,
                verdict="Deepfake" if verdict == "deepfake" else "Real",
                confidence=float(confidence) if confidence is not None else None,
            )
        return {
            "ok": True,
            "verdict": verdict,
            "confidence": confidence,
            "audio_deepfake": verdict == "deepfake",
        }

    app.dependency_overrides[get_settings] = lambda: settings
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
