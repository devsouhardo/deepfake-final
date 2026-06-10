from __future__ import annotations

import asyncio
import contextlib
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from .billing.stripe_service import StripeService
from .check_first_store import CheckFirstStore
from .config import Settings, get_settings
from .db import close_pool, init_pool
from .redis_store import JobStore, run_worker_loop
from .routes import account, billing, check, health, jobs, videos
from .user_accounts_store import UserAccountsStore
from .user_video_checks_store import UserVideoChecksStore

logger = logging.getLogger(__name__)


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

    app.include_router(health.router)
    app.include_router(billing.router)
    app.include_router(account.router)
    app.include_router(check.router)
    app.include_router(videos.router)
    app.include_router(jobs.router)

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
