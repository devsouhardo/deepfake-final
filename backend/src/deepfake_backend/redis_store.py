from __future__ import annotations

import asyncio
import base64
import json
import logging
import uuid
import zlib
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from typing import Any, Literal

import redis.asyncio as redis
from redis.asyncio.retry import Retry
from redis.backoff import ExponentialBackoff

from .check_first_store import sync_check_first_after_job
from .config import Settings, get_settings
from .pubsub_client import publish_job
from .storage import delete_objects_by_keys

logger = logging.getLogger(__name__)

KEY_RPD_DAY = "df:quota:gemini:rpd:{day}"


def _gemini_call_count_from_response_text(raw_text: str) -> int:
    """Real Gemini calls the agent reports it made for one request (#51).

    Falls back to 1 -- the provisional reservation try_acquire_gemini_quota
    already took -- when the field is missing or malformed (an older agent
    build, or a body that isn't the expected JSON shape), so a missing count
    reconciles to a no-op rather than silently releasing a reservation that
    may correspond to a real call.

    Shared by every reserve-then-reconcile caller of try_acquire_gemini_quota
    / adjust_gemini_quota (job_runner.process_job for frames, routes/videos.py's
    analyze_audio for audio, #89) so there is exactly one parser for the
    agent's gemini_call_count field, not one per caller.
    """
    try:
        body = json.loads(raw_text)
    except (json.JSONDecodeError, TypeError):
        return 1
    if not isinstance(body, dict):
        return 1
    value = body.get("gemini_call_count")
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        return 1
    return value


def _job_key(job_id: str) -> str:
    return f"df:job:{job_id}"


def _scan_batch_indices_key(video_id: str, scan_id: str) -> str:
    return f"df:scan:{video_id}:{scan_id}:batch_indices"


def _scan_batch_manifest_key(video_id: str, scan_id: str, batch_index: int) -> str:
    return f"df:scan:{video_id}:{scan_id}:batch:{batch_index}"


def _scan_progress_key(video_id: str, scan_id: str) -> str:
    return f"df:scan:{video_id}:{scan_id}:progress"


def _scan_job_ids_key(video_id: str, scan_id: str) -> str:
    return f"df:scan:{video_id}:{scan_id}:job_ids"


def _batch_job_ref_key(video_id: str, scan_id: str, batch_index: int) -> str:
    return f"df:scan:{video_id}:{scan_id}:job_for_batch:{batch_index}"


def _scan_suspicious_frames_key(video_id: str, scan_id: str) -> str:
    return f"df:scan:{video_id}:{scan_id}:suspicious_frames"


def _user_history_cache_key(user_id: str) -> str:
    return f"df:user:{user_id}:check_history"


def _check_history_events_channel(user_id: str) -> str:
    return f"df:user:{user_id}:checks:events"


def _check_history_stream_count_key(user_id: str) -> str:
    return f"df:user:{user_id}:checks:events:streams"


def _job_stream_count_key(user_id: str) -> str:
    return f"df:user:{user_id}:jobs:streams"


def _redis_resilience_kwargs(settings: Settings) -> dict[str, Any]:
    """Health-check, retry and pool-size kwargs shared by JobStore.connect (the
    real redis.from_url client) and test_redis_resilience.py (a FakeAsyncRedis
    built with the identical kwargs, so the test exercises the exact
    configuration production uses instead of a hand-rolled substitute).

    See the REDIS_HEALTH_CHECK_INTERVAL / REDIS_RETRY_ATTEMPTS / REDIS_MAX_CONNECTIONS
    fields in config.py for the Memorystore-idle-drop and --concurrency=80
    reasoning behind these defaults (#91). retry_on_error covers both a
    connection Memorystore already dropped and a socket that times out
    mid-command; retry is bounded (redis_retry_attempts, default 3, with the
    library's default fast exponential backoff) so a stale connection is
    transparently re-established without a genuine outage taking long to
    surface as a hard error on /health.
    """
    return {
        "health_check_interval": settings.redis_health_check_interval,
        "retry_on_timeout": True,
        "retry_on_error": [redis.ConnectionError, redis.TimeoutError],
        "retry": Retry(ExponentialBackoff(), settings.redis_retry_attempts),
        "max_connections": settings.redis_max_connections,
    }


