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
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any

import httpx

from .agent_auth import agent_auth_headers
from .config import Settings
from .redis_store import (
    JobStore,
    _gemini_call_count_from_response_text,
    complete_agent_job_and_maybe_delete_frames,
)

if TYPE_CHECKING:
    from google.cloud.pubsub_v1.subscriber.futures import StreamingPullFuture
    from google.cloud.pubsub_v1.subscriber.message import Message

logger = logging.getLogger(__name__)

# Ceiling on one agent call. The agent has its own internal budget derived from this
# same number (agent/src/deepfake_grid_analyzer/config.py:_parse_request_deadline_seconds,
# mirrored there as _AGENT_TIMEOUT_SECONDS_UPSTREAM since agent and backend share no
# runtime dependency to import this constant across):
#
#     REQUEST_DEADLINE_SECONDS + REQUEST_TIMEOUT_SECONDS + RESPONSE_WRITE_MARGIN_SECONDS
#         <= _AGENT_TIMEOUT_SECONDS
#
# i.e. the agent stops *starting* new Gemini retry/fallback/repair attempts early enough
# that even the attempt already in flight (bounded by its own REQUEST_TIMEOUT_SECONDS,
# default 90s) can finish and the response can be written back (5s margin) before this
# deadline fires and we redeliver on top of a still-running agent request (#82). Raising
# this value without also raising the agent's REQUEST_DEADLINE_SECONDS just gives the
# agent more idle slack; lowering it without checking the agent's budget can make the
# backend give up before the agent's own deadline would have.
_AGENT_TIMEOUT_SECONDS = 130.0

# Explicit connection-pool sizing for the shared backend->agent client (#90) --
# documented and intentional rather than httpx's implicit defaults. This is a
# single Cloud Run backend instance's pool to its one agent service, so these
# are generous but bounded; they are NOT a per-call timeout (each call site
# passes its own `timeout=` explicitly, see _AGENT_TIMEOUT_SECONDS above and
# the audio call site in routes/videos.py -- a shared client must never mean a
# shared timeout).
_AGENT_CLIENT_MAX_CONNECTIONS = 20
_AGENT_CLIENT_MAX_KEEPALIVE_CONNECTIONS = 20
_AGENT_CLIENT_KEEPALIVE_EXPIRY_SECONDS = 30.0

_agent_client: httpx.AsyncClient | None = None
_agent_client_lock = asyncio.Lock()


async def get_agent_client(agent_base_url: str) -> httpx.AsyncClient:
    """Return the process-wide backend->agent AsyncClient, creating it on first use.

    One pooled client for the life of the process instead of a fresh
    `httpx.AsyncClient` per job (#90): every backend->agent call reuses warm
    TCP/TLS connections instead of paying a fresh handshake each time --
    measured backend->agent latency (PRODUCTION_READINESS_PLAN.md Phase 3) is
    p50 1858ms / p95 2282ms, and a handshake is a meaningful fraction of that.

    Created lazily and idempotently under a lock rather than only in
    `main.py`'s lifespan startup, so a caller that never went through the app
    lifespan (direct `process_job` calls in tests, or the local Pub/Sub pull
    loop) still gets a shared, working client rather than crashing or silently
    falling back to a per-call client. `main.py` also calls this eagerly at
    startup so the first real request pays no extra latency for it.

    `base_url` is deliberately fixed at first construction and every call site
    below posts a path relative to it -- matching the one real
    `AGENT_BASE_URL` a given backend process talks to for its whole lifetime.
    """
    global _agent_client
    if _agent_client is not None:
        return _agent_client
    async with _agent_client_lock:
        if _agent_client is None:
            _agent_client = httpx.AsyncClient(
                base_url=agent_base_url.rstrip("/"),
                limits=httpx.Limits(
                    max_connections=_AGENT_CLIENT_MAX_CONNECTIONS,
                    max_keepalive_connections=_AGENT_CLIENT_MAX_KEEPALIVE_CONNECTIONS,
                    keepalive_expiry=_AGENT_CLIENT_KEEPALIVE_EXPIRY_SECONDS,
                ),
            )
    return _agent_client


