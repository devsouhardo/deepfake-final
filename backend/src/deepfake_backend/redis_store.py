from __future__ import annotations

import asyncio
import base64
import json
import logging
import uuid
import zlib
from collections import OrderedDict
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from typing import Any, Literal

import redis.asyncio as redis
import httpx

from .agent_auth import agent_auth_headers
from .check_first_store import sync_check_first_after_job
from .config import Settings, get_settings
from .storage import delete_objects_by_keys

logger = logging.getLogger(__name__)

KEY_USERS_ACTIVE = "df:users:active"
KEY_SCHEDULER_CURSOR = "df:scheduler:user_cursor"
KEY_RPM_EVENTS = "df:quota:gemini:rpm_events"
KEY_TPM_MINUTE = "df:quota:gemini:tpm:{minute}"
KEY_RPD_DAY = "df:quota:gemini:rpd:{day}"


def _user_jobs_key(user_id: str) -> str:
    return f"df:user:{user_id}:jobs"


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


def _user_history_cache_key(user_id: str) -> str:
    return f"df:user:{user_id}:check_history"


def _check_history_events_channel(user_id: str) -> str:
    return f"df:user:{user_id}:checks:events"


_LOCK_DICT_MAX_SIZE = 5_000

# Lua script: atomic round-robin dequeue across active users.
# Eliminates N+1 Redis round-trips of the Python-side approach.
_FAIR_DEQUEUE_LUA = """
local KEY_ACTIVE = KEYS[1]
local KEY_CURSOR = KEYS[2]
local jobs_prefix = ARGV[1]
local jobs_suffix = ARGV[2]

local users = redis.call('SMEMBERS', KEY_ACTIVE)
if #users == 0 then return false end
table.sort(users)

local cursor_raw = redis.call('GET', KEY_CURSOR)
local cursor = cursor_raw and tonumber(cursor_raw) or 0
local n = #users

for i = 1, n do
    local idx = ((cursor + i - 1) % n) + 1
    local uid = users[idx]
    local jobs_key = jobs_prefix .. uid .. jobs_suffix
    local job_id = redis.call('LPOP', jobs_key)
    if job_id then
        redis.call('SET', KEY_CURSOR, tostring(idx % n))
        if redis.call('LLEN', jobs_key) == 0 then
            redis.call('SREM', KEY_ACTIVE, uid)
        end
        return job_id
    end
end

redis.call('DEL', KEY_CURSOR)
return false
"""


