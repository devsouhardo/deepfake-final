from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta

import jwt



def auth_header(
    secret: str,
    *,
    sub: str = "11111111-1111-1111-1111-111111111111",
    phone: str | None = "+15550001111",
) -> dict[str, str]:
    claims: dict[str, object] = {
        "sub": sub,
        "exp": datetime.now(tz=UTC) + timedelta(hours=1),
        "aud": "authenticated",
    }
    if phone is not None:
        claims["phone"] = phone
        claims["phone_confirmed"] = True
    token = jwt.encode(claims, secret, algorithm="HS256")
    return {"Authorization": f"Bearer {token}"}


def bearer(secret: str = "test-secret", *, sub: str = "user-1") -> dict[str, str]:
    return auth_header(secret, sub=sub, phone=None)


class FakeJobStore:
    async def close(self) -> None:
        pass

    async def invalidate_user_check_history_cache(self, user_id: str) -> None:
        self.invalidated_user = user_id

    async def get_job(self, job_id: str) -> dict[str, str]:
        return {
            "job_id": job_id,
            "status": "completed",
            "user_id": "user-1",
            "video_id": "video-1",
            "scan_id": "scan-1",
            "batch_index": "1",
            "error": "",
            "agent_response": json.dumps({"status": "ok", "confidence": 88}),
        }


class FakeJobStoreWithHistoryCache(FakeJobStore):
    def __init__(self) -> None:
        self.cache: dict[str, list[dict]] = {}
        self.published_events: list[tuple[str, dict]] = []
        self.stream_counts: dict[str, int] = {}

    async def get_user_check_history_cache(self, user_id: str) -> list[dict] | None:
        return self.cache.get(user_id)

    async def set_user_check_history_cache(self, user_id: str, rows: list[dict]) -> None:
        self.cache[user_id] = rows

    async def invalidate_user_check_history_cache(self, user_id: str) -> None:
        self.cache.pop(user_id, None)

    async def publish_check_history_event(self, user_id: str, item: dict) -> None:
        self.published_events.append((user_id, item))

    async def acquire_check_history_stream_slot(self, user_id: str, max_streams: int) -> bool:
        count = self.stream_counts.get(user_id, 0) + 1
        if count > max_streams:
            return False
        self.stream_counts[user_id] = count
        return True

    async def release_check_history_stream_slot(self, user_id: str) -> None:
        self.stream_counts[user_id] = max(0, self.stream_counts.get(user_id, 0) - 1)

    async def iter_check_history_events(self, user_id: str):
        return
        yield  # pragma: no cover - makes this an async generator


class FakeUploadJobStore:
    async def register_batch_manifest(
        self,
        *,
        video_id: str,
        scan_id: str,
        batch_index: int,
        manifest: dict,
    ) -> None:
        self.manifest = {
            "video_id": video_id,
            "scan_id": scan_id,
            "batch_index": batch_index,
            "manifest": manifest,
        }

    async def enqueue_job_if_absent(
        self,
        *,
        user_id: str,
        video_id: str,
        scan_id: str,
        batch_index: int,
        uid: str | None,
    ) -> tuple[str, bool]:
        return "job-1", True

    async def invalidate_user_check_history_cache(self, user_id: str) -> None:
        self.invalidated_user = user_id

    # Gemini daily circuit breaker (#51/#89). This fake is a stand-in for
    # tests that exercise the frames/audio upload endpoints without caring
    # about quota bookkeeping -- always grant the reservation and no-op the
    # reconciliation. Tests that DO care about quota (test_audio_quota.py,
    # test_gemini_quota_reconciliation.py) use a real JobStore backed by
    # fakeredis instead of this fake.
    async def try_acquire_gemini_quota(self, day: str | None = None) -> bool:
        return True

    async def adjust_gemini_quota(self, delta: int, day: str | None = None) -> None:
        pass


