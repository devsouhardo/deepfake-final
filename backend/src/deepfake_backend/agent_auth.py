"""Google-signed ID tokens for authenticated backend -> agent Cloud Run calls.

On Cloud Run the agent runs with --ingress=all --no-allow-unauthenticated, so
every request needs an Authorization: Bearer <ID token> header whose audience
is the agent's base URL. Minting is a blocking network call, so the token is
cached in-process and only refreshed once it's close to expiry.
"""

from __future__ import annotations

import asyncio
import time

import jwt
from google.auth.transport.requests import Request as GoogleAuthRequest
from google.oauth2 import id_token as google_id_token

from .config import Settings

_REFRESH_MARGIN_SECONDS = 60

_cache_lock = asyncio.Lock()
_cached_audience: str | None = None
_cached_token: str | None = None
_cached_exp: float = 0.0


def _mint_id_token(audience: str) -> str:
    return google_id_token.fetch_id_token(GoogleAuthRequest(), audience)


def _token_exp(token: str) -> float:
    claims = jwt.decode(token, options={"verify_signature": False})
    return float(claims.get("exp", 0))


async def get_agent_id_token(audience: str) -> str:
    """Return a cached Google-signed ID token for `audience`, minting/refreshing as needed."""
    global _cached_audience, _cached_token, _cached_exp
    now = time.time()
    if (
        _cached_token is not None
        and _cached_audience == audience
        and now < _cached_exp - _REFRESH_MARGIN_SECONDS
    ):
        return _cached_token

    async with _cache_lock:
        now = time.time()
        if (
            _cached_token is not None
            and _cached_audience == audience
            and now < _cached_exp - _REFRESH_MARGIN_SECONDS
        ):
            return _cached_token
        token = await asyncio.to_thread(_mint_id_token, audience)
        _cached_audience = audience
        _cached_token = token
        _cached_exp = _token_exp(token)
        return token


async def agent_auth_headers(settings: Settings) -> dict[str, str] | None:
    """Authorization header for a backend->agent call, or None when auth is disabled."""
    if not settings.agent_auth_enabled:
        return None
    audience = settings.agent_base_url.rstrip("/")
    token = await get_agent_id_token(audience)
    return {"Authorization": f"Bearer {token}"}
