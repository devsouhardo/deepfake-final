from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from deepfake_backend.config import Settings
from deepfake_backend.main import create_app
from fakes import FakeAccountsStore, FakeCheckFirstStore, auth_header

SECRET = "unit-test-secret"


def _settings(*, user_db_enabled: bool = True, **overrides: object) -> Settings:
    return Settings(
        supabase_jwt_secret=SECRET,
        check_first_enabled=True,
        user_db_enabled=user_db_enabled,
        database_url="",
        **overrides,  # type: ignore[arg-type]
    )


def _make_client(settings: Settings, *, account_overrides: dict | None = None) -> TestClient:
    app = create_app(settings)
    app.state.check_first_store = FakeCheckFirstStore()
    app.state.user_accounts_store = FakeAccountsStore(account_overrides=account_overrides)
    c = TestClient(app)
    c.auth_headers = auth_header(SECRET)  # type: ignore[attr-defined]
    return c


def test_check_first_by_uuid_requires_auth_when_user_db_enabled() -> None:
    client = _make_client(_settings())
    response = client.get("/v1/check-first/youtube:abc")
    assert response.status_code == 401


def test_check_first_by_url_requires_auth_when_user_db_enabled() -> None:
    client = _make_client(_settings())
    response = client.get("/v1/check-first", params={"url": "https://www.youtube.com/watch?v=abc"})
    assert response.status_code == 401


@pytest.mark.parametrize(
    ("overrides", "expected_code"),
    [
        ({"onboarding_status": "card_required"}, "card_required"),
        ({"onboarding_status": "blocked"}, "account_blocked"),
        ({"payment_status": "past_due"}, "payment_required"),
    ],
)
def test_check_first_by_uuid_rejects_gated_accounts(overrides: dict, expected_code: str) -> None:
    client = _make_client(_settings(), account_overrides=overrides)
    response = client.get(
        "/v1/check-first/youtube:abc",
        headers=client.auth_headers,  # type: ignore[attr-defined]
    )
    assert response.status_code == 403
    assert response.json()["detail"]["code"] == expected_code


def test_check_first_by_uuid_fully_gated_user_succeeds() -> None:
    client = _make_client(_settings())
    response = client.get(
        "/v1/check-first/youtube:abc",
        headers=client.auth_headers,  # type: ignore[attr-defined]
    )
    assert response.status_code == 200
    body = response.json()
    assert body["video_uuid"] == "youtube:abc"


def test_check_first_by_url_fully_gated_user_succeeds() -> None:
    client = _make_client(_settings())
    response = client.get(
        "/v1/check-first",
        params={"url": "https://www.youtube.com/watch?v=abc"},
        headers=client.auth_headers,  # type: ignore[attr-defined]
    )
    assert response.status_code == 200
    assert response.json()["video_uuid"] == "youtube:abc"


def test_check_first_read_still_unauthenticated_when_user_db_disabled() -> None:
    """USER_DB_ENABLED=false is local-dev/anonymous mode; matches _enforce_account_gates
    in videos.py, which is a no-op under the same flag."""
    client = _make_client(_settings(user_db_enabled=False))
    response = client.get("/v1/check-first/youtube:abc")
    assert response.status_code == 200
