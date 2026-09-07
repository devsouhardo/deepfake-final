from __future__ import annotations

from unittest.mock import MagicMock, patch

import pytest
import stripe
from fastapi.testclient import TestClient

from deepfake_backend.config import Settings
from deepfake_backend.main import create_app
from fakes import FakeJobStore


class FakeWebhookAccountsStore:
    """Minimal accounts store fake covering only what the webhook path touches."""

    def __init__(self) -> None:
        self.claimed_events: set[str] = set()
        self.released_events: list[str] = []
        self.checkout_completed_calls: list[dict] = []
        self.subscription_update_calls: list[dict] = []

    async def claim_stripe_event(self, event_id: str, event_type: str) -> bool:
        if event_id in self.claimed_events:
            return False
        self.claimed_events.add(event_id)
        return True

    async def release_stripe_event(self, event_id: str) -> None:
        self.released_events.append(event_id)
        self.claimed_events.discard(event_id)

    async def apply_stripe_checkout_completed(
        self,
        *,
        user_id: str,
        stripe_customer_id: str,
        stripe_subscription_id: str | None,
        trial_days: int,
    ) -> None:
        self.checkout_completed_calls.append(
            {
                "user_id": user_id,
                "stripe_customer_id": stripe_customer_id,
                "stripe_subscription_id": stripe_subscription_id,
                "trial_days": trial_days,
            }
        )

    async def apply_subscription_update(
        self,
        *,
        stripe_customer_id: str,
        stripe_subscription_id: str | None,
        payment_status: str,
        access_status: str,
    ) -> None:
        self.subscription_update_calls.append(
            {
                "stripe_customer_id": stripe_customer_id,
                "stripe_subscription_id": stripe_subscription_id,
                "payment_status": payment_status,
                "access_status": access_status,
            }
        )


@pytest.fixture
def webhook_accounts() -> FakeWebhookAccountsStore:
    return FakeWebhookAccountsStore()


@pytest.fixture
def webhook_client(webhook_accounts: FakeWebhookAccountsStore) -> TestClient:
    settings = Settings(
        supabase_jwt_secret="stripe-webhook-test-jwt-secret",
        stripe_secret_key="sk_test_fake",
        stripe_price_id="price_test123",
        stripe_webhook_secret="whsec_test_fake",
        user_db_enabled=True,
        check_first_enabled=False,
        database_url="",
    )
    app = create_app(settings)
    app.state.job_store = FakeJobStore()
    app.state.user_accounts_store = webhook_accounts
    app.state.user_video_checks_store = None
    app.state.check_first_store = None
    from deepfake_backend.billing.stripe_service import StripeService

    app.state.stripe_service = StripeService.from_settings(settings, webhook_accounts)
    return TestClient(app)


def _checkout_completed_event(event_id: str = "evt_test_123") -> MagicMock:
    event = MagicMock()
    event.id = event_id
    event.type = "checkout.session.completed"
    event.data.object = {
        "client_reference_id": "user_abc",
        "customer": "cus_test123",
        "subscription": "sub_test123",
    }
    return event


def test_webhook_invalid_signature_returns_400_not_500(webhook_client: TestClient) -> None:
    with patch(
        "deepfake_backend.billing.stripe_service.stripe.Webhook.construct_event",
        side_effect=stripe.SignatureVerificationError("Invalid signature", "bad_sig"),
    ):
        response = webhook_client.post(
            "/v1/webhooks/stripe",
            content=b"{}",
            headers={"Stripe-Signature": "bad_sig"},
        )

    assert response.status_code == 400
    assert "signature" in response.json()["detail"].lower()


def test_webhook_missing_signature_header_returns_400(webhook_client: TestClient) -> None:
    response = webhook_client.post("/v1/webhooks/stripe", content=b"{}")
    assert response.status_code == 400


def test_webhook_duplicate_event_id_dispatched_only_once(
    webhook_client: TestClient,
    webhook_accounts: FakeWebhookAccountsStore,
) -> None:
    event = _checkout_completed_event()

    with patch(
        "deepfake_backend.billing.stripe_service.stripe.Webhook.construct_event",
        return_value=event,
    ):
        first = webhook_client.post(
            "/v1/webhooks/stripe",
            content=b"{}",
            headers={"Stripe-Signature": "sig_1"},
        )
        second = webhook_client.post(
            "/v1/webhooks/stripe",
            content=b"{}",
            headers={"Stripe-Signature": "sig_1"},
        )

    assert first.status_code == 200
    assert second.status_code == 200
    assert len(webhook_accounts.checkout_completed_calls) == 1


def test_webhook_new_event_after_dispatch_failure_can_be_retried(
    webhook_client: TestClient,
    webhook_accounts: FakeWebhookAccountsStore,
) -> None:
    """A dispatch failure must release the claim so Stripe's retry isn't silently dropped."""
    event = _checkout_completed_event()

    async def _boom(*_args: object, **_kwargs: object) -> None:
        raise RuntimeError("simulated downstream failure")

    webhook_accounts.apply_stripe_checkout_completed = _boom  # type: ignore[method-assign]

    with patch(
        "deepfake_backend.billing.stripe_service.stripe.Webhook.construct_event",
        return_value=event,
    ):
        with pytest.raises(RuntimeError):
            webhook_client.post(
                "/v1/webhooks/stripe",
                content=b"{}",
                headers={"Stripe-Signature": "sig_1"},
            )

    assert event.id in webhook_accounts.released_events
    assert event.id not in webhook_accounts.claimed_events
