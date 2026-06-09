from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

import asyncpg

from .config import Settings, get_settings
from .db import get_pool

SESSION_COLUMNS = """
    id, user_id, video_uuid, checked_from_second, checked_to_second,
    result_shown, session_status, frames_sent_count, agent_batches_completed,
    started_at, ended_at, created_at
"""


def _row_to_dict(record: asyncpg.Record) -> dict[str, Any]:
    d = dict(record)
    for key in ("started_at", "ended_at", "created_at"):
        val = d.get(key)
        if val is not None and hasattr(val, "isoformat"):
            d[key] = val.isoformat()
    for key in ("checked_from_second", "checked_to_second"):
        if d.get(key) is not None:
            d[key] = float(d[key])
    return d


class UserVideoChecksStore:
    def __init__(self, pool: asyncpg.Pool) -> None:
        self._pool = pool

    @classmethod
    def from_settings(cls, settings: Settings | None = None) -> UserVideoChecksStore | None:
        settings = settings or get_settings()
        if not settings.user_db_enabled:
            return None
        pool = get_pool()
        if pool is None:
            return None
        return cls(pool)

    async def create_session(
        self,
        *,
        user_id: str,
        video_uuid: str,
        checked_from_second: float | None,
        result_shown: str | None = None,
        session_status: str = "started",
    ) -> dict[str, Any]:
        async with self._pool.acquire() as conn:
            row = await conn.fetchrow(
                """
                INSERT INTO public.user_video_checks (
                    user_id, video_uuid, checked_from_second, result_shown, session_status
                ) VALUES ($1, $2, $3, $4, $5)
                RETURNING id
                """,
                user_id,
                video_uuid,
                checked_from_second,
                result_shown,
                session_status,
            )
            session_id = int(row["id"])
            full = await conn.fetchrow(
                f"SELECT {SESSION_COLUMNS} FROM public.user_video_checks WHERE id = $1",
                session_id,
            )
            return _row_to_dict(full)  # type: ignore[arg-type]

    async def find_active_session(
        self,
        user_id: str,
        video_uuid: str,
    ) -> dict[str, Any] | None:
        async with self._pool.acquire() as conn:
            row = await conn.fetchrow(
                f"""
                SELECT {SESSION_COLUMNS}
                FROM public.user_video_checks
                WHERE user_id = $1 AND video_uuid = $2
                  AND session_status IN ('started', 'processing')
                ORDER BY started_at DESC
                LIMIT 1
                """,
                user_id,
                video_uuid,
            )
            return _row_to_dict(row) if row else None

    async def find_latest_session(
        self,
        user_id: str,
        video_uuid: str,
    ) -> dict[str, Any] | None:
        """Latest non-failed session for user+video (used after job sync)."""
        async with self._pool.acquire() as conn:
            row = await conn.fetchrow(
                f"""
                SELECT {SESSION_COLUMNS}
                FROM public.user_video_checks
                WHERE user_id = $1 AND video_uuid = $2
                  AND session_status != 'failed'
                ORDER BY started_at DESC
                LIMIT 1
                """,
                user_id,
                video_uuid,
            )
            return _row_to_dict(row) if row else None

    async def mark_processing(self, session_id: int) -> None:
        async with self._pool.acquire() as conn:
            await conn.execute(
                """
                UPDATE public.user_video_checks
                SET session_status = 'processing'
                WHERE id = $1 AND session_status = 'started'
                """,
                session_id,
            )

    async def increment_frames(self, session_id: int, count: int) -> None:
        if count <= 0:
            return
        async with self._pool.acquire() as conn:
            await conn.execute(
                """
                UPDATE public.user_video_checks
                SET frames_sent_count = frames_sent_count + $2,
                    session_status = CASE
                        WHEN session_status = 'started' THEN 'processing'
                        ELSE session_status
                    END
                WHERE id = $1
                """,
                session_id,
                count,
            )

    async def increment_batches(self, session_id: int) -> None:
        async with self._pool.acquire() as conn:
            await conn.execute(
                """
                UPDATE public.user_video_checks
                SET agent_batches_completed = agent_batches_completed + 1
                WHERE id = $1
                """,
                session_id,
            )

    async def complete_session(
        self,
        session_id: int,
        *,
        result_shown: str | None,
        checked_to_second: float | None,
        session_status: str = "completed",
    ) -> None:
        now = datetime.now(tz=UTC)
        async with self._pool.acquire() as conn:
            await conn.execute(
                """
                UPDATE public.user_video_checks SET
                    result_shown = CASE
                        WHEN $2 IN ('Deepfake', 'Real', 'Not Sure') THEN $2
                        WHEN $2 IS NOT NULL THEN $2
                        ELSE result_shown
                    END,
                    checked_to_second = COALESCE($3, checked_to_second),
                    session_status = $4,
                    ended_at = $5
                WHERE id = $1
                """,
                session_id,
                result_shown,
                checked_to_second,
                session_status,
                now,
            )

    async def count_for_user(self, user_id: str) -> int:
        async with self._pool.acquire() as conn:
            row = await conn.fetchrow(
                """
                SELECT COUNT(*) AS total
                FROM public.user_video_checks
                WHERE user_id = $1
                """,
                user_id,
            )
            return int(row["total"]) if row else 0

    async def list_recent_for_user(
        self,
        user_id: str,
        *,
        limit: int = 50,
        offset: int = 0,
        max_limit: int = 100,
        before_started_at: str | None = None,
    ) -> list[dict[str, Any]]:
        capped = max(1, min(limit, max_limit))
        async with self._pool.acquire() as conn:
            if before_started_at is not None:
                rows = await conn.fetch(
                    f"""
                    SELECT
                        uvc.id,
                        uvc.video_uuid,
                        uvc.result_shown,
                        uvc.session_status,
                        uvc.started_at,
                        uvc.ended_at,
                        uvc.checked_from_second,
                        uvc.checked_to_second,
                        cf.url,
                        cf.platform_name,
                        cf.channel_id,
                        cf.confidence_score,
                        cf.final_status,
                        cf.thumbnail_object_key
                    FROM public.user_video_checks uvc
                    LEFT JOIN public.check_first cf ON cf.video_uuid = uvc.video_uuid
                    WHERE uvc.user_id = $1 AND uvc.started_at < $2::timestamptz
                    ORDER BY uvc.started_at DESC
                    LIMIT $3
                    """,
                    user_id,
                    before_started_at,
                    capped,
                )
            else:
                rows = await conn.fetch(
                    f"""
                    SELECT
                        uvc.id,
                        uvc.video_uuid,
                        uvc.result_shown,
                        uvc.session_status,
                        uvc.started_at,
                        uvc.ended_at,
                        uvc.checked_from_second,
                        uvc.checked_to_second,
                        cf.url,
                        cf.platform_name,
                        cf.channel_id,
                        cf.confidence_score,
                        cf.final_status,
                        cf.thumbnail_object_key
                    FROM public.user_video_checks uvc
                    LEFT JOIN public.check_first cf ON cf.video_uuid = uvc.video_uuid
                    WHERE uvc.user_id = $1
                    ORDER BY uvc.started_at DESC
                    LIMIT $2 OFFSET $3
                    """,
                    user_id,
                    capped,
                    max(0, offset),
                )
            out: list[dict[str, Any]] = []
            for row in rows:
                item = _row_to_dict(row)
                score = item.get("confidence_score")
                if score is not None:
                    item["confidence_score"] = float(score)
                out.append(item)
            return out

    async def list_all_for_user(
        self,
        user_id: str,
        *,
        max_rows: int = 500,
    ) -> list[dict[str, Any]]:
        capped = max(1, min(max_rows, 500))
        return await self.list_recent_for_user(user_id, limit=capped, offset=0, max_limit=500)
