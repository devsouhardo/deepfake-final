import pytest
from fastapi.testclient import TestClient

from deepfake_backend.config import Settings
from deepfake_backend.main import create_app, get_settings
from fakes import (
    FakeCheckFirstStore,
    FakeJobStore,
    FakeUploadJobStore,
    bearer,
)


def _frames_payload(*, batch_index: int = 1) -> dict:
    return {
        "user_id": "user-1",
        "scan_id": "scan-1",
        "url": "https://example.test/video",
        "page_url": "https://example.test",
        "uid": "youtube:video-1",
        "video_total_seconds": 10,
        "batch_index": batch_index,
        "batch_start_frame": 1,
        "batch_end_frame": 1,
        "is_final_batch": True,
        "frame_count": 1,
        "enqueue": True,
        "frames": [
            {
                "sequence_id": 1,
                "timestamp_seconds": 0,
                "mime_type": "image/jpeg",
                "image_base64": "ZnJhbWU=",
            }
        ],
    }


def test_extension_origin_preflight_is_allowed() -> None:
    origin = "chrome-extension://heelcagolokdacibljnogipakjfjamke"
    client = TestClient(create_app(Settings()))

    response = client.options(
        "/v1/videos/PTf_Z8A2Usc/frames",
        headers={
            "Origin": origin,
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type",
        },
    )

    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == origin


def test_get_job_returns_agent_response() -> None:
    app = create_app(Settings())
    app.state.job_store = FakeJobStore()
    client = TestClient(app)

    response = client.get("/v1/jobs/job-1")

    assert response.status_code == 200
    assert response.json()["agent_response"] == {"status": "ok", "confidence": 88}


def test_upload_frames_offloads_s3_upload(monkeypatch: pytest.MonkeyPatch) -> None:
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
        json=_frames_payload(batch_index=1),
    )

    assert response.status_code == 200
    assert response.json()["job_id"] == "job-1"
    assert calls == ["upload_frame_bytes"]


def test_upload_frames_first_batch_stores_thumbnail(monkeypatch: pytest.MonkeyPatch) -> None:
    frame_calls: list[str] = []
    thumb_calls: list[str] = []

    def fake_upload_frame_bytes(**_kwargs: object) -> str:
        frame_calls.append("frame")
        return "users/user/videos/video/scans/scan/frames/000001.jpg"

    async def fake_upload_thumbnail_bytes_async(**_kwargs: object) -> str:
        thumb_calls.append("thumb")
        return "videos/youtube_video-1.jpg"

    settings = Settings(
        supabase_jwt_secret="test-secret",
        supabase_url="https://example.supabase.co",
        gcs_thumbnails_bucket="thumbnails",
        thumbnail_cdn_base="https://example.test",
    )
    cf_store = FakeCheckFirstStore()
    job_store = FakeUploadJobStore()
    app = create_app(settings)
    monkeypatch.setattr("deepfake_backend.storage.upload_frame_bytes", fake_upload_frame_bytes)
    monkeypatch.setattr("deepfake_backend.helpers.upload_thumbnail_bytes_async", fake_upload_thumbnail_bytes_async)
    client = TestClient(app)
    app.state.check_first_store = cf_store
    app.state.job_store = job_store
    app.dependency_overrides[get_settings] = lambda: settings

    response = client.post(
        "/v1/videos/video-1/frames",
        headers=bearer("test-secret"),
        json=_frames_payload(batch_index=1),
    )

    assert response.status_code == 200
    assert frame_calls == ["frame"]
    assert thumb_calls == ["thumb"]
    assert cf_store.thumbnails["youtube:video-1"] == "videos/youtube_video-1.jpg"
    assert job_store.invalidated_user == "user-1"

    thumb_calls.clear()
    second = client.post(
        "/v1/videos/video-1/frames",
        headers=bearer("test-secret"),
        json=_frames_payload(batch_index=1),
    )
    assert second.status_code == 200
    assert thumb_calls == []


def test_upload_frames_later_batch_skips_thumbnail(monkeypatch: pytest.MonkeyPatch) -> None:
    thumb_calls: list[str] = []

    def fake_upload_frame_bytes(**_kwargs: object) -> str:
        return "users/user/videos/video/scans/scan/frames/000021.jpg"

    async def fake_upload_thumbnail_bytes_async(**_kwargs: object) -> str:
        thumb_calls.append("thumb")
        return "videos/youtube_video-1.jpg"

    settings = Settings(
        supabase_jwt_secret="test-secret",
        supabase_url="https://example.supabase.co",
        gcs_thumbnails_bucket="thumbnails",
        thumbnail_cdn_base="https://example.test",
    )
    cf_store = FakeCheckFirstStore()
    app = create_app(settings)
    monkeypatch.setattr("deepfake_backend.storage.upload_frame_bytes", fake_upload_frame_bytes)
    monkeypatch.setattr("deepfake_backend.helpers.upload_thumbnail_bytes_async", fake_upload_thumbnail_bytes_async)
    client = TestClient(app)
    app.state.check_first_store = cf_store
    app.state.job_store = FakeUploadJobStore()
    app.dependency_overrides[get_settings] = lambda: settings

    payload = _frames_payload(batch_index=2)
    payload["batch_start_frame"] = 21
    payload["batch_end_frame"] = 21
    payload["frames"][0]["sequence_id"] = 21

    response = client.post(
        "/v1/videos/video-1/frames",
        headers=bearer("test-secret"),
        json=payload,
    )

    assert response.status_code == 200
    assert thumb_calls == []
