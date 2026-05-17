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
            "phone": "+15550001111",
            "phone_confirmed": True,
        },
        secret,
        algorithm="HS256",
    )
    return {"Authorization": f"Bearer {token}"}


class FakeJobStore:
    async def close(self) -> None:
        pass


class FakeAccountsStore:
    async def sync_phone_from_auth(self, auth_user: object) -> dict:
        return {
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

    async def advance_past_phone_if_disabled(self, user_id: str, settings: Settings) -> dict:
        return await self.sync_phone_from_auth(type("U", (), {"user_id": user_id})())

    async def record_check_started(self, user_id: str) -> dict:
        account = await self.sync_phone_from_auth(type("U", (), {"user_id": user_id})())
        return account


class FakeSessionsStore:
    async def create_session(self, **kwargs: object) -> dict:
        return {"id": 42, **kwargs}  # type: ignore[misc]


class FakeCheckFirstStore:
    def __init__(self, row: dict) -> None:
        self.row = row

    async def prepare_for_check_start(self, **kwargs: object) -> dict:
        self.row = {**self.row, **{k: v for k, v in kwargs.items() if v is not None}}  # type: ignore[misc]
        return self.row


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
    c.auth_headers = _auth_header(secret)  # type: ignore[attr-defined]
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
