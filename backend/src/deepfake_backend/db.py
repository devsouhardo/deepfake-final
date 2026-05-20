from __future__ import annotations

import asyncpg

from .config import Settings, get_settings

_pool: asyncpg.Pool | None = None


async def init_pool(settings: Settings | None = None) -> asyncpg.Pool | None:
    global _pool
    settings = settings or get_settings()
    if not settings.check_first_enabled and not settings.user_db_enabled:
        return None
    if not settings.database_url:
        raise RuntimeError("DATABASE_URL is required when CHECK_FIRST_ENABLED or USER_DB_ENABLED")
    if _pool is not None:
        return _pool
    kwargs: dict = {
        "min_size": settings.database_pool_min_size,
        "max_size": settings.database_pool_max_size,
    }
    if settings.database_use_transaction_pooler:
        kwargs["statement_cache_size"] = 0
    _pool = await asyncpg.create_pool(settings.database_url, **kwargs)
    return _pool


async def close_pool() -> None:
    global _pool
    if _pool is not None:
        await _pool.close()
        _pool = None


def get_pool() -> asyncpg.Pool | None:
    return _pool
