from __future__ import annotations

from datetime import UTC, datetime, timedelta

import jwt
import pytest
from fastapi import HTTPException

from deepfake_backend.auth import (
    claims_to_auth_user,
    phone_from_claims,
    require_auth_user,
)
from deepfake_backend.config import Settings


def _token(
    secret: str,
    *,
    sub: str = "11111111-1111-1111-1111-111111111111",
    exp_delta_hours: float = 1,
    **claims: object,
) -> str:
    payload = {
        "sub": sub,
        "exp": datetime.now(tz=UTC) + timedelta(hours=exp_delta_hours),
        "aud": "authenticated",
        **claims,
    }
    return jwt.encode(payload, secret, algorithm="HS256")


@pytest.mark.asyncio
async def test_require_auth_user_valid_token() -> None:
    secret = "test-jwt-secret"
    settings = Settings(supabase_jwt_secret=secret)
    token = _token(secret, phone="+15551234567", phone_confirmed=True)

    class Cred:
        scheme = "Bearer"
        credentials = token

    user = await require_auth_user(Cred(), settings)  # type: ignore[arg-type]
    assert user.user_id == "11111111-1111-1111-1111-111111111111"
    assert user.phone == "+15551234567"


@pytest.mark.asyncio
async def test_require_auth_user_expired() -> None:
    secret = "test-jwt-secret"
    settings = Settings(supabase_jwt_secret=secret)
    token = _token(secret, exp_delta_hours=-1)

    class Cred:
        scheme = "Bearer"
        credentials = token

    with pytest.raises(HTTPException) as exc:
        await require_auth_user(Cred(), settings)  # type: ignore[arg-type]
    assert exc.value.status_code == 401


def test_phone_from_claims_metadata() -> None:
    claims = {
        "sub": "user-1",
        "user_metadata": {"phone": "+19998887777", "phone_verified": True},
    }
    user = claims_to_auth_user(claims)
    phone, verified = phone_from_claims(claims)
    assert phone == "+19998887777"
    assert verified is True
    assert user.email is None
