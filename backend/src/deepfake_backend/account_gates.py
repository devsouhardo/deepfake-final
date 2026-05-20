from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from fastapi import HTTPException, status

from .config import Settings


class GateError(HTTPException):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(
            status_code=status.HTTP_403_FORBIDDEN,
            detail={"code": code, "message": message},
        )
        self.code = code


def assert_account_gates(account: dict[str, Any], settings: Settings) -> None:
    if settings.phone_verification_required:
        if not account.get("phone_verified_at"):
            raise GateError(
                "phone_required",
                "Phone verification is required before checking videos.",
            )

        onboarding = account.get("onboarding_status")
        if onboarding == "phone_required":
            raise GateError("phone_required", "Complete phone verification in onboarding.")
    else:
        onboarding = account.get("onboarding_status")

    if onboarding == "card_required":
        raise GateError("card_required", "Add a payment method to start your trial.")
    if onboarding == "blocked":
        raise GateError("account_blocked", "Your account is blocked.")
    if onboarding != "ready":
        raise GateError("onboarding_incomplete", "Complete onboarding before checking videos.")

    access = account.get("access_status")
    if access == "blocked":
        raise GateError("payment_required", "Payment is required to continue.")
    if access not in ("trial", "paid", "free"):
        raise GateError("payment_required", "Valid subscription or trial access is required.")

    if access == "trial":
        trial_ends = account.get("trial_ends_at")
        if trial_ends is not None:
            ends = trial_ends if isinstance(trial_ends, datetime) else datetime.fromisoformat(
                str(trial_ends).replace("Z", "+00:00")
            )
            if ends.tzinfo is None:
                ends = ends.replace(tzinfo=UTC)
            if ends <= datetime.now(tz=UTC):
                raise GateError("trial_expired", "Your free trial has ended.")

    payment = account.get("payment_status")
    if payment in ("past_due", "unpaid"):
        raise GateError("payment_required", "Update your payment method to continue.")

    limit = settings.daily_limit_for_access(str(access))
    used = int(account.get("videos_checked_today") or 0)
    if used >= limit:
        raise GateError(
            "daily_limit",
            f"Daily check limit reached ({used}/{limit}). Try again tomorrow.",
        )


def evaluate_account_gates(account: dict[str, Any], settings: Settings) -> None:
    assert_account_gates(account, settings)
