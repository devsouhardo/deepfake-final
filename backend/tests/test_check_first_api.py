from __future__ import annotations

from fastapi.testclient import TestClient

from deepfake_backend.config import Settings
from deepfake_backend.main import create_app


class FakeCheckFirstStore:
    async def get_by_video_uuid(self, video_uuid: str, *, increment_search: bool = True) -> dict:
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

    async def get_by_url(self, url: str, *, increment_search: bool = True) -> dict | None:
        if "abc" in url:
            return await self.get_by_video_uuid("youtube:abc")
        return None


def test_get_check_first_by_uuid() -> None:
    app = create_app(Settings(check_first_enabled=True))
    app.state.check_first_store = FakeCheckFirstStore()
    client = TestClient(app)

    response = client.get("/v1/check-first/youtube:abc")

    assert response.status_code == 200
    body = response.json()
    assert body["video_uuid"] == "youtube:abc"
    assert body["final_status"] == "Real"
    assert body["coverage_status"] == "full"


def test_get_check_first_disabled_returns_503() -> None:
    app = create_app(Settings(check_first_enabled=False))
    app.state.check_first_store = None
    client = TestClient(app)

    response = client.get("/v1/check-first/youtube:abc")

    assert response.status_code == 503


def test_get_check_first_by_url() -> None:
    app = create_app(Settings(check_first_enabled=True))
    app.state.check_first_store = FakeCheckFirstStore()
    client = TestClient(app)

    response = client.get("/v1/check-first", params={"url": "https://www.youtube.com/watch?v=abc"})

    assert response.status_code == 200
    assert response.json()["video_uuid"] == "youtube:abc"
