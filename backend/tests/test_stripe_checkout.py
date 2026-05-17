from __future__ import annotations

from datetime import UTC, datetime, timedelta
from unittest.mock import MagicMock, patch

import jwt
import pytest
from fastapi.testclient import TestClient

from deepfake_backend.config import Settings
from deepfake_backend.main import create_app


def _auth_header(secret: str, sub: str = "11111111-1111-1111-1111-111111111111") -> dict[str, str]:
    token = jwt.encode(
        {
            "sub": sub,
            "exp": datetime.now(tz=UTC) + timedelta(hours=1),
            "aud": "authenticated",
        },
        secret,
        algorithm="HS256",
    )
    return {"Authorization": f"Bearer {token}"}


class FakeAccountsStore:
    async def ensure_account(self, user_id: str) -> dict:
        return {
            "user_id": user_id,
            "email": "user@example.com",
            "stripe_customer_id": None,
            "onboarding_status": "card_required",
        }

    async def set_stripe_customer_id(self, user_id: str, customer_id: str) -> None:
        pass


class FakeJobStore:
    async def close(self) -> None:
        pass


@pytest.fixture
def checkout_client() -> TestClient:
    secret = "stripe-test-jwt-secret"
    settings = Settings(
        supabase_jwt_secret=secret,
        stripe_secret_key="sk_test_fake",
        stripe_price_id="price_test123",
        user_db_enabled=True,
        check_first_enabled=False,
        database_url="",
    )
    app = create_app(settings)
    app.state.job_store = FakeJobStore()
    app.state.user_accounts_store = FakeAccountsStore()
    app.state.user_video_checks_store = None
    app.state.check_first_store = None
    from deepfake_backend.billing.stripe_service import StripeService

    app.state.stripe_service = StripeService.from_settings(settings, app.state.user_accounts_store)
    client = TestClient(app)
    client.auth_headers = _auth_header(secret)  # type: ignore[attr-defined]
    return client


def test_checkout_session_returns_stripe_url(checkout_client: TestClient) -> None:
    mock_customer = MagicMock()
    mock_customer.id = "cus_test123"
    mock_session = MagicMock()
    mock_session.url = "https://checkout.stripe.com/c/pay/cs_test_abc"

    with (
        patch("deepfake_backend.billing.stripe_service.stripe.Customer.create", return_value=mock_customer),
        patch(
            "deepfake_backend.billing.stripe_service.stripe.checkout.Session.create",
            return_value=mock_session,
        ),
    ):
        response = checkout_client.post(
            "/v1/billing/checkout-session",
            headers=checkout_client.auth_headers,  # type: ignore[attr-defined]
        )

    assert response.status_code == 200
    body = response.json()
    assert body["url"] == "https://checkout.stripe.com/c/pay/cs_test_abc"


def test_checkout_session_missing_price_id(checkout_client: TestClient) -> None:
    checkout_client.app.state.settings.stripe_price_id = ""  # type: ignore[attr-defined]
    response = checkout_client.post(
        "/v1/billing/checkout-session",
        headers=checkout_client.auth_headers,  # type: ignore[attr-defined]
    )
    assert response.status_code == 400
    assert "STRIPE_PRICE_ID" in response.json()["detail"]
