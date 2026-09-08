from __future__ import annotations

import logging
from unittest.mock import MagicMock, patch

import pytest
from fastapi.testclient import TestClient

from deepfake_backend.config import Settings
from deepfake_backend.main import create_app
from fakes import FakeJobStore
from test_stripe_webhook import FakeWebhookAccountsStore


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


def _subscription_event(
    *,
    event_id: str,
    etype: str,
    payload_status: str,
    customer_id: str = "cus_test123",
    subscription_id: str = "sub_test123",
    created: int,
) -> MagicMock:
    event = MagicMock()
    event.id = event_id
    event.type = etype
    event.created = created
    event.data.object = {
        "id": subscription_id,
        "customer": customer_id,
        "status": payload_status,
    }
    return event


def _post_webhook(client: TestClient, event: MagicMock, *, sig: str) -> None:
    with patch(
        "deepfake_backend.billing.stripe_service.stripe.Webhook.construct_event",
        return_value=event,
    ):
        response = client.post(
            "/v1/webhooks/stripe",
            content=b"{}",
            headers={"Stripe-Signature": sig},
        )
    assert response.status_code == 200, response.text


def test_stale_past_due_event_cannot_downgrade_a_paying_user(
    webhook_client: TestClient,
    webhook_accounts: FakeWebhookAccountsStore,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """A stale `past_due` webhook must not downgrade an account Stripe now reports as active.

    Branch (b): every event re-fetches the subscription from the Stripe API and applies
    *that* state, so the event payload's own status (and hence its arrival order) never
    matters. Here the live fetch always returns "active" -- simulating that the account
    genuinely recovered before the late `past_due` retry (created T1) landed after the
    `active` event (created T2) was already applied.
    """
    active_event = _subscription_event(
        event_id="evt_active_1",
        etype="customer.subscription.updated",
        payload_status="active",
        created=200,
    )
    stale_past_due_event = _subscription_event(
        event_id="evt_past_due_1",
        etype="customer.subscription.updated",
        payload_status="past_due",
        created=100,
    )

    with patch(
        "deepfake_backend.billing.stripe_service.stripe.Subscription.retrieve",
        return_value={"id": "sub_test123", "customer": "cus_test123", "status": "active"},
    ):
        _post_webhook(webhook_client, active_event, sig="sig_active_1")
        assert webhook_accounts.subscription_update_calls[-1]["payment_status"] == "active"
        assert webhook_accounts.subscription_update_calls[-1]["access_status"] == "paid"

        with caplog.at_level(logging.INFO, logger="deepfake_backend.billing.stripe_service"):
            _post_webhook(webhook_client, stale_past_due_event, sig="sig_past_due_1")

    last_call = webhook_accounts.subscription_update_calls[-1]
    assert last_call["payment_status"] == "active"
    assert last_call["access_status"] == "paid"
    assert any(
        "evt_past_due_1" in record.message and "past_due" in record.message
        for record in caplog.records
    ), "the stale event's discarded payload status must be logged, not silently dropped"


def test_stale_active_event_cannot_restore_a_cancelled_subscription(
    webhook_client: TestClient,
    webhook_accounts: FakeWebhookAccountsStore,
) -> None:
    """The reverse and commercially worse direction: a stale `active` must not un-cancel."""
    cancel_event = _subscription_event(
        event_id="evt_cancel_1",
        etype="customer.subscription.deleted",
        payload_status="canceled",
        created=200,
    )
    stale_active_event = _subscription_event(
        event_id="evt_active_stale_1",
        etype="customer.subscription.updated",
        payload_status="active",
        created=100,
    )

    with patch(
        "deepfake_backend.billing.stripe_service.stripe.Subscription.retrieve",
        return_value={"id": "sub_test123", "customer": "cus_test123", "status": "canceled"},
    ):
        _post_webhook(webhook_client, cancel_event, sig="sig_cancel_1")
        assert webhook_accounts.subscription_update_calls[-1]["access_status"] == "blocked"

        _post_webhook(webhook_client, stale_active_event, sig="sig_active_stale_1")

    last_call = webhook_accounts.subscription_update_calls[-1]
    assert last_call["payment_status"] == "canceled"
    assert last_call["access_status"] == "blocked"


def test_newer_event_applies_a_genuine_downgrade(
    webhook_client: TestClient,
    webhook_accounts: FakeWebhookAccountsStore,
) -> None:
    """In-order delivery of a real downgrade must still take effect."""
    active_event = _subscription_event(
        event_id="evt_active_2",
        etype="customer.subscription.updated",
        payload_status="active",
        created=100,
    )
    past_due_event = _subscription_event(
        event_id="evt_past_due_2",
        etype="customer.subscription.updated",
        payload_status="past_due",
        created=200,
    )

    with patch(
        "deepfake_backend.billing.stripe_service.stripe.Subscription.retrieve",
        return_value={"id": "sub_test123", "customer": "cus_test123", "status": "active"},
    ):
        _post_webhook(webhook_client, active_event, sig="sig_active_2")
    assert webhook_accounts.subscription_update_calls[-1]["access_status"] == "paid"

    with patch(
        "deepfake_backend.billing.stripe_service.stripe.Subscription.retrieve",
        return_value={"id": "sub_test123", "customer": "cus_test123", "status": "past_due"},
    ):
        _post_webhook(webhook_client, past_due_event, sig="sig_past_due_2")

    last_call = webhook_accounts.subscription_update_calls[-1]
    assert last_call["payment_status"] == "past_due"
    assert last_call["access_status"] == "blocked"


def test_duplicate_event_id_still_a_no_op(
    webhook_client: TestClient,
    webhook_accounts: FakeWebhookAccountsStore,
) -> None:
    """#52's idempotency guarantee must survive: a redelivered event.id dispatches once."""
    event = _subscription_event(
        event_id="evt_dup_1",
        etype="customer.subscription.updated",
        payload_status="active",
        created=100,
    )

    with patch(
        "deepfake_backend.billing.stripe_service.stripe.Subscription.retrieve",
        return_value={"id": "sub_test123", "customer": "cus_test123", "status": "active"},
    ) as mock_retrieve:
        _post_webhook(webhook_client, event, sig="sig_dup_1")
        _post_webhook(webhook_client, event, sig="sig_dup_1")

    assert len(webhook_accounts.subscription_update_calls) == 1
    assert mock_retrieve.call_count == 1


def test_applied_state_comes_from_the_live_fetch_not_the_payload(
    webhook_client: TestClient,
    webhook_accounts: FakeWebhookAccountsStore,
) -> None:
    """Branch (b)'s defining behavior: the payload's status is never trusted, even alone."""
    event = _subscription_event(
        event_id="evt_mismatch_1",
        etype="customer.subscription.updated",
        payload_status="canceled",
        created=100,
    )

    with patch(
        "deepfake_backend.billing.stripe_service.stripe.Subscription.retrieve",
        return_value={"id": "sub_test123", "customer": "cus_test123", "status": "active"},
    ) as mock_retrieve:
        _post_webhook(webhook_client, event, sig="sig_mismatch_1")

    mock_retrieve.assert_called_once_with("sub_test123")
    last_call = webhook_accounts.subscription_update_calls[-1]
    assert last_call["payment_status"] == "active"
    assert last_call["access_status"] == "paid"


def test_invoice_payment_failed_applies_live_fetched_state(
    webhook_client: TestClient,
    webhook_accounts: FakeWebhookAccountsStore,
) -> None:
    """invoice.payment_failed must also re-fetch rather than hardcode past_due/blocked."""
    event = MagicMock()
    event.id = "evt_invoice_failed_1"
    event.type = "invoice.payment_failed"
    event.data.object = {
        "customer": "cus_test123",
        "subscription": "sub_test123",
    }

    with patch(
        "deepfake_backend.billing.stripe_service.stripe.Subscription.retrieve",
        return_value={"id": "sub_test123", "customer": "cus_test123", "status": "past_due"},
    ) as mock_retrieve:
        _post_webhook(webhook_client, event, sig="sig_invoice_1")

    mock_retrieve.assert_called_once_with("sub_test123")
    last_call = webhook_accounts.subscription_update_calls[-1]
    assert last_call["payment_status"] == "past_due"
    assert last_call["access_status"] == "blocked"
