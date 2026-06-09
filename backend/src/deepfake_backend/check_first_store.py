from __future__ import annotations

import json
from datetime import UTC, datetime
from typing import Any
from urllib.parse import parse_qs, urlparse

import asyncpg

from .check_first_logic import apply_batch_result, video_uuid_from_job
from .config import Settings, get_settings
from .db import get_pool

SELECT_COLUMNS = """
    id, video_uuid, url, channel_id, platform_name, video_length_seconds,
    final_status, coverage_status, analysis_status, checked_ranges,
    deepfake_found_at_second, deepfake_evidence_range, confidence_score,
    search_count, first_checked_at, last_checked_at, last_searched_at, error_message,
    thumbnail_object_key
"""


def normalize_url(url: str) -> str:
    try:
        parsed = urlparse(url.strip())
        if not parsed.scheme:
            return url.strip()
        host = (parsed.hostname or "").lower()
        path = parsed.path.rstrip("/") or "/"
        query = parse_qs(parsed.query)
        if "v" in query and query["v"]:
            return f"https://{host}{path}?v={query['v'][0]}"
        return f"{parsed.scheme}://{host}{path}"
    except Exception:
        return url.strip()


def _row_to_dict(record: asyncpg.Record) -> dict[str, Any]:
    d = dict(record)
    cr = d.get("checked_ranges")
    if isinstance(cr, str):
        d["checked_ranges"] = json.loads(cr)
    elif cr is None:
        d["checked_ranges"] = []
    der = d.get("deepfake_evidence_range")
    if isinstance(der, str):
        d["deepfake_evidence_range"] = json.loads(der)
    for key in ("video_length_seconds", "deepfake_found_at_second", "confidence_score"):
        if d.get(key) is not None:
            d[key] = float(d[key])
    for key in ("first_checked_at", "last_checked_at", "last_searched_at"):
        if d.get(key) is not None and hasattr(d[key], "isoformat"):
            d[key] = d[key].isoformat()
    return d


def _default_row(
    *,
    video_uuid: str,
    url: str | None = None,
    platform_name: str | None = None,
    channel_id: str | None = None,
    video_length_seconds: float | None = None,
) -> dict[str, Any]:
    return {
        "video_uuid": video_uuid,
        "url": url,
        "channel_id": channel_id,
        "platform_name": platform_name,
        "video_length_seconds": video_length_seconds,
        "final_status": None,
        "coverage_status": "none",
        "analysis_status": "pending",
        "checked_ranges": [],
        "deepfake_found_at_second": None,
        "deepfake_evidence_range": None,
        "confidence_score": None,
        "search_count": 0,
        "error_message": None,
    }


