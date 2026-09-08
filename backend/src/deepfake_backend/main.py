from __future__ import annotations

import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from .billing.stripe_service import StripeService
from .check_first_store import CheckFirstStore
from .config import Settings, get_settings
from .db import close_pool, init_pool
from .job_runner import close_agent_client, get_agent_client, start_local_pull, stop_local_pull
from .redis_store import JobStore
from .routes import account, billing, check, health, jobs, videos
from .user_accounts_store import UserAccountsStore
from .user_video_checks_store import UserVideoChecksStore

logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    settings: Settings = app.state.settings
    app.state.check_first_store = None
    app.state.user_accounts_store = None
    app.state.user_video_checks_store = None
    app.state.stripe_service = None
    app.state.pubsub_local_pull_future = None
    # One pooled backend->agent client for the process's whole lifetime (#90),
    # created here so the first real request pays no extra connect/TLS
    # latency for it -- see job_runner.get_agent_client for the lazy fallback
    # used by callers (tests, the local pull loop) that bypass this lifespan.
    app.state.agent_client = await get_agent_client(settings.agent_base_url)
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
    # Jobs run on Pub/Sub push (routes/jobs.py:push_job) — there is no in-process
    # worker loop. PUBSUB_LOCAL_PULL is the local-dev-only exception: no public URL
    # to push to, so pull from the emulator instead (see job_runner.start_local_pull).
    if settings.pubsub_local_pull:
        app.state.pubsub_local_pull_future = start_local_pull(app.state.job_store, settings)
    logger.info("Backend started; jobs run via Pub/Sub push")
    yield
    if app.state.pubsub_local_pull_future is not None:
        stop_local_pull(app.state.pubsub_local_pull_future)
    # Close the shared agent client exactly once, alongside job_store.close() --
    # a leaked client holds sockets across Cloud Run instance shutdown, and a
    # client closed anywhere else would fail every backend->agent call at once
    # (#90's total blast radius).
    await close_agent_client()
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