async def close_agent_client() -> None:
    """Close the shared client exactly once. Idempotent and safe to call even
    if the client was never created (e.g. a lifespan shutdown after a process
    that never handled a job). Resets the module global first so no other
    coroutine can observe or reuse a closed client -- the classic "second scan
    after startup fails" symptom of a prematurely/partially torn-down shared
    client (#90's total-blast-radius risk)."""
    global _agent_client
    if _agent_client is not None:
        client, _agent_client = _agent_client, None
        await client.aclose()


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

    # Capture the day key once, at reservation time, and thread it through every
    # adjust_gemini_quota call below instead of letting each one recompute "today"
    # independently. A job that reserves right before the UTC day boundary and
    # reconciles right after it must still true up the day it actually reserved
    # against -- recomputing at reconcile time would touch the new day's counter
    # instead, permanently inflating the reserving day by 1 and risking driving
    # the fresh day's counter negative (#91).
    quota_day = datetime.now(tz=UTC).strftime("%Y-%m-%d")

    if not await job_store.try_acquire_gemini_quota(quota_day):
        return False

    if not await job_store.claim_job(job_id):
        # Lost the claim race to a concurrent/redelivered handler of the same
        # job id: no agent call happens on this path, so the reservation this
        # call just took above corresponds to zero real Gemini calls.
        await job_store.adjust_gemini_quota(-1, quota_day)
        return True

    try:
        payload = json.loads(data["agent_payload"])
    except (json.JSONDecodeError, KeyError) as exc:
        # Poison job hash: no agent call was ever attempted, so the reservation
        # corresponds to zero real Gemini calls, and retrying would just hit the
        # same malformed data forever -- fail now instead of looping to the
        # dead-letter backstop.
        logger.error("malformed job payload for job %s, failing: %s", job_id, exc)
        await job_store.adjust_gemini_quota(-1, quota_day)
        await job_store.mark_job_failed(job_id, f"malformed job payload: {exc}")
        return True

    try:
        client = await get_agent_client(agent_base_url)
        headers = await agent_auth_headers(settings)
        post_kwargs: dict[str, Any] = {"json": payload, "timeout": _AGENT_TIMEOUT_SECONDS}
        if headers:
            post_kwargs["headers"] = headers
        resp = await client.post("/v1/analyze/batch/s3", **post_kwargs)
    except Exception as exc:  # pragma: no cover - network
        logger.warning("agent call failed for job %s, will retry: %s", job_id, exc)
        await job_store.revert_job_to_queued(job_id)
        # No HTTP response at all, so there is no reported call count to
        # reconcile against; release the full reservation rather than let a
        # transient network failure inflate the daily counter on redelivery.
        await job_store.adjust_gemini_quota(-1, quota_day)
        return False

    if resp.status_code == 429:
        await job_store.revert_job_to_queued(job_id)
        call_count = _gemini_call_count_from_response_text(resp.text)
        await job_store.adjust_gemini_quota(call_count - 1, quota_day)
        # #111: accumulate into the job's own lifetime total too, not just the
        # quota counter -- a failed/redelivered attempt's real calls must stay
        # visible via GET /v1/jobs/{id}, not only in the agent's Cloud Run logs.
        await job_store.record_gemini_calls(job_id, call_count)
        return False
    if resp.status_code != 200:
        logger.warning(
            "agent HTTP %s for job %s, will retry: %s", resp.status_code, job_id, resp.text[:500]
        )
        await job_store.revert_job_to_queued(job_id)
        # The agent still reports how many real Gemini calls it burned before
        # failing (e.g. exhausting its own model/fallback retries), so a failed
        # job that consumed real quota still counts toward the daily budget.
        call_count = _gemini_call_count_from_response_text(resp.text)
        await job_store.adjust_gemini_quota(call_count - 1, quota_day)
        await job_store.record_gemini_calls(job_id, call_count)
        return False

    # From here on the agent has already returned 200: a real Gemini call (or
    # calls) already happened for this batch. Nothing past this point may
    # revert_job_to_queued -- that would make Pub/Sub redelivery call the agent
    # a second time for the same frames at full cost. Any failure here is
    # terminal (mark_job_failed), never retryable.
    try:
        call_count = _gemini_call_count_from_response_text(resp.text)
        await job_store.adjust_gemini_quota(call_count - 1, quota_day)
        await job_store.record_gemini_calls(job_id, call_count)
        body = json.loads(resp.text)
        await complete_agent_job_and_maybe_delete_frames(job_store, job_id, payload, body, settings)
    except Exception as exc:
        logger.error(
            "post-agent-call failure for job %s, marking failed (not requeuing -- "
            "the agent already ran for this batch): %s",
            job_id,
            exc,
        )
        await job_store.mark_job_failed(job_id, f"post-processing error: {exc}")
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
    message: Message,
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


def start_local_pull(job_store: JobStore, settings: Settings) -> StreamingPullFuture:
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


def stop_local_pull(future: StreamingPullFuture) -> None:
    future.cancel()
    try:
        future.result(timeout=5)
    except Exception:
        pass
