from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest

from deepfake_backend.account_gates import GateError, assert_account_gates
from deepfake_backend.config import Settings


def _ready_account(**overrides: object) -> dict:
    base = {
        "phone_verified_at": datetime.now(tz=UTC).isoformat(),
        "onboarding_status": "ready",
        "access_status": "paid",
        "payment_status": "active",
        "videos_checked_today": 0,
        "trial_ends_at": (datetime.now(tz=UTC) + timedelta(days=7)).isoformat(),
    }
    base.update(overrides)
    return base


def test_gate_allows_ready_paid_user() -> None:
    assert_account_gates(_ready_account(), Settings())


def test_gate_phone_required() -> None:
    with pytest.raises(GateError) as exc:
        assert_account_gates(
            _ready_account(phone_verified_at=None, onboarding_status="phone_required"),
            Settings(phone_verification_required=True),
        )
    assert exc.value.code == "phone_required"


def test_gate_phone_not_enforced_when_disabled() -> None:
    with pytest.raises(GateError) as exc:
        assert_account_gates(
            _ready_account(
                phone_verified_at=None,
                onboarding_status="phone_required",
            ),
            Settings(phone_verification_required=False),
        )
    assert exc.value.code == "onboarding_incomplete"
    assert exc.value.code != "phone_required"


def test_gate_card_required() -> None:
    with pytest.raises(GateError) as exc:
        assert_account_gates(_ready_account(onboarding_status="card_required"), Settings())
    assert exc.value.code == "card_required"


def test_gate_daily_limit() -> None:
    with pytest.raises(GateError) as exc:
        assert_account_gates(
            _ready_account(videos_checked_today=100, access_status="paid"),
            Settings(daily_limit_paid=100),
        )
    assert exc.value.code == "daily_limit"


def test_gate_trial_expired() -> None:
    with pytest.raises(GateError) as exc:
        assert_account_gates(
            _ready_account(
                access_status="trial",
                trial_ends_at=(datetime.now(tz=UTC) - timedelta(days=1)).isoformat(),
            ),
            Settings(),
        )
    assert exc.value.code == "trial_expired"
