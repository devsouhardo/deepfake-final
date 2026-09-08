from __future__ import annotations

import asyncio
import logging
from typing import Any, Literal

import stripe

from ..config import Settings
from ..user_accounts_store import UserAccountsStore

logger = logging.getLogger(__name__)

BillingPeriod = Literal["monthly", "yearly", "testing"]

_PRICE_SETTING_BY_PERIOD: dict[BillingPeriod, str] = {
    "monthly": "stripe_price_id",
    "yearly": "stripe_price_id_yearly",
    "testing": "stripe_price_id_testing",
}

_PRICE_ENV_VAR_BY_PERIOD: dict[BillingPeriod, str] = {
    "monthly": "STRIPE_PRICE_ID",
    "yearly": "STRIPE_PRICE_ID_YEARLY",
    "testing": "STRIPE_PRICE_ID_TESTING",
}


def _price_id_for_period(settings: Settings, period: BillingPeriod) -> str:
    price_id = getattr(settings, _PRICE_SETTING_BY_PERIOD[period]).strip()
    if not price_id:
        raise ValueError(f"{_PRICE_ENV_VAR_BY_PERIOD[period]} is not configured")
    return price_id


def _configure_stripe(settings: Settings) -> None:
    key = settings.stripe_secret_key.strip()
    if not key:
        raise ValueError("STRIPE_SECRET_KEY is not configured")
    stripe.api_key = key


def _is_no_such_customer_error(exc: stripe.InvalidRequestError) -> bool:
    return "No such customer" in str(exc)


def _map_subscription_status(status: str) -> tuple[str, str]:
    if status in ("active", "trialing"):
        access = "trial" if status == "trialing" else "paid"
        payment = "trialing" if status == "trialing" else "active"
        return payment, access
    if status in ("past_due", "unpaid"):
        return status, "blocked"
    if status in ("canceled", "incomplete_expired"):
        return "canceled", "blocked"
    return "incomplete", "blocked"


def _create_stripe_checkout_sync(
    *,
    settings: Settings,
    user_id: str,
    email: str | None,
    customer_id: str | None,
    account_email: str | None,
    period: BillingPeriod,
) -> tuple[str, str]:
    """Returns (checkout_url, stripe_customer_id)."""
    _configure_stripe(settings)
    price_id = _price_id_for_period(settings, period)

    if not customer_id:
        customer = stripe.Customer.create(
            email=email or account_email,
            metadata={"supabase_user_id": user_id},
        )
        customer_id = customer.id

    subscription_data: dict[str, Any] = {}
    if settings.trial_period_days > 0:
        subscription_data["trial_period_days"] = settings.trial_period_days

    def _start_session(customer: str) -> Any:
        return stripe.checkout.Session.create(
            mode="subscription",
            customer=customer,
            line_items=[{"price": price_id, "quantity": 1}],
            success_url=settings.stripe_checkout_success_url,
            cancel_url=settings.stripe_checkout_cancel_url,
            client_reference_id=user_id,
            metadata={"supabase_user_id": user_id},
            subscription_data=subscription_data or None,
        )

    try:
        session = _start_session(customer_id)
    except stripe.InvalidRequestError as exc:
        # The stored customer id no longer exists on this Stripe account/mode
        # (e.g. a key rotation) -- create a fresh one and retry instead of 500ing.
        if not _is_no_such_customer_error(exc):
            raise
        customer = stripe.Customer.create(
            email=email or account_email,
            metadata={"supabase_user_id": user_id},
        )
        customer_id = customer.id
        session = _start_session(customer_id)

    if not session.url:
        raise RuntimeError("Stripe Checkout session did not return a URL")
    return session.url, customer_id


def _retrieve_subscription_sync(*, settings: Settings, subscription_id: str) -> Any:
    """Fetch the current subscription state from Stripe, bypassing whatever an
    individual webhook event's payload claims. Stripe does not guarantee webhook
    delivery order, so the event is only a trigger to re-check state, never the
    source of that state.
    """
    _configure_stripe(settings)
    return stripe.Subscription.retrieve(subscription_id)


def _create_portal_session_sync(
    *,
    settings: Settings,
    customer_id: str,
    return_url: str,
) -> str:
    _configure_stripe(settings)
    session = stripe.billing_portal.Session.create(
        customer=customer_id,
        return_url=return_url,
    )
    if not session.url:
        raise RuntimeError("Stripe Billing Portal session did not return a URL")
    return session.url