class FakeAccountsStore:
    def __init__(
        self,
        *,
        stripe_customer_id: str | None = None,
        account_overrides: dict | None = None,
    ) -> None:
        self.stripe_customer_id = stripe_customer_id
        self.account_overrides = account_overrides or {}

    async def sync_phone_from_auth(self, auth_user: object) -> dict:
        account = {
            "user_id": getattr(auth_user, "user_id", "user"),
            "email": "user@example.com",
            "phone_number": "+15550001111",
            "phone_verified_at": datetime.now(tz=UTC).isoformat(),
            "onboarding_status": "ready",
            "payment_status": "active",
            "access_status": "paid",
            "videos_checked_today": 0,
            "usage_date": datetime.now(tz=UTC).date().isoformat(),
            "trial_ends_at": None,
        }
        account.update(self.account_overrides)
        return account

    async def advance_past_phone_onboarding(self, user_id: str) -> dict:
        return await self.sync_phone_from_auth(type("U", (), {"user_id": user_id})())

    async def record_check_started(self, user_id: str) -> dict:
        return await self.sync_phone_from_auth(type("U", (), {"user_id": user_id})())

    async def ensure_account(self, user_id: str) -> dict:
        return {
            "user_id": user_id,
            "email": "user@example.com",
            "stripe_customer_id": self.stripe_customer_id,
            "onboarding_status": "card_required",
        }

    async def set_stripe_customer_id(self, user_id: str, customer_id: str) -> None:
        self.stripe_customer_id = customer_id


class FakeSessionsStore:
    def __init__(self, checks: list[dict] | None = None) -> None:
        self.checks = checks or []

    async def create_session(self, **kwargs: object) -> dict:
        return {"id": 42, **kwargs}  # type: ignore[misc]

    async def get_history_row_by_session_id(self, session_id: int) -> dict | None:
        for check in self.checks:
            if int(check["id"]) == session_id:
                return check
        return None

    async def count_for_user(self, user_id: str) -> int:
        return len(self.checks)

    async def list_recent_for_user(
        self,
        user_id: str,
        *,
        limit: int = 50,
        offset: int = 0,
        max_limit: int = 100,
        before_started_at: str | None = None,
    ) -> list[dict]:
        capped = max(1, min(limit, max_limit))
        return self.checks[offset : offset + capped]

    async def list_all_for_user(self, user_id: str, *, max_rows: int = 500) -> list[dict]:
        return self.checks[:max_rows]


class FakeCheckFirstStore:
    def __init__(self, row: dict | None = None) -> None:
        self.thumbnails: dict[str, str] = {}
        self.touch_calls = 0
        self.row = row or {}
        self.recorded_view_buckets: list[dict] = []

    async def touch_processing(self, **kwargs: object) -> None:
        self.touch_calls += 1

    async def record_view_bucket_if_eligible(
        self,
        *,
        video_uuid: str,
        url: str | None,
        platform_name: str | None,
        view_count: int | None,
    ) -> None:
        if view_count is None or view_count < 100_000:
            return
        self.recorded_view_buckets.append(
            {
                "video_uuid": video_uuid,
                "url": url,
                "platform_name": platform_name,
                "view_count": view_count,
            }
        )

    async def get_thumbnail_object_key(self, video_uuid: str) -> str | None:
        return self.thumbnails.get(video_uuid)

    async def set_thumbnail_if_absent(self, video_uuid: str, object_key: str) -> bool:
        if video_uuid in self.thumbnails:
            return False
        self.thumbnails[video_uuid] = object_key
        return True

    async def prepare_for_check_start(self, **kwargs: object) -> dict:
        self.row = {**self.row, **{k: v for k, v in kwargs.items() if v is not None}}  # type: ignore[misc]
        return self.row

    async def get_by_video_uuid(self, video_uuid: str, *, increment_search: bool = True) -> dict:
        if self.row.get("video_uuid"):
            return {**self._default_lookup_row(video_uuid), **self.row}
        return self._default_lookup_row(video_uuid)

    async def get_by_url(self, url: str, *, increment_search: bool = True) -> dict | None:
        if "abc" in url:
            return await self.get_by_video_uuid("youtube:abc")
        if self.row.get("url") == url:
            return await self.get_by_video_uuid(str(self.row.get("video_uuid", "youtube:abc")))
        return None

    @staticmethod
    def _default_lookup_row(video_uuid: str) -> dict:
        return {
            "video_uuid": video_uuid,
            "url": "https://www.youtube.com/watch?v=abc",
            "channel_id": "Test Channel",
            "platform_name": "YouTube",
            "video_length_seconds": 120.0,
            "final_status": "Real",
            "coverage_status": "full",
            "analysis_status": "completed",
            "checked_ranges": [{"start_seconds": 0.0, "end_seconds": 120.0}],
            "deepfake_found_at_second": None,
            "deepfake_evidence_range": None,
            "confidence_score": 88.0,
            "search_count": 3,
            "first_checked_at": "2026-01-01T00:00:00+00:00",
            "last_checked_at": "2026-01-02T00:00:00+00:00",
            "last_searched_at": "2026-01-03T00:00:00+00:00",
            "error_message": None,
        }
