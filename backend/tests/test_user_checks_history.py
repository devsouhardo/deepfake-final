from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from deepfake_backend.config import Settings
from deepfake_backend.main import create_app
from fakes import FakeJobStoreWithHistoryCache, FakeSessionsStore, auth_header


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
        "coverage_status": "full",
        "analysis_status": "completed",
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


@pytest.fixture
def checks_client() -> TestClient:
    secret = "checks-test-jwt-secret"
    settings = Settings(
        supabase_jwt_secret=secret,
        supabase_url="https://example.supabase.co",
        gcs_thumbnails_bucket="thumbnails",
        thumbnail_cdn_base="https://storage.googleapis.com/odin-thumbnails",
        user_db_enabled=True,
        check_first_enabled=False,
        database_url="",
    )
    app = create_app(settings)
    app.state.job_store = FakeJobStoreWithHistoryCache()
    app.state.user_accounts_store = None
    app.state.user_video_checks_store = FakeSessionsStore(
        checks=[_sample_check(i) for i in range(1, 16)]
    )
    app.state.check_first_store = None
    app.state.stripe_service = None
    client = TestClient(app)
    client.auth_headers = auth_header(secret)  # type: ignore[attr-defined]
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
        "https://storage.googleapis.com/odin-thumbnails/videos/youtube_abc1.jpg"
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
    job_store: FakeJobStoreWithHistoryCache = checks_client.app.state.job_store  # type: ignore[attr-defined]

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