class StripeService:
    def __init__(self, settings: Settings, accounts: UserAccountsStore) -> None:
        self._settings = settings
        self._accounts = accounts

    @classmethod
    def from_settings(
        cls,
        settings: Settings,
        accounts: UserAccountsStore | None,
    ) -> StripeService | None:
        if not settings.stripe_secret_key.strip() or accounts is None:
            return None
        return cls(settings, accounts)

    async def create_checkout_session(
        self, *, user_id: str, email: str | None, period: BillingPeriod = "monthly"
    ) -> str:
        account = await self._accounts.ensure_account(user_id)
        customer_id = account.get("stripe_customer_id")

        checkout_url, new_customer_id = await asyncio.to_thread(
            _create_stripe_checkout_sync,
            settings=self._settings,
            user_id=user_id,
            email=email,
            customer_id=str(customer_id) if customer_id else None,
            account_email=account.get("email"),
            period=period,
        )
        if not customer_id and new_customer_id:
            await self._accounts.set_stripe_customer_id(user_id, new_customer_id)
        return checkout_url

    async def create_portal_session(self, user_id: str) -> str:
        account = await self._accounts.ensure_account(user_id)
        customer_id = account.get("stripe_customer_id")
        if not customer_id:
            raise ValueError("No Stripe customer on file; complete checkout first")
        return_url = self._settings.stripe_portal_return_url.strip()
        if not return_url:
            raise ValueError("STRIPE_PORTAL_RETURN_URL is not configured")
        try:
            return await asyncio.to_thread(
                _create_portal_session_sync,
                settings=self._settings,
                customer_id=str(customer_id),
                return_url=return_url,
            )
        except stripe.InvalidRequestError as exc:
            if not _is_no_such_customer_error(exc):
                raise
            # Stale customer id (e.g. a Stripe key rotation) -- clear it so the
            # next attempt goes through checkout instead of repeating this 500.
            await self._accounts.set_stripe_customer_id(user_id, None)
            raise ValueError("No Stripe customer on file; complete checkout first") from exc

    async def handle_webhook(
        self,
        payload: bytes,
        signature: str | None,
    ) -> dict[str, str]:
        secret = self._settings.stripe_webhook_secret.strip()
        if not secret:
            raise ValueError("STRIPE_WEBHOOK_SECRET is not configured")
        if not signature:
            raise ValueError("Missing Stripe-Signature header")
        try:
            event = stripe.Webhook.construct_event(payload, signature, secret)
        except stripe.SignatureVerificationError as exc:
            raise ValueError(f"Invalid Stripe webhook signature: {exc}") from exc

        if not await self._accounts.claim_stripe_event(event.id, event.type):
            logger.info(
                "Skipping already-processed Stripe webhook event %s (%s)",
                event.id,
                event.type,
            )
            return {"ok": "true"}

        try:
            await self._dispatch_event(event)
        except Exception:
            # Don't let a failed dispatch permanently consume the idempotency
            # slot -- release it so Stripe's retry can reprocess this event.
            await self._accounts.release_stripe_event(event.id)
            raise
        return {"ok": "true"}

    async def _dispatch_event(self, event: stripe.Event) -> None:
        etype = event.type
        data = event.data.object

        if etype == "checkout.session.completed":
            session = data
            user_id = session.get("client_reference_id") or (session.get("metadata") or {}).get(
                "supabase_user_id"
            )
            customer_id = session.get("customer")
            subscription_id = session.get("subscription")
            if user_id and customer_id:
                await self._accounts.apply_stripe_checkout_completed(
                    user_id=str(user_id),
                    stripe_customer_id=str(customer_id),
                    stripe_subscription_id=str(subscription_id) if subscription_id else None,
                    trial_days=self._settings.trial_period_days,
                )
            return

        if etype in ("customer.subscription.updated", "customer.subscription.deleted"):
            sub = data
            customer_id = sub.get("customer")
            subscription_id = sub.get("id")
            if not customer_id or not subscription_id:
                return
            payload_status = sub.get("status", "canceled")
            if etype == "customer.subscription.deleted":
                payload_status = "canceled"
            await self._apply_live_subscription_state(
                customer_id=str(customer_id),
                subscription_id=str(subscription_id),
                event_id=str(event.id),
                event_type=etype,
                payload_status=str(payload_status),
            )
            return

        if etype == "invoice.payment_failed":
            invoice = data
            customer_id = invoice.get("customer")
            subscription_id = invoice.get("subscription")
            if not customer_id or not subscription_id:
                logger.debug(
                    "Stripe invoice.payment_failed %s for customer %s has no associated "
                    "subscription; nothing to re-fetch",
                    event.id,
                    customer_id,
                )
                return
            await self._apply_live_subscription_state(
                customer_id=str(customer_id),
                subscription_id=str(subscription_id),
                event_id=str(event.id),
                event_type=etype,
                payload_status=None,
            )
            return

        logger.debug("Unhandled Stripe event type: %s", etype)

    async def _apply_live_subscription_state(
        self,
        *,
        customer_id: str,
        subscription_id: str,
        event_id: str,
        event_type: str,
        payload_status: str | None,
    ) -> None:
        """Re-fetch the subscription from Stripe and apply that state.

        This ignores the webhook event's own status/timestamp entirely (Stripe's
        recommended approach to unordered delivery): whatever Stripe reports as the
        subscription's *current* state right now is what gets applied, regardless of
        what triggered this dispatch or in what order retries land. A stale event is
        therefore never a silent no-op -- if the live state disagrees with what the
        event payload claimed, that mismatch is logged.
        """
        fetched = await asyncio.to_thread(
            _retrieve_subscription_sync,
            settings=self._settings,
            subscription_id=subscription_id,
        )
        fetched_status = str(fetched.get("status"))
        if payload_status is not None and fetched_status != payload_status:
            logger.info(
                "Stripe event %s (%s) carried status=%s for subscription %s, but a live "
                "fetch returned status=%s; applying the live status and discarding the "
                "event payload's status as stale.",
                event_id,
                event_type,
                payload_status,
                subscription_id,
                fetched_status,
            )
        payment_status, access_status = _map_subscription_status(fetched_status)
        await self._accounts.apply_subscription_update(
            stripe_customer_id=customer_id,
            stripe_subscription_id=subscription_id,
            payment_status=payment_status,
            access_status=access_status,
        )
