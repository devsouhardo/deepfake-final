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
                    result_shown = COALESCE($2, result_shown),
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
