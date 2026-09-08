from __future__ import annotations

import binascii
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from typing import Any

import httpx
from fastapi import APIRouter, Depends, File, Form, HTTPException, Path, Request, UploadFile, status
from fastapi.exceptions import RequestValidationError
from pydantic import ValidationError

from ..account_gates import assert_account_gates
from ..agent_auth import agent_auth_headers
from ..auth import AuthUser, get_optional_auth_user, resolve_user_id
from ..check_first_logic import video_uuid_from_job
from ..check_first_store import CheckFirstStore
from ..config import Settings, get_settings
from ..contracts import FramesUploadBody
from ..redis_store import JobStore, _gemini_call_count_from_response_text
from ..storage import DecodedFrameUpload, decode_image_base64, upload_frames_parallel
from ..user_accounts_store import UserAccountsStore
from ..deps import get_check_first_store, get_job_store, get_user_accounts_store
from ..helpers import maybe_save_scan_thumbnail, resolve_account_for_user, sync_phone_if_needed

router = APIRouter()


async def _enforce_account_gates(
    auth_user: AuthUser | None,
    accounts: UserAccountsStore | None,
    settings: Settings,
) -> None:
    """Server-side account gate check for spend endpoints (frames/audio uploads).

    Only enforced when USER_DB_ENABLED, matching resolve_user_id's existing
    auth requirement so anonymous/local-dev mode is unaffected.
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
    account = await resolve_account_for_user(auth_user, accounts, settings)
    assert_account_gates(account, settings)


@router.post("/v1/videos/{video_id}/frames")
async def upload_frames(
    request: Request,
    video_id: str = Path(..., min_length=1, max_length=256),
    auth_user: AuthUser | None = Depends(get_optional_auth_user),
    settings: Settings = Depends(get_settings),
    job_store: JobStore = Depends(get_job_store),
    cf_store: CheckFirstStore | None = Depends(get_check_first_store),
    accounts: UserAccountsStore | None = Depends(get_user_accounts_store),
) -> dict[str, Any]:
    raw_body = await _read_request_capped(request, settings.max_frames_upload_bytes)
    try:
        body = FramesUploadBody.model_validate_json(raw_body)
    except ValidationError as exc:
        raise RequestValidationError(exc.errors()) from exc
    if auth_user is not None:
        await sync_phone_if_needed(auth_user, accounts)
    auth_user_id = await resolve_user_id(body.user_id, auth_user, settings=settings)
    await _enforce_account_gates(auth_user, accounts, settings)
    decoded_frames: list[DecodedFrameUpload] = []
    first_frame_bytes: bytes | None = None
    first_frame_mime: str | None = None
    for frame in body.frames:
        if not frame.image_base64:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=f"Frame {frame.sequence_id} missing image_base64",
            )
        try:
            raw = decode_image_base64(frame.image_base64)
        except (binascii.Error, UnicodeEncodeError, ValueError) as exc:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=f"Frame {frame.sequence_id} has invalid image_base64",
            ) from exc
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


async def _read_chunks_capped(chunks: AsyncIterator[bytes], max_bytes: int, error_detail: str) -> bytes:
    """Consume `chunks`, aborting with a 413 before buffering past `max_bytes`."""
    buf: list[bytes] = []
    total = 0
    async for chunk in chunks:
        total += len(chunk)
        if total > max_bytes:
            raise HTTPException(status_code=status.HTTP_413_CONTENT_TOO_LARGE, detail=error_detail)
        buf.append(chunk)
    return b"".join(buf)


async def _read_capped(upload: UploadFile, max_bytes: int) -> bytes:
    """Read `upload` in chunks, aborting with a 413 before buffering past `max_bytes`."""

    async def _iter() -> AsyncIterator[bytes]:
        while True:
            chunk = await upload.read(1024 * 1024)
            if not chunk:
                break
            yield chunk

    detail = (
        f"Audio upload exceeds the {max_bytes // (1024 * 1024)} MB limit. "
        "Please record a shorter clip."
    )
    return await _read_chunks_capped(_iter(), max_bytes, detail)


async def _read_request_capped(request: Request, max_bytes: int) -> bytes:
    """Read a raw request body in chunks, aborting with a 413 before buffering past `max_bytes`.

    Checks Content-Length up front (when the client sent one) for an immediate reject,
    then double-checks by counting bytes while streaming -- mirrors `_read_capped`'s
    pattern for the audio upload path.
    """
    detail = f"Frame batch upload exceeds the {max_bytes // (1024 * 1024)} MB limit."
    content_length = request.headers.get("content-length")
    if content_length is not None:
        try:
            declared = int(content_length)
        except ValueError:
            declared = None
        if declared is not None and declared > max_bytes:
            raise HTTPException(status_code=status.HTTP_413_CONTENT_TOO_LARGE, detail=detail)
    return await _read_chunks_capped(request.stream(), max_bytes, detail)


@router.post("/v1/videos/{video_id}/audio")
async def analyze_audio(
    video_id: str = Path(..., min_length=1, max_length=256),
    audio: UploadFile = File(...),
    scan_id: str = Form(...),
    mime_type: str = Form(...),
    duration_seconds: float | None = Form(None),
    uid: str | None = Form(None),
    auth_user: AuthUser | None = Depends(get_optional_auth_user),
    settings: Settings = Depends(get_settings),
    job_store: JobStore = Depends(get_job_store),
    cf_store: CheckFirstStore | None = Depends(get_check_first_store),
    accounts: UserAccountsStore | None = Depends(get_user_accounts_store),
) -> dict[str, Any]:
    await _enforce_account_gates(auth_user, accounts, settings)
    audio_bytes = await _read_capped(audio, settings.max_audio_upload_bytes)
    video_uuid = video_uuid_from_job(video_id=video_id, uid=uid)

    # Audio shares the one global Gemini daily circuit breaker with frames
    # (job_runner.process_job) -- it does not get a separate budget (#89).
    # Capture the day key once, at reservation time, and thread it through
    # every adjust_gemini_quota call below rather than letting each one
    # recompute "today" independently, mirroring process_job's handling of
    # the UTC day-boundary race (#91).
    quota_day = datetime.now(tz=UTC).strftime("%Y-%m-%d")
    if not await job_store.try_acquire_gemini_quota(quota_day):
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail={
                "code": "quota_exhausted",
                "message": "Daily analysis budget reached. Try again tomorrow.",
            },
        )

    try:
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
            headers = await agent_auth_headers(settings)
            post_kwargs: dict[str, Any] = {"files": files, "data": data}
            if headers:
                post_kwargs["headers"] = headers
            resp = await client.post("/v1/analyze/audio", **post_kwargs)
    except Exception as exc:
        # No HTTP response at all, so there is no reported call count to
        # reconcile against; release the full reservation rather than let a
        # transient network failure inflate the daily counter (same reasoning
        # as job_runner.py's handling of a failed agent call, #91).
        await job_store.adjust_gemini_quota(-1, quota_day)
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Agent audio analysis failed: {exc}",
        ) from exc

    if not resp.is_success:
        # The agent still reports how many real Gemini calls it burned before
        # failing (model fallback / repair retries), so a failed audio call
        # still counts toward the shared daily budget.
        await job_store.adjust_gemini_quota(_gemini_call_count_from_response_text(resp.text) - 1, quota_day)
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Agent audio analysis failed: {resp.text}",
        )

    await job_store.adjust_gemini_quota(_gemini_call_count_from_response_text(resp.text) - 1, quota_day)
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
