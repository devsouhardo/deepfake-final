"""Run a queued job through the analysis pipeline.

`process_job` is the one copy of the pipeline (quota check -> claim -> call agent
-> record result -> delete frames) that both the Pub/Sub push route
(`routes/jobs.py`) and the local-dev pull loop below call — there is no second
copy of this logic anywhere.
"""

from __future__ import annotations

import asyncio
import json
import logging
from typing import TYPE_CHECKING, Any

import httpx

from .agent_auth import agent_auth_headers
from .config import Settings
from .redis_store import JobStore, complete_agent_job_and_maybe_delete_frames

if TYPE_CHECKING:
    from google.cloud.pubsub_v1.subscriber.futures import StreamingPullFuture
    from google.cloud.pubsub_v1.subscriber.message import Message

logger = logging.getLogger(__name__)

_AGENT_TIMEOUT_SECONDS = 130.0


async def process_job(
    job_store: JobStore,
    job_id: str,
    *,
    agent_base_url: str,
    settings: Settings,
) -> bool:
    """Run one job to a terminal state, or bail out for the caller to retry.

    Returns True once the job is done (or was already handled by a previous or
    concurrent delivery of the same job id) — the caller should ack. Returns
    False for a retryable condition (Gemini's daily quota is exhausted, or the
    agent call itself failed) — the caller should signal Pub/Sub to redeliver.

    Idempotent under Pub/Sub's at-least-once delivery: `claim_job` is an atomic
    queued->running compare-and-set, so a redelivered or concurrently-delivered
    message for a job that is already running/completed/failed is a no-op here
    rather than a second Gemini call.
    """
    data = await job_store.get_job(job_id)
    if not data or data.get("status") != "queued":
        return True

    if not await job_store.try_acquire_gemini_quota():
        return False

    if not await job_store.claim_job(job_id):
        return True

    payload = json.loads(data["agent_payload"])
    try:
        async with httpx.AsyncClient(
            base_url=agent_base_url.rstrip("/"), timeout=_AGENT_TIMEOUT_SECONDS
        ) as client:
            headers = await agent_auth_headers(settings)
            post_kwargs: dict[str, Any] = {"json": payload}
            if headers:
                post_kwargs["headers"] = headers
            resp = await client.post("/v1/analyze/batch/s3", **post_kwargs)
    except Exception as exc:  # pragma: no cover - network
        logger.warning("agent call failed for job %s, will retry: %s", job_id, exc)
        await job_store.revert_job_to_queued(job_id)
        return False

    if resp.status_code == 429:
        await job_store.revert_job_to_queued(job_id)
        return False
    if resp.status_code != 200:
        logger.warning(
            "agent HTTP %s for job %s, will retry: %s", resp.status_code, job_id, resp.text[:500]
        )
        await job_store.revert_job_to_queued(job_id)
        return False

    body = json.loads(resp.text)
    await complete_agent_job_and_maybe_delete_frames(job_store, job_id, payload, body, settings)
    return True


async def mark_dead_lettered(job_store: JobStore, job_id: str) -> None:
    """Terminal disposition for a job whose message exhausted Pub/Sub's retries.

    Called from the dead-letter push route once the main subscription's
    max-delivery-attempts is hit, so a poison job doesn't sit at status
    "queued" forever with nothing left retrying it.
    """
    data = await job_store.get_job(job_id)
    if data and data.get("status") not in {"completed", "failed"}:
        await job_store.mark_job_failed(job_id, "exceeded max Pub/Sub delivery attempts (dead-lettered)")


def handle_local_pull_message(
    message: "Message",
    job_store: JobStore,
    settings: Settings,
    loop: asyncio.AbstractEventLoop,
) -> None:
    """Callback run by the google-cloud-pubsub subscriber thread for each pulled message."""
    job_id = message.data.decode("utf-8")
    try:
        handled = asyncio.run_coroutine_threadsafe(
            process_job(job_store, job_id, agent_base_url=settings.agent_base_url, settings=settings),
            loop,
        ).result(timeout=_AGENT_TIMEOUT_SECONDS + 40)
    except Exception:
        logger.exception("local pull handling failed for job %s", job_id)
        message.nack()
        return
    message.ack() if handled else message.nack()


def start_local_pull(job_store: JobStore, settings: Settings) -> "StreamingPullFuture":
    """Local-dev fallback: stream-pull instead of push.

    Pub/Sub push needs a publicly reachable URL, which a laptop doesn't have.
    Locally (PUBSUB_LOCAL_PULL=true, pointed at the Pub/Sub emulator via
    PUBSUB_EMULATOR_HOST), the backend pulls from a subscription instead and
    runs every message through the exact same `process_job` the push route
    uses — this is a genuine streaming gRPC subscription, not a Redis poll
    loop on a timer.
    """
    from google.cloud import pubsub_v1

    loop = asyncio.get_event_loop()
    subscriber = pubsub_v1.SubscriberClient()
    sub_path = subscriber.subscription_path(settings.pubsub_project_id, settings.pubsub_local_subscription)
    future = subscriber.subscribe(
        sub_path,
        callback=lambda message: handle_local_pull_message(message, job_store, settings, loop),
    )
    logger.info("Local Pub/Sub pull loop started on %s", sub_path)
    return future


def stop_local_pull(future: "StreamingPullFuture") -> None:
    future.cancel()
    try:
        future.result(timeout=5)
    except Exception:
        pass