class CheckFirstStore:
    def __init__(self, pool: asyncpg.Pool) -> None:
        self._pool = pool

    @classmethod
    def from_settings(cls, settings: Settings | None = None) -> CheckFirstStore | None:
        settings = settings or get_settings()
        if not settings.check_first_enabled:
            return None
        pool = get_pool()
        if pool is None:
            return None
        return cls(pool)

    async def get_or_create_for_start(
        self,
        *,
        video_uuid: str,
        url: str | None,
        channel_id: str | None,
        platform_name: str | None,
        video_length_seconds: float | None,
    ) -> dict[str, Any]:
        """Load check_first for /v1/check/start, incrementing search_count (insert if missing)."""
        row = await self.get_by_video_uuid(video_uuid, increment_search=True)
        if row:
            return row
        now = datetime.now(tz=UTC)
        async with self._pool.acquire() as conn:
            await conn.execute(
                """
                INSERT INTO public.check_first (
                    video_uuid, url, channel_id, platform_name, video_length_seconds,
                    search_count, first_checked_at, last_checked_at, last_searched_at
                ) VALUES ($1, $2, $3, $4, $5, 1, $6, $6, $6)
                ON CONFLICT (video_uuid) DO UPDATE SET
                    search_count = public.check_first.search_count + 1,
                    last_searched_at = EXCLUDED.last_searched_at,
                    url = COALESCE(EXCLUDED.url, public.check_first.url),
                    channel_id = COALESCE(EXCLUDED.channel_id, public.check_first.channel_id),
                    platform_name = COALESCE(EXCLUDED.platform_name, public.check_first.platform_name),
                    video_length_seconds = COALESCE(
                        EXCLUDED.video_length_seconds, public.check_first.video_length_seconds
                    )
                """,
                video_uuid,
                url,
                channel_id,
                platform_name,
                video_length_seconds,
                now,
            )
            saved = await conn.fetchrow(
                f"SELECT {SELECT_COLUMNS} FROM public.check_first WHERE video_uuid = $1",
                video_uuid,
            )
            return _row_to_dict(saved) if saved else _default_row(
                video_uuid=video_uuid,
                url=url,
                platform_name=platform_name,
                channel_id=channel_id,
                video_length_seconds=video_length_seconds,
            )

    async def get_by_video_uuid(
        self,
        video_uuid: str,
        *,
        increment_search: bool = False,
    ) -> dict[str, Any] | None:
        async with self._pool.acquire() as conn:
            if increment_search:
                now = datetime.now(tz=UTC)
                row = await conn.fetchrow(
                    f"""
                    UPDATE public.check_first
                    SET search_count = search_count + 1, last_searched_at = $2
                    WHERE video_uuid = $1
                    RETURNING {SELECT_COLUMNS}
                    """,
                    video_uuid,
                    now,
                )
            else:
                row = await conn.fetchrow(
                    f"SELECT {SELECT_COLUMNS} FROM public.check_first WHERE video_uuid = $1",
                    video_uuid,
                )
            return _row_to_dict(row) if row else None

    async def get_by_url(
        self,
        url: str,
        *,
        increment_search: bool = True,
    ) -> dict[str, Any] | None:
        normalized = normalize_url(url)
        async with self._pool.acquire() as conn:
            if increment_search:
                now = datetime.now(tz=UTC)
                row = await conn.fetchrow(
                    f"""
                    UPDATE public.check_first
                    SET search_count = search_count + 1, last_searched_at = $3
                    WHERE id = (
                        SELECT id FROM public.check_first
                        WHERE url = $1 OR url = $2
                        LIMIT 1
                    )
                    RETURNING {SELECT_COLUMNS}
                    """,
                    url.strip(),
                    normalized,
                    now,
                )
            else:
                row = await conn.fetchrow(
                    f"SELECT {SELECT_COLUMNS} FROM public.check_first WHERE url = $1 OR url = $2",
                    url.strip(),
                    normalized,
                )
            return _row_to_dict(row) if row else None

    async def upsert_from_batch(
        self,
        *,
        video_id: str,
        uid: str | None,
        manifest: dict[str, Any],
        agent_response: dict[str, Any] | None = None,
        failed: bool = False,
        error_message: str | None = None,
        platform_name: str | None = None,
        channel_id: str | None = None,
    ) -> dict[str, Any] | None:
        video_uuid = video_uuid_from_job(video_id=video_id, uid=uid)
        meta = manifest.get("metadata") or {}
        url = meta.get("url")
        video_length = float(meta.get("video_total_seconds") or 0)

        async with self._pool.acquire() as conn:
            async with conn.transaction():
                existing = await conn.fetchrow(
                    f"SELECT {SELECT_COLUMNS} FROM public.check_first WHERE video_uuid = $1 FOR UPDATE",
                    video_uuid,
                )
                now = datetime.now(tz=UTC)
                if existing:
                    row_dict = _row_to_dict(existing)
                else:
                    row_dict = _default_row(
                        video_uuid=video_uuid,
                        url=url,
                        platform_name=platform_name,
                        channel_id=channel_id,
                        video_length_seconds=video_length or None,
                    )

                if platform_name and not row_dict.get("platform_name"):
                    row_dict["platform_name"] = platform_name
                if channel_id and not row_dict.get("channel_id"):
                    row_dict["channel_id"] = channel_id

                updated = apply_batch_result(
                    row_dict,
                    manifest=manifest,
                    agent_response=agent_response,
                    failed=failed,
                    error_message=error_message,
                )

                checked_json = json.dumps(updated.get("checked_ranges") or [])
                evidence_json = (
                    json.dumps(updated["deepfake_evidence_range"])
                    if updated.get("deepfake_evidence_range") is not None
                    else None
                )

                if existing:
                    await conn.execute(
                        """
                        UPDATE public.check_first SET
                            url = COALESCE($2, url),
                            channel_id = COALESCE($3, channel_id),
                            platform_name = COALESCE($4, platform_name),
                            video_length_seconds = COALESCE($5, video_length_seconds),
                            final_status = $6,
                            coverage_status = $7,
                            analysis_status = $8,
                            checked_ranges = $9::jsonb,
                            deepfake_found_at_second = $10,
                            deepfake_evidence_range = $11::jsonb,
                            confidence_score = $12,
                            last_checked_at = $13,
                            error_message = $14
                        WHERE video_uuid = $1
                        """,
                        video_uuid,
                        updated.get("url"),
                        updated.get("channel_id"),
                        updated.get("platform_name"),
                        updated.get("video_length_seconds"),
                        updated.get("final_status"),
                        updated.get("coverage_status"),
                        updated.get("analysis_status"),
                        checked_json,
                        updated.get("deepfake_found_at_second"),
                        evidence_json,
                        updated.get("confidence_score"),
                        now,
                        updated.get("error_message"),
                    )
                else:
                    await conn.execute(
                        """
                        INSERT INTO public.check_first (
                            video_uuid, url, channel_id, platform_name, video_length_seconds,
                            final_status, coverage_status, analysis_status, checked_ranges,
                            deepfake_found_at_second, deepfake_evidence_range, confidence_score,
                            first_checked_at, last_checked_at
                        ) VALUES (
                            $1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11::jsonb, $12, $13, $13
                        )
                        ON CONFLICT (video_uuid) DO NOTHING
                        """,
                        video_uuid,
                        updated.get("url"),
                        updated.get("channel_id"),
                        updated.get("platform_name"),
                        updated.get("video_length_seconds"),
                        updated.get("final_status"),
                        updated.get("coverage_status"),
                        updated.get("analysis_status"),
                        checked_json,
                        updated.get("deepfake_found_at_second"),
                        evidence_json,
                        updated.get("confidence_score"),
                        now,
                    )

                saved = await conn.fetchrow(
                    f"SELECT {SELECT_COLUMNS} FROM public.check_first WHERE video_uuid = $1",
                    video_uuid,
                )
                return _row_to_dict(saved) if saved else None

    async def prepare_for_check_start(
        self,
        *,
        video_uuid: str,
        url: str | None,
        platform_name: str | None,
        channel_id: str | None,
        video_length_seconds: float | None,
    ) -> dict[str, Any]:
        """Load or create check_first row and bump search_count (check/start owns search_count)."""
        now = datetime.now(tz=UTC)
        async with self._pool.acquire() as conn:
            row = await conn.fetchrow(
                f"SELECT {SELECT_COLUMNS} FROM public.check_first WHERE video_uuid = $1",
                video_uuid,
            )
            if row:
                await conn.execute(
                    """
                    UPDATE public.check_first
                    SET search_count = search_count + 1,
                        last_searched_at = $2,
                        url = COALESCE($3, url),
                        platform_name = COALESCE($4, platform_name),
                        channel_id = COALESCE($5, channel_id),
                        video_length_seconds = COALESCE($6, video_length_seconds)
                    WHERE video_uuid = $1
                    """,
                    video_uuid,
                    now,
                    url,
                    platform_name,
                    channel_id,
                    video_length_seconds,
                )
            else:
                await conn.execute(
                    """
                    INSERT INTO public.check_first (
                        video_uuid, url, channel_id, platform_name, video_length_seconds,
                        analysis_status, search_count, first_checked_at, last_checked_at,
                        last_searched_at
                    ) VALUES ($1, $2, $3, $4, $5, 'pending', 1, $6, $6, $6)
                    """,
                    video_uuid,
                    url,
                    channel_id,
                    platform_name,
                    video_length_seconds,
                    now,
                )
            saved = await conn.fetchrow(
                f"SELECT {SELECT_COLUMNS} FROM public.check_first WHERE video_uuid = $1",
                video_uuid,
            )
            return _row_to_dict(saved) if saved else _default_row(
                video_uuid=video_uuid,
                url=url,
                platform_name=platform_name,
                channel_id=channel_id,
                video_length_seconds=video_length_seconds,
            )

    async def record_search_start(
        self,
        *,
        video_uuid: str,
        url: str | None = None,
        platform_name: str | None = None,
        channel_id: str | None = None,
        video_length_seconds: float | None = None,
    ) -> dict[str, Any]:
        """Ensure row exists, increment search_count, return current state."""
        now = datetime.now(tz=UTC)
        async with self._pool.acquire() as conn:
            existing = await conn.fetchrow(
                f"SELECT {SELECT_COLUMNS} FROM public.check_first WHERE video_uuid = $1",
                video_uuid,
            )
            if existing:
                await conn.execute(
                    """
                    UPDATE public.check_first SET
                        search_count = search_count + 1,
                        last_searched_at = $2,
                        url = COALESCE($3, url),
                        platform_name = COALESCE($4, platform_name),
                        channel_id = COALESCE($5, channel_id),
                        video_length_seconds = COALESCE($6, video_length_seconds)
                    WHERE video_uuid = $1
                    """,
                    video_uuid,
                    now,
                    url,
                    platform_name,
                    channel_id,
                    video_length_seconds,
                )
            else:
                await conn.execute(
                    """
                    INSERT INTO public.check_first (
                        video_uuid, url, channel_id, platform_name, video_length_seconds,
                        search_count, first_checked_at, last_searched_at, analysis_status
                    ) VALUES ($1, $2, $3, $4, $5, 1, $6, $6, 'pending')
                    """,
                    video_uuid,
                    url,
                    channel_id,
                    platform_name,
                    video_length_seconds,
                    now,
                )
            saved = await conn.fetchrow(
                f"SELECT {SELECT_COLUMNS} FROM public.check_first WHERE video_uuid = $1",
                video_uuid,
            )
            return _row_to_dict(saved) if saved else _default_row(
                video_uuid=video_uuid,
                url=url,
                platform_name=platform_name,
                channel_id=channel_id,
                video_length_seconds=video_length_seconds,
            )

    async def touch_processing(
        self,
        *,
        video_uuid: str,
        url: str | None,
        platform_name: str | None,
        channel_id: str | None,
        video_length_seconds: float | None,
    ) -> None:
        """Ensure a row exists and mark analysis as processing (on first frame upload)."""
        now = datetime.now(tz=UTC)
        async with self._pool.acquire() as conn:
            existing = await conn.fetchrow(
                "SELECT id, analysis_status FROM public.check_first WHERE video_uuid = $1",
                video_uuid,
            )
            if existing:
                if existing["analysis_status"] in ("pending", "paused"):
                    await conn.execute(
                        """
                        UPDATE public.check_first
                        SET analysis_status = 'processing', last_checked_at = $2,
                            url = COALESCE($3, url),
                            platform_name = COALESCE($4, platform_name),
                            channel_id = COALESCE($5, channel_id),
                            video_length_seconds = COALESCE($6, video_length_seconds)
                        WHERE video_uuid = $1
                        """,
                        video_uuid,
                        now,
                        url,
                        platform_name,
                        channel_id,
                        video_length_seconds,
                    )
                return
            await conn.execute(
                """
                INSERT INTO public.check_first (
                    video_uuid, url, channel_id, platform_name, video_length_seconds,
                    analysis_status, first_checked_at, last_checked_at
                ) VALUES ($1, $2, $3, $4, $5, 'processing', $6, $6)
                ON CONFLICT (video_uuid) DO NOTHING
                """,
                video_uuid,
                url,
                channel_id,
                platform_name,
                video_length_seconds,
                now,
            )

    async def get_thumbnail_object_key(self, video_uuid: str) -> str | None:
        async with self._pool.acquire() as conn:
            row = await conn.fetchrow(
                "SELECT thumbnail_object_key FROM public.check_first WHERE video_uuid = $1",
                video_uuid,
            )
            if row is None:
                return None
            key = row["thumbnail_object_key"]
            return str(key) if key else None

    async def set_thumbnail_if_absent(self, video_uuid: str, object_key: str) -> bool:
        async with self._pool.acquire() as conn:
            result = await conn.execute(
                """
                UPDATE public.check_first
                SET thumbnail_object_key = $2
                WHERE video_uuid = $1 AND thumbnail_object_key IS NULL
                """,
                video_uuid,
                object_key,
            )
            return result.endswith("1")

    async def update_audio_result(
        self,
        *,
        video_uuid: str,
        verdict: str,
        confidence: float | None,
    ) -> None:
        now = datetime.now(tz=UTC)
        async with self._pool.acquire() as conn:
            await conn.execute(
                """
                UPDATE public.check_first
                SET audio_verdict = $2,
                    audio_confidence = $3,
                    audio_analyzed_at = $4,
                    last_checked_at = $4
                WHERE video_uuid = $1
                """,
                video_uuid,
                verdict,
                confidence,
                now,
            )


