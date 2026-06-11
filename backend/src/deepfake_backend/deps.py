from __future__ import annotations

from fastapi import Request

from .billing.stripe_service import StripeService
from .check_first_store import CheckFirstStore
from .redis_store import JobStore
from .user_accounts_store import UserAccountsStore
from .user_video_checks_store import UserVideoChecksStore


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