class JobStore:
    def __init__(self, client: redis.Redis, settings: Settings) -> None:
        self._r = client
        self._settings = settings
        # Bounded LRU: evicts oldest entry when full to prevent unbounded growth.
        self._scan_progress_locks: OrderedDict[tuple[str, str], asyncio.Lock] = OrderedDict()

    def _scan_lock(self, video_id: str, scan_id: str) -> asyncio.Lock:
        key = (video_id, scan_id)
        if key in self._scan_progress_locks:
            self._scan_progress_locks.move_to_end(key)
            return self._scan_progress_locks[key]
        lock = asyncio.Lock()
        if len(self._scan_progress_locks) >= _LOCK_DICT_MAX_SIZE:
            self._scan_progress_locks.popitem(last=False)
        self._scan_progress_locks[key] = lock
        return lock

    @classmethod
    async def connect(cls, settings: Settings | None = None) -> JobStore:
        settings = settings or get_settings()
        client = redis.from_url(
            settings.redis_url,
            encoding="utf-8",
            decode_responses=True,
            socket_connect_timeout=settings.redis_socket_connect_timeout,
            socket_timeout=settings.redis_socket_timeout,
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
        pubsub = self._r.pubsub()
        channel = _check_history_events_channel(user_id)
        await pubsub.subscribe(channel)
        try:
            while True:
                msg = await pubsub.get_message(ignore_subscribe_messages=True, timeout=30.0)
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
        pipe.rpush(_user_jobs_key(user_id), job_id)
        pipe.sadd(KEY_USERS_ACTIVE, user_id)
        pipe.rpush(_scan_job_ids_key(video_id, scan_id), job_id)
        pipe.expire(_scan_job_ids_key(video_id, scan_id), ttl)
        pipe.set(ref_key, job_id, ex=ttl)
        pipe.hsetnx(pkey, "completed_jobs", "0")
        pipe.hsetnx(pkey, "failed_jobs", "0")
        pipe.hsetnx(pkey, "verdict", "pending")
        pipe.hsetnx(pkey, "max_confidence", "0")
        pipe.hsetnx(pkey, "suspicious_frame_numbers", json.dumps([]))
        pipe.hincrby(pkey, "total_jobs", 1)
        pipe.expire(pkey, ttl)
        await pipe.execute()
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

    async def fair_dequeue_job_id(self) -> str | None:
        """Round-robin across users with pending jobs (atomic Lua, single round-trip)."""
        result = await self._r.eval(
            _FAIR_DEQUEUE_LUA,
            2,
            KEY_USERS_ACTIVE,
            KEY_SCHEDULER_CURSOR,
            "df:user:",
            ":jobs",
        )
        return result if result else None

    async def mark_job_running(self, job_id: str) -> None:
        await self._r.hset(_job_key(job_id), "status", "running")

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

    async def mark_job_failed(
        self,
        job_id: str,
        error: str,
        *,
        rate_limited: bool = False,
        skip_scan_progress: bool = False,
    ) -> None:
        data = await self._r.hgetall(_job_key(job_id))
        status = "rate_limited" if rate_limited else "failed"
        await self._r.hset(
            _job_key(job_id),
            mapping={"status": status, "error": error[:4000]},
        )
        if data and not skip_scan_progress:
            await self._increment_scan_progress(data["video_id"], data["scan_id"], success=False, response=None)
            if not rate_limited:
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

    async def requeue_job_front(self, job_id: str) -> None:
        """Put job back at tail of user's queue after rate limit wait."""
        data = await self._r.hgetall(_job_key(job_id))
        if not data:
            return
        user_id = data["user_id"]
        await self._r.hset(_job_key(job_id), "status", "queued")
        await self._r.rpush(_user_jobs_key(user_id), job_id)
        await self._r.sadd(KEY_USERS_ACTIVE, user_id)

    async def _increment_scan_progress(
        self,
        video_id: str,
        scan_id: str,
        *,
        success: bool,
        response: dict[str, Any] | None,
    ) -> None:
        key = _scan_progress_key(video_id, scan_id)
        lock = self._scan_lock(video_id, scan_id)
        async with lock:
            data = await self._r.hgetall(key)
            if not data:
                return
            completed = int(data.get("completed_jobs", "0"))
            failed = int(data.get("failed_jobs", "0"))
            total = int(data.get("total_jobs", "0"))
            verdict = data.get("verdict", "pending")
            max_conf = int(data.get("max_confidence", "0"))
            suspicious = json.loads(data.get("suspicious_frame_numbers", "[]"))

            if success and response:
                completed += 1
                if response.get("batch_verdict") == "deepfake":
                    verdict = "deepfake"
                conf = int(response.get("confidence", 0) or 0)
                max_conf = max(max_conf, conf)
                for fn in response.get("suspicious_frame_numbers") or []:
                    if isinstance(fn, int) and fn not in suspicious:
                        suspicious.append(fn)
            else:
                failed += 1

            if completed + failed >= total and total > 0:
                if verdict == "deepfake":
                    pass
                elif failed == 0:
                    verdict = "authentic"
                elif completed == 0:
                    verdict = "error"
                else:
                    verdict = "error"

            await self._r.hset(
                key,
                mapping={
                    "completed_jobs": str(completed),
                    "failed_jobs": str(failed),
                    "verdict": verdict,
                    "max_confidence": str(max_conf),
                    "suspicious_frame_numbers": json.dumps(sorted(set(suspicious))),
                },
            )

    async def try_acquire_gemini_quota(self) -> bool:
        """Return True if quota reserved, False if should wait."""
        now = datetime.now(tz=UTC).timestamp()
        minute = int(now // 60)
        day = datetime.now(tz=UTC).strftime("%Y-%m-%d")
        rpm_limit = self._settings.gemini_rpm_limit
        tpm_limit = self._settings.gemini_tpm_limit
        rpd_limit = self._settings.gemini_rpd_limit
        est_tokens = self._settings.gemini_estimated_tokens_per_job

        pipe = self._r.pipeline()
        pipe.zremrangebyscore(KEY_RPM_EVENTS, 0, now - 60)
        pipe.zcard(KEY_RPM_EVENTS)
        results = await pipe.execute()
        rpm_count = int(results[-1])
        if rpm_count >= rpm_limit:
            return False

        tpm_key = KEY_TPM_MINUTE.format(minute=minute)
        rpd_key = KEY_RPD_DAY.format(day=day)

        pipe = self._r.pipeline()
        pipe.incrby(tpm_key, est_tokens)
        pipe.expire(tpm_key, 120)
        pipe.incr(rpd_key)
        pipe.expire(rpd_key, 90000)
        tpm_result, _, rpd_result, _ = await pipe.execute()
        tpm_val = int(tpm_result)
        rpd_val = int(rpd_result)

        if tpm_val > tpm_limit:
            await self._r.incrby(tpm_key, -est_tokens)
            return False
        if rpd_val > rpd_limit:
            await self._r.incrby(tpm_key, -est_tokens)
            await self._r.decr(rpd_key)
            return False

        await self._r.zadd(KEY_RPM_EVENTS, {str(uuid.uuid4()): now})
        await self._r.expire(KEY_RPM_EVENTS, 120)
        return True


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


async def run_worker_loop(
    job_store: JobStore,
    *,
    agent_base_url: str,
    stop_event: asyncio.Event,
) -> None:
    settings = job_store._settings
    async with httpx.AsyncClient(base_url=agent_base_url.rstrip("/"), timeout=130.0) as client:
        while not stop_event.is_set():
            job_id = await job_store.fair_dequeue_job_id()
            if not job_id:
                await asyncio.sleep(settings.worker_poll_interval_ms / 1000.0)
                continue

            data = await job_store.get_job(job_id)
            if not data or data.get("status") not in {"queued", "rate_limited"}:
                continue

            reserved = await job_store.try_acquire_gemini_quota()
            if not reserved:
                await job_store.requeue_job_front(job_id)
                await asyncio.sleep(0.05)
                continue

            await job_store.mark_job_running(job_id)
            payload = json.loads(data["agent_payload"])
            try:
                headers = await agent_auth_headers(settings)
                post_kwargs: dict[str, Any] = {"json": payload}
                if headers:
                    post_kwargs["headers"] = headers
                resp = await client.post("/v1/analyze/batch/s3", **post_kwargs)
                text = resp.text
                if resp.status_code == 429:
                    await job_store.mark_job_failed(
                        job_id,
                        "agent or upstream rate limit",
                        rate_limited=True,
                        skip_scan_progress=True,
                    )
                    await job_store.requeue_job_front(job_id)
                    await asyncio.sleep(1.0)
                    continue
                if resp.status_code != 200:
                    await job_store.mark_job_failed(job_id, f"HTTP {resp.status_code}: {text[:2000]}")
                    continue
                body = json.loads(text)
                await complete_agent_job_and_maybe_delete_frames(job_store, job_id, payload, body, settings)
            except Exception as exc:  # pragma: no cover - network
                await job_store.mark_job_failed(job_id, str(exc))
