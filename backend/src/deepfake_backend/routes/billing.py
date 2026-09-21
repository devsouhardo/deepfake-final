from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import HTMLResponse

from ..auth import AuthUser, get_current_user
from ..billing.stripe_service import BillingPeriod, StripeService
from ..contracts import CheckoutSessionResponse
from ..config import Settings, get_settings
from ..deps import get_stripe_service

router = APIRouter()


def _billing_return_html(title: str, message: str) -> str:
    return f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>{title}</title>
  <style>
    body {{
      font-family: system-ui, sans-serif;
      background: #0d1520;
      color: #e2e8f0;
      display: grid;
      place-items: center;
      min-height: 100vh;
      margin: 0;
      padding: 24px;
    }}
    main {{
      max-width: 420px;
      text-align: center;
      line-height: 1.5;
    }}
    h1 {{ color: #07c7aa; font-size: 1.25rem; }}
    p {{ color: #94a3b8; }}
  </style>
</head>
<body>
  <main>
    <h1>{title}</h1>
    <p>{message}</p>
  </main>
</body>
</html>"""


@router.get("/billing/return/success", response_class=HTMLResponse)
async def billing_return_success() -> HTMLResponse:
    return HTMLResponse(
        _billing_return_html(
            "Payment received",
            "Close this tab and return to the ODIN extension.",
        )
    )


@router.get("/billing/return/cancel", response_class=HTMLResponse)
async def billing_return_cancel() -> HTMLResponse:
    return HTMLResponse(
        _billing_return_html(
            "Checkout canceled",
            "Return to the ODIN extension to try again.",
        )
    )


@router.get("/billing/return/portal", response_class=HTMLResponse)
async def billing_return_portal() -> HTMLResponse:
    return HTMLResponse(
        _billing_return_html(
            "Billing updated",
            "Close this tab and return to the ODIN extension.",
        )
    )


@router.post("/v1/billing/checkout-session", response_model=CheckoutSessionResponse)
async def billing_checkout_session(
    period: BillingPeriod = "monthly",
    user: AuthUser = Depends(get_current_user),
    stripe_svc: StripeService | None = Depends(get_stripe_service),
    settings: Settings = Depends(get_settings),
) -> CheckoutSessionResponse:
    if period == "testing" and not settings.billing_testing_period_enabled:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="testing billing period is disabled",
        )
    if stripe_svc is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="stripe is not configured",
        )
    email = user.claims.get("email")
    if isinstance(email, str):
        email = email.strip() or None
    else:
        email = None
    try:
        url = await stripe_svc.create_checkout_session(
            user_id=user.user_id,
            email=email,
            period=period,
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    return CheckoutSessionResponse(url=url)


@router.post("/v1/billing/portal-session", response_model=CheckoutSessionResponse)
async def billing_portal_session(
    user: AuthUser = Depends(get_current_user),
    stripe_svc: StripeService | None = Depends(get_stripe_service),
) -> CheckoutSessionResponse:
    if stripe_svc is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="stripe is not configured",
        )
    try:
        url = await stripe_svc.create_portal_session(user.user_id)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    return CheckoutSessionResponse(url=url)


@router.post("/v1/webhooks/stripe")
async def stripe_webhook(
    request: Request,
    stripe_svc: StripeService | None = Depends(get_stripe_service),
) -> dict[str, str]:
    if stripe_svc is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="stripe is not configured",
        )
    payload = await request.body()
    signature = request.headers.get("Stripe-Signature")
    try:
        return await stripe_svc.handle_webhook(payload, signature)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
