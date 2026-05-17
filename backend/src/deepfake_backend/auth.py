from __future__ import annotations

from dataclasses import dataclass
from functools import lru_cache
from typing import Any

import jwt
from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from jwt import PyJWKClient

from .config import Settings, get_settings

_bearer = HTTPBearer(auto_error=False)

_DECODE_OPTIONS = {"require": ["sub", "exp"]}


@dataclass(frozen=True)
class AuthUser:
    user_id: str
    email: str | None
    phone: str | None
    user_metadata: dict[str, Any]
    claims: dict[str, Any]


def _jwks_url(settings: Settings) -> str:
    base = settings.supabase_url.strip().rstrip("/")
    if not base:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="SUPABASE_URL is required to verify asymmetric JWTs (ES256)",
        )
    return f"{base}/auth/v1/.well-known/jwks.json"


@lru_cache(maxsize=4)
def _get_jwk_client(jwks_url: str) -> PyJWKClient:
    return PyJWKClient(jwks_url, cache_keys=True)


def _decode_supabase_token(token: str, settings: Settings) -> dict[str, Any]:
    try:
        header = jwt.get_unverified_header(token)
    except jwt.InvalidTokenError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid token",
        ) from exc

    alg = header.get("alg", "HS256")

    try:
        if alg == "HS256":
            secret = settings.supabase_jwt_secret.strip()
            if not secret:
                raise HTTPException(
                    status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                    detail="Authentication is not configured (SUPABASE_JWT_SECRET missing)",
                )
            return jwt.decode(
                token,
                secret,
                algorithms=["HS256"],
                audience="authenticated",
                options=_DECODE_OPTIONS,
            )

        # Supabase JWT Signing Keys (e.g. ES256) — user sessions use asymmetric alg
        jwks_url = _jwks_url(settings)
        signing_key = _get_jwk_client(jwks_url).get_signing_key_from_jwt(token)
        return jwt.decode(
            token,
            signing_key.key,
            algorithms=[alg],
            audience="authenticated",
            options=_DECODE_OPTIONS,
        )
    except HTTPException:
        raise
    except jwt.ExpiredSignatureError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token expired",
        ) from exc
    except jwt.InvalidTokenError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid token",
        ) from exc


def claims_to_auth_user(claims: dict[str, Any]) -> AuthUser:
    sub = claims.get("sub")
    if not isinstance(sub, str) or not sub:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Token missing sub")
    user_metadata = claims.get("user_metadata")
    if not isinstance(user_metadata, dict):
        user_metadata = {}
    phone = claims.get("phone")
    if phone is None:
        phone = user_metadata.get("phone")
    email = claims.get("email")
    if email is None:
        email = user_metadata.get("email")
    return AuthUser(
        user_id=sub,
        email=str(email) if email else None,
        phone=str(phone) if phone else None,
        user_metadata=user_metadata,
        claims=claims,
    )


async def get_optional_auth_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(_bearer),
    settings: Settings = Depends(get_settings),
) -> AuthUser | None:
    if credentials is None or credentials.scheme.lower() != "bearer":
        return None
    claims = _decode_supabase_token(credentials.credentials, settings)
    return claims_to_auth_user(claims)


def phone_from_claims(claims: dict[str, Any]) -> tuple[str | None, bool]:
    phone = claims.get("phone")
    if isinstance(phone, str) and phone.strip():
        verified = bool(
            claims.get("phone_confirmed")
            or claims.get("phone_verified")
        )
        return phone.strip(), verified
    user_metadata = claims.get("user_metadata")
    if isinstance(user_metadata, dict):
        meta_phone = user_metadata.get("phone")
        if isinstance(meta_phone, str) and meta_phone.strip():
            verified = bool(
                user_metadata.get("phone_verified")
                or user_metadata.get("phone_confirmed_at")
            )
            return meta_phone.strip(), verified
    return None, False


async def require_auth_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(_bearer),
    settings: Settings = Depends(get_settings),
) -> AuthUser:
    if settings.user_db_enabled and not settings.auth_enabled and not settings.supabase_url.strip():
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="USER_DB_ENABLED requires SUPABASE_JWT_SECRET or SUPABASE_URL",
        )
    if credentials is None or credentials.scheme.lower() != "bearer":
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authorization Bearer token required",
            headers={"WWW-Authenticate": "Bearer"},
        )
    claims = _decode_supabase_token(credentials.credentials, settings)
    return claims_to_auth_user(claims)


async def get_current_user(
    request: Request,
    credentials: HTTPAuthorizationCredentials | None = Depends(_bearer),
    settings: Settings = Depends(get_settings),
) -> AuthUser:
    del request
    return await require_auth_user(credentials, settings)


async def resolve_user_id(
    body_user_id: str | None,
    auth_user: AuthUser | None,
    *,
    settings: Settings,
) -> str:
    if auth_user is not None:
        return auth_user.user_id
    if settings.user_db_enabled:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authorization Bearer token required",
        )
    if body_user_id and body_user_id.strip():
        return body_user_id.strip()
    raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="user_id required")
