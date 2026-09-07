from __future__ import annotations

from unittest.mock import MagicMock, patch

import pytest
import stripe
from fastapi.testclient import TestClient

from deepfake_backend.config import Settings
from deepfake_backend.main import create_app
from fakes import FakeAccountsStore, FakeJobStore, auth_header


@pytest.fixture
def checkout_client() -> TestClient:
    secret = "stripe-test-jwt-secret"
    settings = Settings(
        supabase_jwt_secret=secret,
        stripe_secret_key="sk_test_fake",
        stripe_price_id="price_test123",
        stripe_price_id_yearly="price_test_yearly",
        stripe_price_id_testing="price_test_testing",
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
    client.auth_headers = auth_header(secret)  # type: ignore[attr-defined]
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


def test_checkout_session_uses_yearly_price_for_yearly_period(checkout_client: TestClient) -> None:
    mock_customer = MagicMock()
    mock_customer.id = "cus_test123"
    mock_session = MagicMock()
    mock_session.url = "https://checkout.stripe.com/c/pay/cs_test_yearly"

    with (
        patch("deepfake_backend.billing.stripe_service.stripe.Customer.create", return_value=mock_customer),
        patch(
            "deepfake_backend.billing.stripe_service.stripe.checkout.Session.create",
            return_value=mock_session,
        ) as create_session,
    ):
        response = checkout_client.post(
            "/v1/billing/checkout-session?period=yearly",
            headers=checkout_client.auth_headers,  # type: ignore[attr-defined]
        )

    assert response.status_code == 200
    assert response.json()["url"] == "https://checkout.stripe.com/c/pay/cs_test_yearly"
    assert create_session.call_args.kwargs["line_items"] == [
        {"price": "price_test_yearly", "quantity": 1}
    ]


def test_checkout_session_uses_testing_price_for_testing_period(checkout_client: TestClient) -> None:
    mock_customer = MagicMock()
    mock_customer.id = "cus_test123"
    mock_session = MagicMock()
    mock_session.url = "https://checkout.stripe.com/c/pay/cs_test_testing"

    with (
        patch("deepfake_backend.billing.stripe_service.stripe.Customer.create", return_value=mock_customer),
        patch(
            "deepfake_backend.billing.stripe_service.stripe.checkout.Session.create",
            return_value=mock_session,
        ) as create_session,
    ):
        response = checkout_client.post(
            "/v1/billing/checkout-session?period=testing",
            headers=checkout_client.auth_headers,  # type: ignore[attr-defined]
        )

    assert response.status_code == 200
    assert create_session.call_args.kwargs["line_items"] == [
        {"price": "price_test_testing", "quantity": 1}
    ]


def test_checkout_session_missing_price_id(checkout_client: TestClient) -> None:
    checkout_client.app.state.settings.stripe_price_id = ""  # type: ignore[attr-defined]
    response = checkout_client.post(
        "/v1/billing/checkout-session",
        headers=checkout_client.auth_headers,  # type: ignore[attr-defined]
    )
    assert response.status_code == 400
    assert "STRIPE_PRICE_ID" in response.json()["detail"]


@pytest.fixture
def portal_client() -> TestClient:
    secret = "stripe-test-jwt-secret"
    settings = Settings(
        supabase_jwt_secret=secret,
        stripe_secret_key="sk_test_fake",
        stripe_price_id="price_test123",
        stripe_portal_return_url="http://127.0.0.1:8003/billing/return/portal",
        user_db_enabled=True,
        check_first_enabled=False,
        database_url="",
    )
    app = create_app(settings)
    app.state.job_store = FakeJobStore()
    app.state.user_accounts_store = FakeAccountsStore(stripe_customer_id="cus_portal123")
    app.state.user_video_checks_store = None
    app.state.check_first_store = None
    from deepfake_backend.billing.stripe_service import StripeService

    app.state.stripe_service = StripeService.from_settings(settings, app.state.user_accounts_store)
    client = TestClient(app)
    client.auth_headers = auth_header(secret)  # type: ignore[attr-defined]
    return client


def test_portal_session_returns_stripe_url(portal_client: TestClient) -> None:
    mock_session = MagicMock()
    mock_session.url = "https://billing.stripe.com/session/test_portal"

    with patch(
        "deepfake_backend.billing.stripe_service.stripe.billing_portal.Session.create",
        return_value=mock_session,
    ) as create_portal:
        response = portal_client.post(
            "/v1/billing/portal-session",
            headers=portal_client.auth_headers,  # type: ignore[attr-defined]
        )

    assert response.status_code == 200
    assert response.json()["url"] == "https://billing.stripe.com/session/test_portal"
    create_portal.assert_called_once_with(
        customer="cus_portal123",
        return_url="http://127.0.0.1:8003/billing/return/portal",
    )


def test_checkout_session_retries_with_new_customer_on_stale_id(
    portal_client: TestClient,
) -> None:
    mock_new_customer = MagicMock()
    mock_new_customer.id = "cus_fresh456"
    mock_session = MagicMock()
    mock_session.url = "https://checkout.stripe.com/c/pay/cs_test_retry"
    stale_customer_error = stripe.InvalidRequestError(
        "No such customer: 'cus_portal123'", param="customer"
    )

    with (
        patch("deepfake_backend.billing.stripe_service.stripe.Customer.create", return_value=mock_new_customer),
        patch(
            "deepfake_backend.billing.stripe_service.stripe.checkout.Session.create",
            side_effect=[stale_customer_error, mock_session],
        ),
    ):
        response = portal_client.post(
            "/v1/billing/checkout-session",
            headers=portal_client.auth_headers,  # type: ignore[attr-defined]
        )

    assert response.status_code == 200
    assert response.json()["url"] == "https://checkout.stripe.com/c/pay/cs_test_retry"


def test_portal_session_stale_customer_clears_id_and_returns_400(
    portal_client: TestClient,
) -> None:
    stale_customer_error = stripe.InvalidRequestError(
        "No such customer: 'cus_portal123'", param="customer"
    )

    with patch(
        "deepfake_backend.billing.stripe_service.stripe.billing_portal.Session.create",
        side_effect=stale_customer_error,
    ):
        response = portal_client.post(
            "/v1/billing/portal-session",
            headers=portal_client.auth_headers,  # type: ignore[attr-defined]
        )

    assert response.status_code == 400
    assert "checkout first" in response.json()["detail"]
    assert portal_client.app.state.user_accounts_store.stripe_customer_id is None  # type: ignore[attr-defined]


def test_portal_session_missing_customer(checkout_client: TestClient) -> None:
    response = checkout_client.post(
        "/v1/billing/portal-session",
        headers=checkout_client.auth_headers,  # type: ignore[attr-defined]
    )
    assert response.status_code == 400
    assert "Stripe customer" in response.json()["detail"]
