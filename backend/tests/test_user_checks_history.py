from __future__ import annotations

from datetime import UTC, datetime, timedelta

import jwt
import pytest
from fastapi.testclient import TestClient

from deepfake_backend.config import Settings
from deepfake_backend.main import create_app


def _auth_header(secret: str, sub: str = "11111111-1111-1111-1111-111111111111") -> dict[str, str]:
    token = jwt.encode(
        {
            "sub": sub,
            "exp": datetime.now(tz=UTC) + timedelta(hours=1),
            "aud": "authenticated",
        },
        secret,
        algorithm="HS256",
    )
    return {"Authorization": f"Bearer {token}"}


def _sample_check(check_id: int) -> dict:
    row = {
        "id": check_id,
        "video_uuid": f"youtube:abc{check_id}",
        "url": f"https://www.youtube.com/watch?v=abc{check_id}",
        "platform_name": "YouTube",
        "channel_id": f"channel-{check_id}",
        "result_shown": "Real",
        "session_status": "completed",
        "final_status": "Real",
        "confidence_score": 92.5,
        "started_at": f"2026-01-{check_id:02d}T12:00:00+00:00",
        "ended_at": f"2026-01-{check_id:02d}T12:05:00+00:00",
        "checked_from_second": 0.0,
        "checked_to_second": 120.0,
        "thumbnail_object_key": None,
    }
    if check_id == 1:
        row["thumbnail_object_key"] = "videos/youtube_abc1.jpg"
    return row


class FakeSessionsStore:
    def __init__(self) -> None:
        self.checks = [_sample_check(i) for i in range(1, 16)]

    async def count_for_user(self, user_id: str) -> int:
        assert user_id == "11111111-1111-1111-1111-111111111111"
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
        assert user_id == "11111111-1111-1111-1111-111111111111"
        capped = max(1, min(limit, max_limit))
        return self.checks[offset : offset + capped]

    async def list_all_for_user(self, user_id: str, *, max_rows: int = 500) -> list[dict]:
        assert user_id == "11111111-1111-1111-1111-111111111111"
        return self.checks[:max_rows]


class FakeJobStore:
    def __init__(self) -> None:
        self.cache: dict[str, list[dict]] = {}

    async def close(self) -> None:
        pass

    async def get_user_check_history_cache(self, user_id: str) -> list[dict] | None:
        return self.cache.get(user_id)

    async def set_user_check_history_cache(self, user_id: str, rows: list[dict]) -> None:
        self.cache[user_id] = rows

    async def invalidate_user_check_history_cache(self, user_id: str) -> None:
        self.cache.pop(user_id, None)


@pytest.fixture
def checks_client() -> TestClient:
    secret = "checks-test-jwt-secret"
    settings = Settings(
        supabase_jwt_secret=secret,
        supabase_url="https://example.supabase.co",
        supabase_s3_thumbnails_bucket="thumbnails",
        user_db_enabled=True,
        check_first_enabled=False,
        database_url="",
    )
    app = create_app(settings)
    app.state.job_store = FakeJobStore()
    app.state.user_accounts_store = None
    app.state.user_video_checks_store = FakeSessionsStore()
    app.state.check_first_store = None
    app.state.stripe_service = None
    client = TestClient(app)
    client.auth_headers = _auth_header(secret)  # type: ignore[attr-defined]
    return client


def test_get_my_checks_returns_history(checks_client: TestClient) -> None:
    response = checks_client.get(
        "/v1/me/checks",
        headers=checks_client.auth_headers,  # type: ignore[attr-defined]
    )
    assert response.status_code == 200
    body = response.json()
    assert len(body["checks"]) == 10
    assert body["total"] == 15
    assert body["limit"] == 10
    assert body["offset"] == 0
    assert body["checks"][0]["video_uuid"] == "youtube:abc1"
    assert body["checks"][0]["result_shown"] == "Real"
    assert body["checks"][0]["thumbnail_url"] == (
        "https://example.supabase.co/storage/v1/object/public/thumbnails/videos/youtube_abc1.jpg"
    )
    assert body["checks"][1]["thumbnail_url"] is None


def test_get_my_checks_supports_pagination(checks_client: TestClient) -> None:
    response = checks_client.get(
        "/v1/me/checks?limit=10&offset=10",
        headers=checks_client.auth_headers,  # type: ignore[attr-defined]
    )
    assert response.status_code == 200
    body = response.json()
    assert len(body["checks"]) == 5
    assert body["total"] == 15
    assert body["offset"] == 10
    assert body["checks"][0]["video_uuid"] == "youtube:abc11"


def test_get_my_checks_all_uses_redis_cache(checks_client: TestClient) -> None:
    headers = checks_client.auth_headers  # type: ignore[attr-defined]
    store: FakeSessionsStore = checks_client.app.state.user_video_checks_store  # type: ignore[attr-defined]
    job_store: FakeJobStore = checks_client.app.state.job_store  # type: ignore[attr-defined]

    first = checks_client.get("/v1/me/checks?all=true", headers=headers)
    assert first.status_code == 200
    body = first.json()
    assert len(body["checks"]) == 15
    assert body["total"] == 15
    assert job_store.cache

    store.checks = []
    second = checks_client.get("/v1/me/checks?all=true", headers=headers)
    assert second.status_code == 200
    assert len(second.json()["checks"]) == 15

    third = checks_client.get("/v1/me/checks?all=true&refresh=true", headers=headers)
    assert third.status_code == 200
    assert len(third.json()["checks"]) == 0
