from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from deepfake_backend.config import Settings
from deepfake_backend.helpers import publish_user_check_history_update
from deepfake_backend.main import create_app
from fakes import FakeJobStoreWithHistoryCache, FakeSessionsStore, auth_header


@pytest.fixture
def events_client() -> TestClient:
    secret = "events-test-jwt-secret"
    settings = Settings(
        supabase_jwt_secret=secret,
        supabase_url="https://example.supabase.co",
        user_db_enabled=True,
        check_first_enabled=False,
        database_url="",
    )
    app = create_app(settings)
    app.state.job_store = FakeJobStoreWithHistoryCache()
    app.state.user_accounts_store = None
    app.state.user_video_checks_store = FakeSessionsStore(
        checks=[
            {
                "id": 7,
                "video_uuid": "youtube:abc7",
                "url": "https://www.youtube.com/watch?v=abc7",
                "platform_name": "YouTube",
                "channel_id": "channel-7",
                "result_shown": "Real",
                "session_status": "processing",
                "final_status": "Real",
                "coverage_status": "partial",
                "analysis_status": "processing",
                "confidence_score": 90.0,
                "started_at": "2026-01-07T12:00:00+00:00",
                "ended_at": None,
                "checked_from_second": 0.0,
                "checked_to_second": 30.0,
                "thumbnail_object_key": None,
            }
        ]
    )
    app.state.check_first_store = None
    app.state.stripe_service = None
    client = TestClient(app)
    client.auth_headers = auth_header(secret)  # type: ignore[attr-defined]
    client.settings = settings  # type: ignore[attr-defined]
    return client


def test_check_history_events_requires_auth(events_client: TestClient) -> None:
    response = events_client.get("/v1/me/checks/events")
    assert response.status_code == 401


@pytest.mark.asyncio
async def test_publish_user_check_history_update_publishes_event(
    events_client: TestClient,
) -> None:
    job_store: FakeJobStoreWithHistoryCache = events_client.app.state.job_store  # type: ignore[attr-defined]
    sessions: FakeSessionsStore = events_client.app.state.user_video_checks_store  # type: ignore[attr-defined]
    settings: Settings = events_client.settings  # type: ignore[attr-defined]

    payload = await publish_user_check_history_update(
        job_store,
        "user-1",
        sessions,
        7,
        settings,
    )

    assert payload is not None
    assert payload["video_uuid"] == "youtube:abc7"
    assert job_store.published_events
    assert job_store.published_events[0][0] == "user-1"
    assert job_store.published_events[0][1]["id"] == 7