async def sync_check_first_after_job(
    job_store: Any,
    job_id: str,
    *,
    agent_response: dict[str, Any] | None = None,
    failed: bool = False,
    error_message: str | None = None,
) -> None:
    """Load job manifest and upsert check_first (no-op if disabled)."""
    store = CheckFirstStore.from_settings()
    if store is None:
        return
    data = await job_store.get_job(job_id)
    if not data:
        return
    video_id = data.get("video_id", "")
    scan_id = data.get("scan_id", "")
    batch_index = int(data.get("batch_index", 0))
    raw_payload = data.get("agent_payload")
    uid: str | None = None
    if raw_payload:
        try:
            payload = json.loads(raw_payload)
            uid = payload.get("uid")
        except json.JSONDecodeError:
            payload = {}
    else:
        payload = {}

    manifest_raw = await job_store._r.get(
        f"df:scan:{video_id}:{scan_id}:batch:{batch_index}"
    )
    if not manifest_raw:
        return
    manifest = json.loads(manifest_raw)
    meta = manifest.get("metadata") or {}
    platform_name = meta.get("platform_name")
    channel_id = meta.get("channel_id") or meta.get("channel_name")

    row = await store.upsert_from_batch(
        video_id=video_id,
        uid=uid,
        manifest=manifest,
        agent_response=agent_response,
        failed=failed,
        error_message=error_message,
        platform_name=platform_name,
        channel_id=channel_id,
    )
    try:
        from .user_sync import sync_user_tables_after_job

        await sync_user_tables_after_job(
            job_store,
            job_id,
            agent_response=agent_response,
            failed=failed,
            check_first_row=row,
        )
    except Exception:
        pass
