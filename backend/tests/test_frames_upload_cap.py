from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from deepfake_backend.config import Settings
from deepfake_backend.main import create_app, get_settings
from fakes import FakeUploadJobStore, bearer


def _frames_payload(*, frame_count: int = 1) -> dict:
    frames = [
        {
            "sequence_id": i,
            "timestamp_seconds": 0,
            "mime_type": "image/jpeg",
            "image_base64": "ZnJhbWU=",
        }
        for i in range(1, frame_count + 1)
    ]
    return {
        "user_id": "user-1",
        "scan_id": "scan-1",
        "url": "https://example.test/video",
        "page_url": "https://example.test",
        "uid": "youtube:video-1",
        "video_total_seconds": 10,
        "batch_index": 1,
        "batch_start_frame": 1,
        "batch_end_frame": frame_count,
        "is_final_batch": True,
        "frame_count": frame_count,
        "enqueue": True,
        "frames": frames,
    }


def test_frames_upload_over_content_length_cap_returns_413() -> None:
    settings = Settings(max_frames_upload_bytes=10)
    app = create_app(settings)
    app.state.job_store = FakeUploadJobStore()
    app.dependency_overrides[get_settings] = lambda: settings
    client = TestClient(app)

    response = client.post(
        "/v1/videos/video-1/frames",
        content=b"x" * 1000,
        headers={"Content-Type": "application/json"},
    )

    assert response.status_code == 413
    assert "MB limit" in response.json()["detail"]


def test_frames_upload_under_cap_succeeds(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[str] = []

    def fake_upload_frame_bytes(**_kwargs: object) -> str:
        calls.append("upload_frame_bytes")
        return "users/user/videos/video/scans/scan/frames/000001.jpg"

    settings = Settings(supabase_jwt_secret="test-secret")
    app = create_app(settings)
    app.state.job_store = FakeUploadJobStore()
    app.dependency_overrides[get_settings] = lambda: settings
    monkeypatch.setattr("deepfake_backend.storage.upload_frame_bytes", fake_upload_frame_bytes)
    client = TestClient(app)

    response = client.post(
        "/v1/videos/video-1/frames",
        headers=bearer("test-secret"),
        json=_frames_payload(frame_count=1),
    )

    assert response.status_code == 200
    assert response.json()["job_id"] == "job-1"
    assert calls == ["upload_frame_bytes"]


def test_frames_upload_over_frame_count_ceiling_returns_422() -> None:
    settings = Settings()
    app = create_app(settings)
    app.state.job_store = FakeUploadJobStore()
    app.dependency_overrides[get_settings] = lambda: settings
    client = TestClient(app)

    response = client.post(
        "/v1/videos/video-1/frames",
        json=_frames_payload(frame_count=51),
    )

    assert response.status_code == 422
