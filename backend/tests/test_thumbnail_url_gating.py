from __future__ import annotations

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from deepfake_backend.config import Settings
from deepfake_backend.main import create_app
from fakes import FakeJobStoreWithHistoryCache, FakeSessionsStore, auth_header


def _sample_check(check_id: int, *, thumbnail_object_key: str | None) -> dict:
    return {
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
        "thumbnail_object_key": thumbnail_object_key,
    }


def _client(*, gcs_thumbnails_bucket: str, thumbnail_cdn_base: str, checks: list[dict]) -> TestClient:
    secret = "checks-test-jwt-secret"
    # Construct with a valid pair (satisfies the startup validator), then mutate
    # thumbnail_cdn_base directly to simulate the runtime-mismatched state the
    # validator exists to prevent at boot -- Settings has no validate_assignment,
    # so this bypasses the validator without touching the constructor path under
    # test separately below (test_settings_rejects_bucket_without_cdn_base).
    settings = Settings(
        supabase_jwt_secret=secret,
        supabase_url="https://example.supabase.co",
        gcs_thumbnails_bucket=gcs_thumbnails_bucket,
        thumbnail_cdn_base="https://placeholder.example" if gcs_thumbnails_bucket.strip() else thumbnail_cdn_base,
        user_db_enabled=True,
        check_first_enabled=False,
        database_url="",
    )
    settings.thumbnail_cdn_base = thumbnail_cdn_base
    app = create_app(settings)
    app.state.job_store = FakeJobStoreWithHistoryCache()
    app.state.user_accounts_store = None
    app.state.user_video_checks_store = FakeSessionsStore(checks=checks)
    app.state.check_first_store = None
    app.state.stripe_service = None
    client = TestClient(app)
    client.auth_headers = auth_header(secret)  # type: ignore[attr-defined]
    return client


def test_bucket_set_without_cdn_base_returns_200_with_null_thumbnail() -> None:
    client = _client(
        gcs_thumbnails_bucket="thumbnails",
        thumbnail_cdn_base="",
        checks=[_sample_check(1, thumbnail_object_key="videos/youtube_abc1.jpg")],
    )
    response = client.get("/v1/me/checks", headers=client.auth_headers)  # type: ignore[attr-defined]
    assert response.status_code == 200
    body = response.json()
    assert body["checks"][0]["thumbnail_url"] is None


def test_bucket_and_cdn_base_set_builds_url() -> None:
    client = _client(
        gcs_thumbnails_bucket="thumbnails",
        thumbnail_cdn_base="https://storage.googleapis.com/odin-thumbnails",
        checks=[_sample_check(1, thumbnail_object_key="videos/youtube_abc1.jpg")],
    )
    response = client.get("/v1/me/checks", headers=client.auth_headers)  # type: ignore[attr-defined]
    assert response.status_code == 200
    body = response.json()
    assert body["checks"][0]["thumbnail_url"] == (
        "https://storage.googleapis.com/odin-thumbnails/videos/youtube_abc1.jpg"
    )


def test_single_bad_row_does_not_fail_page_with_good_rows() -> None:
    client = _client(
        gcs_thumbnails_bucket="thumbnails",
        thumbnail_cdn_base="",
        checks=[
            _sample_check(1, thumbnail_object_key="videos/youtube_abc1.jpg"),
            _sample_check(2, thumbnail_object_key=None),
        ],
    )
    response = client.get("/v1/me/checks", headers=client.auth_headers)  # type: ignore[attr-defined]
    assert response.status_code == 200
    body = response.json()
    assert len(body["checks"]) == 2
    assert body["checks"][0]["thumbnail_url"] is None
    assert body["checks"][1]["thumbnail_url"] is None


def test_settings_rejects_bucket_without_cdn_base() -> None:
    with pytest.raises(ValidationError):
        Settings(
            supabase_jwt_secret="secret",
            supabase_url="https://example.supabase.co",
            gcs_thumbnails_bucket="thumbnails",
            thumbnail_cdn_base="",
            database_url="",
        )