class JobStore:
    def __init__(self, client: redis.Redis, settings: Settings) -> None:
        self._r = client
        self._settings = settings

    @classmethod
    async def connect(cls, settings: Settings | None = None) -> JobStore:
        settings = settings or get_settings()
        client = redis.from_url(
            settings.redis_url,
            encoding="utf-8",
            decode_responses=True,
            socket_connect_timeout=settings.redis_socket_connect_timeout,
            socket_timeout=settings.redis_socket_timeout,
            **_redis_resilience_kwargs(settings),
        )
        return cls(client, settings)

    async def close(self) -> None:
        await self._r.aclose()

    async def get_user_check_history_cache(self, user_id: str) -> list[dict[str, Any]] | None:
        raw = await self._r.get(_user_history_cache_key(user_id))
        if not raw:
            return None
        try:
            if raw.startswith("z1:"):
                payload = zlib.decompress(base64.b64decode(raw[3:]))
                parsed = json.loads(payload)
            else:
                parsed = json.loads(raw)
        except Exception:
            return None
        if not isinstance(parsed, list):
            return None
        return parsed

    async def set_user_check_history_cache(
        self,
        user_id: str,
        rows: list[dict[str, Any]],
    ) -> None:
        ttl = self._settings.history_cache_ttl_seconds
        payload = json.dumps(rows, default=str).encode()
        compressed = "z1:" + base64.b64encode(zlib.compress(payload, level=6)).decode()
        await self._r.set(
            _user_history_cache_key(user_id),
            compressed,
            ex=ttl,
        )

    async def invalidate_user_check_history_cache(self, user_id: str) -> None:
        await self._r.delete(_user_history_cache_key(user_id))

    async def publish_check_history_event(self, user_id: str, item: dict[str, Any]) -> None:
        await self._r.publish(
            _check_history_events_channel(user_id),
            json.dumps(item, default=str),
        )

    async def iter_check_history_events(
        self,
        user_id: str,
    ) -> AsyncIterator[tuple[Literal["event", "heartbeat"], dict[str, Any] | None]]:
        # Bounded like stream_job's deadline pattern (routes/jobs.py): an open
        # stream must not hold its Redis pub/sub connection and Cloud Run
        # concurrency slot forever.
        loop = asyncio.get_event_loop()
        deadline = loop.time() + self._settings.check_history_stream_seconds
        pubsub = self._r.pubsub()
        channel = _check_history_events_channel(user_id)
        await pubsub.subscribe(channel)
        try:
            while True:
                remaining = deadline - loop.time()
                if remaining <= 0:
                    return
                msg = await pubsub.get_message(ignore_subscribe_messages=True, timeout=min(30.0, remaining))
                if msg and msg.get("type") == "message":
                    raw = msg.get("data")
                    if raw:
                        try:
                            yield ("event", json.loads(raw))
                        except json.JSONDecodeError:
                            logger.warning("Invalid check history event payload for %s", user_id)
                else:
                    yield ("heartbeat", None)
        finally:
            await pubsub.unsubscribe(channel)
            await pubsub.aclose()

    async def _acquire_stream_slot(self, key: str, max_streams: int) -> bool:
        """Per-user concurrency cap enforced with a Redis counter.

        Must be paired with _release_stream_slot in a finally, including on abrupt
        client disconnect, or the slot leaks until the safety-net TTL expires.
        """
        count = await self._r.incr(key)
        if count == 1:
            await self._r.expire(key, 3600)
        if count > max_streams:
            await self._r.decr(key)
            return False
        return True

    async def _release_stream_slot(self, key: str) -> None:
        remaining = await self._r.decr(key)
        if remaining <= 0:
            await self._r.delete(key)

    async def acquire_check_history_stream_slot(self, user_id: str, max_streams: int) -> bool:
        return await self._acquire_stream_slot(_check_history_stream_count_key(user_id), max_streams)

    async def release_check_history_stream_slot(self, user_id: str) -> None:
        await self._release_stream_slot(_check_history_stream_count_key(user_id))

    async def acquire_job_stream_slot(self, user_id: str, max_streams: int) -> bool:
        return await self._acquire_stream_slot(_job_stream_count_key(user_id), max_streams)

    async def release_job_stream_slot(self, user_id: str) -> None:
        await self._release_stream_slot(_job_stream_count_key(user_id))

    async def register_batch_manifest(
        self,
        *,
        video_id: str,
        scan_id: str,
        batch_index: int,
        manifest: dict[str, Any],
    ) -> None:
        ttl = self._settings.job_result_ttl_seconds
        pipe = self._r.pipeline()
        pipe.sadd(_scan_batch_indices_key(video_id, scan_id), str(batch_index))
        pipe.set(_scan_batch_manifest_key(video_id, scan_id, batch_index), json.dumps(manifest), ex=ttl)
        pipe.expire(_scan_batch_indices_key(video_id, scan_id), ttl)
        await pipe.execute()

    async def get_batch_manifest(
        self,
        video_id: str,
        scan_id: str,
        batch_index: int,
    ) -> dict[str, Any] | None:
        raw = await self._r.get(_scan_batch_manifest_key(video_id, scan_id, batch_index))
        if not raw:
            return None
        return json.loads(raw)

    async def enqueue_job_if_absent(
        self,
        *,
        user_id: str,
        video_id: str,
        scan_id: str,
        batch_index: int,
        uid: str | None,
    ) -> tuple[str, bool]:
        """Return (job_id, created). If a job already exists for this batch, return it with created=False."""
        ref_key = _batch_job_ref_key(video_id, scan_id, batch_index)
        ttl = self._settings.job_result_ttl_seconds
        existing = await self._r.get(ref_key)
        if existing:
            return existing, False

        manifest = await self.get_batch_manifest(video_id, scan_id, batch_index)
        if not manifest:
            raise ValueError(f"missing manifest for batch {batch_index}")
        job_id = str(uuid.uuid4())
        agent_payload = self._build_agent_s3_payload(
            manifest=manifest,
            video_id=video_id,
            scan_id=scan_id,
            uid=uid,
            job_id=job_id,
        )
        job_hash = {
            "job_id": job_id,
            "user_id": user_id,
            "video_id": video_id,
            "scan_id": scan_id,
            "batch_index": str(batch_index),
            "status": "queued",
            "agent_payload": json.dumps(agent_payload),
            "error": "",
            "agent_response": "",
        }
        pkey = _scan_progress_key(video_id, scan_id)
        pipe = self._r.pipeline()
        pipe.hset(_job_key(job_id), mapping=job_hash)
        pipe.expire(_job_key(job_id), ttl)
        pipe.rpush(_scan_job_ids_key(video_id, scan_id), job_id)
        pipe.expire(_scan_job_ids_key(video_id, scan_id), ttl)
        pipe.set(ref_key, job_id, ex=ttl)
        pipe.hsetnx(pkey, "completed_jobs", "0")
        pipe.hsetnx(pkey, "failed_jobs", "0")
        pipe.hsetnx(pkey, "verdict", "pending")
        pipe.hsetnx(pkey, "max_confidence", "0")
        pipe.hincrby(pkey, "total_jobs", 1)
        pipe.expire(pkey, ttl)
        await pipe.execute()
        try:
            await publish_job(job_id, self._settings)
        except Exception:
            # Publish failed after the Redis writes committed: roll back so a client
            # retry (keyed on the now-absent ref key) genuinely re-enqueues instead of
            # returning created=False for a job nothing will ever deliver.
            rollback = self._r.pipeline()
            rollback.delete(_job_key(job_id))
            rollback.delete(ref_key)
            rollback.lrem(_scan_job_ids_key(video_id, scan_id), 1, job_id)
            rollback.hincrby(pkey, "total_jobs", -1)
            await rollback.execute()
            raise
        return job_id, True

    def _build_agent_s3_payload(
        self,
        *,
        manifest: dict[str, Any],
        video_id: str,
        scan_id: str,
        uid: str | None,
        job_id: str,
    ) -> dict[str, Any]:
        meta = manifest["metadata"]
        frames_meta = []
        for f in manifest["frames"]:
            frames_meta.append(
                {
                    "frame_number": f["sequence_id"],
                    "timestamp_ms": int(round(float(f["timestamp_seconds"]) * 1000)),
                    "object_key": f["object_key"],
                    "content_type": f.get("mime_type", "image/jpeg"),
                }
            )
        uid_val = uid or f"youtube:{video_id}"
        return {
            "request_id": f"{scan_id}:job:{job_id}",
            "uid": uid_val,
            "video_total_seconds": meta["video_total_seconds"],
            "batch_index": meta["batch_index"],
            "batch_start_frame": meta["batch_start_frame"],
            "batch_end_frame": meta["batch_end_frame"],
            "is_final_batch": meta["is_final_batch"],
            "frame_count": meta["frame_count"],
            "frames": frames_meta,
        }

    async def get_job(self, job_id: str) -> dict[str, Any] | None:
        data = await self._r.hgetall(_job_key(job_id))
        return data if data else None

    async def mark_job_running(self, job_id: str) -> None:
        await self._r.hset(_job_key(job_id), "status", "running")

    async def claim_job(self, job_id: str) -> bool:
        """Atomically flip a queued job to running; False if it's no longer queued.

        Pub/Sub delivers at-least-once, so more than one push can race to handle
        the same job id. This is the compare-and-set that makes only one of them
        actually call the agent — the rest are a no-op. Uses WATCH/MULTI rather
        than a Lua script because fakeredis (used across this test suite) doesn't
        implement EVAL.
        """
        key = _job_key(job_id)
        async with self._r.pipeline() as pipe:
            while True:
                await pipe.watch(key)
                current = await pipe.hget(key, "status")
                if current != "queued":
                    await pipe.unwatch()
                    return False
                pipe.multi()
                pipe.hset(key, "status", "running")
                try:
                    await pipe.execute()
                    return True
                except redis.WatchError:
                    continue

    async def revert_job_to_queued(self, job_id: str) -> None:
        """Put a claimed job back to "queued" so a later Pub/Sub redelivery retries it."""
        await self._r.hset(_job_key(job_id), "status", "queued")

    async def mark_job_completed(self, job_id: str, response: dict[str, Any]) -> None:
        data = await self._r.hgetall(_job_key(job_id))
        if not data:
            return
        pipe = self._r.pipeline()
        pipe.hset(
            _job_key(job_id),
            mapping={
                "status": "completed",
                "agent_response": json.dumps(response),
            },
        )
        await pipe.execute()
        await self._increment_scan_progress(data["video_id"], data["scan_id"], success=True, response=response)
        try:
            history_item = await sync_check_first_after_job(self, job_id, agent_response=response)
            if history_item:
                await self._r.hset(
                    _job_key(job_id),
                    "history_item",
                    json.dumps(history_item, default=str),
                )
        except Exception as exc:
            logger.error(
                "check_first sync failed after job completion job_id=%s: %s",
                job_id,
                exc,
                exc_info=True,
            )

    async def mark_job_failed(self, job_id: str, error: str) -> None:
        data = await self._r.hgetall(_job_key(job_id))
        await self._r.hset(
            _job_key(job_id),
            mapping={"status": "failed", "error": error[:4000]},
        )
        if data:
            await self._increment_scan_progress(data["video_id"], data["scan_id"], success=False, response=None)
            try:
                history_item = await sync_check_first_after_job(
                    self,
                    job_id,
                    failed=True,
                    error_message=error,
                )
                if history_item:
                    await self._r.hset(
                        _job_key(job_id),
                        "history_item",
                        json.dumps(history_item, default=str),
                    )
            except Exception as exc:
                logger.warning(
                    "check_first sync failed after job failure job_id=%s: %s",
                    job_id,
                    exc,
                    exc_info=True,
                )

    async def _increment_scan_progress(
        self,
        video_id: str,
        scan_id: str,
        *,
        success: bool,
        response: dict[str, Any] | None,
    ) -> None:
        """Atomically merge one batch's result into the scan's aggregate progress.

        Pub/Sub push fans batches for the same scan across independently-scaled
        Cloud Run instances, so concurrent completions are routine, not an edge
        case (#43). This uses the same WATCH/MULTI compare-and-set shape as
        claim_job rather than a Lua script, because fakeredis doesn't implement
        EVAL. suspicious_frame_numbers lives in its own Redis SET (SADD is
        naturally commutative) instead of a JSON list in the hash, so it merges
        correctly under concurrent writers without extra bookkeeping.
        """
        key = _scan_progress_key(video_id, scan_id)
        suspicious_key = _scan_suspicious_frames_key(video_id, scan_id)
        ttl = self._settings.job_result_ttl_seconds

        new_conf = 0
        new_frames: set[int] = set()
        batch_is_deepfake = False
        if success and response:
            new_conf = int(response.get("confidence", 0) or 0)
            batch_is_deepfake = response.get("batch_verdict") == "deepfake"
            new_frames = {fn for fn in response.get("suspicious_frame_numbers") or [] if isinstance(fn, int)}

        async with self._r.pipeline() as pipe:
            while True:
                await pipe.watch(key)
                data = await pipe.hgetall(key)
                if not data:
                    await pipe.unwatch()
                    return

                total = int(data.get("total_jobs", "0"))
                completed = int(data.get("completed_jobs", "0")) + (1 if success and response else 0)
                failed = int(data.get("failed_jobs", "0")) + (0 if success and response else 1)
                max_conf = max(int(data.get("max_confidence", "0")), new_conf)
                verdict = data.get("verdict", "pending")
                if batch_is_deepfake:
                    verdict = "deepfake"
                if completed + failed >= total and total > 0 and verdict != "deepfake":
                    verdict = "authentic" if failed == 0 else "error"

                pipe.multi()
                pipe.hset(
                    key,
                    mapping={
                        "completed_jobs": str(completed),
                        "failed_jobs": str(failed),
                        "verdict": verdict,
                        "max_confidence": str(max_conf),
                    },
                )
                if new_frames:
                    pipe.sadd(suspicious_key, *[str(fn) for fn in new_frames])
                    pipe.expire(suspicious_key, ttl)
                try:
                    await pipe.execute()
                    return
                except redis.WatchError:
                    continue

    async def get_scan_progress(self, video_id: str, scan_id: str) -> dict[str, Any] | None:
        key = _scan_progress_key(video_id, scan_id)
        data = await self._r.hgetall(key)
        if not data:
            return None
        suspicious = await self._r.smembers(_scan_suspicious_frames_key(video_id, scan_id))
        return {
            "completed_jobs": int(data.get("completed_jobs", "0")),
            "failed_jobs": int(data.get("failed_jobs", "0")),
            "total_jobs": int(data.get("total_jobs", "0")),
            "verdict": data.get("verdict", "pending"),
            "max_confidence": int(data.get("max_confidence", "0")),
            "suspicious_frame_numbers": sorted(int(fn) for fn in suspicious),
        }

    async def try_acquire_gemini_quota(self, day: str | None = None) -> bool:
        """Return True if quota reserved, False if the daily budget is exhausted.

        RPM/TPM pacing was removed: Gemini Enterprise Agent Platform uses Dynamic
        Shared Quota with no fixed per-project RPM/TPM, so there is nothing to pace
        against. The daily counter stays as a cheap global circuit breaker — do not
        restore the RPM/TPM logic.

        `day` lets a caller pin the reservation to a specific UTC day key it
        already computed; omitted (the default — also what every existing
        caller/test that doesn't care about cross-call consistency uses), it is
        computed here as "today". A caller that will later reconcile this exact
        reservation via adjust_gemini_quota (job_runner.process_job) must capture
        the day itself and pass the same string to both calls — see
        adjust_gemini_quota's docstring for why (#91).
        """
        if day is None:
            day = datetime.now(tz=UTC).strftime("%Y-%m-%d")
        rpd_limit = self._settings.gemini_rpd_limit
        rpd_key = KEY_RPD_DAY.format(day=day)

        pipe = self._r.pipeline()
        pipe.incr(rpd_key)
        pipe.expire(rpd_key, 90000)
        rpd_result, _ = await pipe.execute()
        rpd_val = int(rpd_result)

        if rpd_val > rpd_limit:
            await self._r.decr(rpd_key)
            return False

        return True

    async def adjust_gemini_quota(self, delta: int, day: str | None = None) -> None:
        """Reconcile a daily Gemini call counter by a signed delta.

        try_acquire_gemini_quota reserves exactly 1 call up front, before the
        real number of Gemini API calls a job triggers is known and before the
        downstream call has even been attempted. Callers use this afterward to
        true that reservation up to reality (#51):
          - a negative delta releases some or all of the reservation when a job
            is reverted to "queued" for retry without a confirmed real call
            (network failure, lost claim race, non-2xx from the agent), so a
            transient failure doesn't inflate the daily counter past real usage;
          - a positive delta accounts for the extra real Gemini calls (model
            fallback, response-repair round-trips, tenacity retries inside the
            agent) that one reservation undercounted.

        `day` must be the exact string the paired try_acquire_gemini_quota call
        used, not independently recomputed — a job that reserves at 23:59:59 UTC
        and reconciles at 00:00:01 UTC crosses the day boundary mid-flight, and
        recomputing "today" at reconcile time would adjust *tomorrow's* fresh
        counter instead of the day that was actually reserved against, leaking
        the reservation on the old day and potentially driving the new day's
        counter negative (#91). Omitted only for a caller with no matching
        reservation, in which case "today" is computed here same as before.

        Uses WATCH/MULTI (no Lua/EVAL — fakeredis doesn't implement it, and this
        repo bans it project-wide) rather than a bare INCRBY so the result can be
        floored at zero: a signed increment with no floor could otherwise be
        driven negative by a delta larger than the counter's current value
        (e.g. a duplicate/racing reconciliation), which would grant free calls
        above the limit once real usage catches back up to zero.
        """
        if delta == 0:
            return
        if day is None:
            day = datetime.now(tz=UTC).strftime("%Y-%m-%d")
        rpd_key = KEY_RPD_DAY.format(day=day)
        async with self._r.pipeline() as pipe:
            while True:
                await pipe.watch(rpd_key)
                current_raw = await pipe.get(rpd_key)
                current = int(current_raw) if current_raw is not None else 0
                floored = max(0, current + delta)
                pipe.multi()
                pipe.set(rpd_key, floored, ex=90000)
                try:
                    await pipe.execute()
                    return
                except redis.WatchError:
                    continue


def agent_payload_frame_object_keys(payload: dict[str, Any]) -> list[str]:
    return [
        str(f["object_key"]).strip()
        for f in payload.get("frames", [])
        if isinstance(f, dict) and f.get("object_key")
    ]


async def complete_agent_job_and_maybe_delete_frames(
    job_store: JobStore,
    job_id: str,
    payload: dict[str, Any],
    body: dict[str, Any],
    settings: Settings,
) -> None:
    await job_store.mark_job_completed(job_id, body)
    if settings.delete_frames_after_success:
        keys = agent_payload_frame_object_keys(payload)
        await asyncio.to_thread(delete_objects_by_keys, keys, settings=settings)
