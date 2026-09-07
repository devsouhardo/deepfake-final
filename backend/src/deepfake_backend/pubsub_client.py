"""Publish job ids to Pub/Sub, and verify Pub/Sub's OIDC push requests.

Replaces the old Redis Lua round-robin dequeue (`df:users:active` +
`df:user:{id}:jobs` + `_FAIR_DEQUEUE_LUA`). That script did per-user
round-robin so one heavy user's backlog couldn't starve another's queue.
Plain Pub/Sub has no equivalent for a topic with no ordering keys, and this
migration drops that fairness deliberately rather than reimplementing it:
push delivery already spreads work across independently-scaled Cloud Run
instances instead of one shared consumer loop, so one user's jobs no longer
monopolize the only worker the way they could when a single poller round-robins
a fixed queue. If per-user fairness is needed again, revisit with per-user
Pub/Sub ordering keys + subscriber flow control — out of scope here.
"""

from __future__ import annotations

import asyncio
import logging
from functools import lru_cache

from fastapi import HTTPException, status
from google.auth.transport import requests as google_auth_requests
from google.oauth2 import id_token as google_id_token

from .config import Settings

logger = logging.getLogger(__name__)

# Reused across calls: verify_oauth2_token caches Google's public certs on this.
_google_auth_request = google_auth_requests.Request()


@lru_cache
def _publisher_client():
    from google.cloud import pubsub_v1

    return pubsub_v1.PublisherClient()


async def publish_job(job_id: str, settings: Settings) -> None:
    """Publish `job_id` to the topic the push subscription fans out from."""
    if not settings.pubsub_project_id:
        raise RuntimeError("PUBSUB_PROJECT_ID is not configured")
    client = _publisher_client()
    topic_path = client.topic_path(settings.pubsub_project_id, settings.pubsub_topic)
    future = client.publish(topic_path, job_id.encode("utf-8"))
    await asyncio.get_event_loop().run_in_executor(None, future.result)


def verify_pubsub_push_request(authorization: str | None, *, audience: str, settings: Settings) -> None:
    """Raise 401/503 unless `authorization` is a valid OIDC token minted for our push subscription.

    `audience` is the expected token audience for the specific push subscription making this
    call — each push subscription signs its OIDC token with its own `push-auth-token-audience`
    (its own URL), so the main route and the dead-letter route pass different values here.

    Checks both the token signature/audience (via Google's public certs) and that the
    token's principal is the exact service account our subscription is configured to sign
    with — an audience match alone would accept a token minted for the same URL by any
    other Google-authenticated caller.
    """
    if not audience or not settings.pubsub_push_service_account:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "Pub/Sub push is not configured")
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "missing bearer token")
    token = authorization.removeprefix("Bearer ").strip()
    try:
        claims = google_id_token.verify_oauth2_token(token, _google_auth_request, audience=audience)
    except Exception as exc:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "invalid Pub/Sub push token") from exc
    if claims.get("email") != settings.pubsub_push_service_account or not claims.get("email_verified"):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "unexpected token principal")
