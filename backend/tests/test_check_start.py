from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from deepfake_backend.config import Settings
from deepfake_backend.main import create_app
from fakes import (
    FakeAccountsStore,
    FakeCheckFirstStore,
    FakeJobStore,
    FakeSessionsStore,
    auth_header,
)


@pytest.fixture
def client() -> TestClient:
    secret = "unit-test-secret"
    settings = Settings(
        supabase_jwt_secret=secret,
        check_first_enabled=False,
        user_db_enabled=False,
        database_url="",
    )
    app = create_app(settings)
    app.state.job_store = FakeJobStore()
    app.state.check_first_store = FakeCheckFirstStore(
        {
            "video_uuid": "youtube:abc",
            "url": "https://youtube.com/watch?v=abc",
            "channel_id": "ch",
            "platform_name": "youtube",
            "video_length_seconds": 120.0,
            "final_status": None,
            "coverage_status": "partial",
            "analysis_status": "paused",
            "checked_ranges": [{"start_seconds": 10.0, "end_seconds": 50.0}],
            "deepfake_found_at_second": None,
            "deepfake_evidence_range": None,
            "confidence_score": None,
            "search_count": 1,
            "first_checked_at": None,
            "last_checked_at": None,
            "last_searched_at": None,
            "error_message": None,
        }
    )
    app.state.user_accounts_store = FakeAccountsStore()
    app.state.user_video_checks_store = FakeSessionsStore()
    app.state.stripe_service = None
    c = TestClient(app)
    c.auth_headers = auth_header(secret)  # type: ignore[attr-defined]
    return c


def test_check_start_partial(client: TestClient) -> None:
    response = client.post(
        "/v1/check/start",
        headers=client.auth_headers,  # type: ignore[attr-defined]
        json={
            "video_uuid": "youtube:abc",
            "url": "https://youtube.com/watch?v=abc",
            "channel_id": "ch",
            "platform_name": "youtube",
            "video_length_seconds": 120,
            "current_timestamp_seconds": 12,
        },
    )
    assert response.status_code == 200
    body = response.json()
    assert body["outcome"] == "partial"
    assert body["session_id"] == 42
    assert body["message"]
    assert len(body["checked_ranges"]) == 1


def test_check_start_deepfake_shortcut(client: TestClient) -> None:
    store = client.app.state.check_first_store
    store.row["final_status"] = "Deepfake"  # type: ignore[attr-defined]
    response = client.post(
        "/v1/check/start",
        headers=client.auth_headers,  # type: ignore[attr-defined]
        json={
            "video_uuid": "youtube:abc",
            "video_length_seconds": 120,
            "current_timestamp_seconds": 0,
        },
    )
    assert response.status_code == 200
    assert response.json()["outcome"] == "deepfake"


def test_check_start_records_view_bucket_when_over_threshold(client: TestClient) -> None:
    store = client.app.state.check_first_store
    response = client.post(
        "/v1/check/start",
        headers=client.auth_headers,  # type: ignore[attr-defined]
        json={
            "video_uuid": "youtube:abc",
            "url": "https://youtube.com/watch?v=abc",
            "platform_name": "youtube",
            "video_length_seconds": 120,
            "current_timestamp_seconds": 12,
            "view_count": 250_000,
        },
    )
    assert response.status_code == 200
    assert store.recorded_view_buckets == [  # type: ignore[attr-defined]
        {
            "video_uuid": "youtube:abc",
            "url": "https://youtube.com/watch?v=abc",
            "platform_name": "youtube",
            "view_count": 250_000,
        }
    ]


def test_check_start_skips_view_bucket_under_threshold(client: TestClient) -> None:
    store = client.app.state.check_first_store
    response = client.post(
        "/v1/check/start",
        headers=client.auth_headers,  # type: ignore[attr-defined]
        json={
            "video_uuid": "youtube:abc",
            "video_length_seconds": 120,
            "current_timestamp_seconds": 12,
            "view_count": 99_999,
        },
    )
    assert response.status_code == 200
    assert store.recorded_view_buckets == []  # type: ignore[attr-defined]


def test_check_start_skips_view_bucket_when_omitted(client: TestClient) -> None:
    store = client.app.state.check_first_store
    response = client.post(
        "/v1/check/start",
        headers=client.auth_headers,  # type: ignore[attr-defined]
        json={
            "video_uuid": "youtube:abc",
            "video_length_seconds": 120,
            "current_timestamp_seconds": 12,
        },
    )
    assert response.status_code == 200
    assert store.recorded_view_buckets == []  # type: ignore[attr-defined]


def test_check_start_requires_auth(client: TestClient) -> None:
    response = client.post(
        "/v1/check/start",
        json={
            "video_uuid": "youtube:abc",
            "video_length_seconds": 120,
            "current_timestamp_seconds": 0,
        },
    )
    assert response.status_code == 401
