import json
from datetime import UTC, datetime, timedelta

import jwt
import pytest
from fastapi.testclient import TestClient

from deepfake_backend.config import Settings
from deepfake_backend.main import create_app, get_settings


def _bearer(secret: str = "test-secret") -> dict[str, str]:
    token = jwt.encode(
        {
            "sub": "user-1",
            "exp": datetime.now(tz=UTC) + timedelta(hours=1),
            "aud": "authenticated",
        },
        secret,
        algorithm="HS256",
    )
    return {"Authorization": f"Bearer {token}"}


class FakeJobStore:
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


class FakeCheckFirstStore:
    def __init__(self) -> None:
        self.thumbnails: dict[str, str] = {}
        self.touch_calls = 0

    async def touch_processing(self, **kwargs: object) -> None:
        self.touch_calls += 1

    async def get_thumbnail_object_key(self, video_uuid: str) -> str | None:
        return self.thumbnails.get(video_uuid)

    async def set_thumbnail_if_absent(self, video_uuid: str, object_key: str) -> bool:
        if video_uuid in self.thumbnails:
            return False
        self.thumbnails[video_uuid] = object_key
        return True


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
        return "users/user/videos/video/scans/scan/frames/000001.jpg"

    async def fake_to_thread(func: object, *args: object, **kwargs: object) -> object:
        calls.append(getattr(func, "__name__", "unknown"))
        return func(*args, **kwargs)  # type: ignore[operator]

    settings = Settings(supabase_jwt_secret="test-secret")
    app = create_app(settings)
    app.state.job_store = FakeUploadJobStore()
    app.dependency_overrides[get_settings] = lambda: settings
    monkeypatch.setattr("deepfake_backend.storage.upload_frame_bytes", fake_upload_frame_bytes)
    monkeypatch.setattr("deepfake_backend.main.asyncio.to_thread", fake_to_thread)
    client = TestClient(app)

    response = client.post(
        "/v1/videos/video-1/frames",
        headers=_bearer("test-secret"),
        json=_frames_payload(batch_index=1),
    )

    assert response.status_code == 200
    assert response.json()["job_id"] == "job-1"
    assert calls == ["fake_upload_frame_bytes"]


def test_upload_frames_first_batch_stores_thumbnail(monkeypatch: pytest.MonkeyPatch) -> None:
    frame_calls: list[str] = []
    thumb_calls: list[str] = []

    def fake_upload_frame_bytes(**_kwargs: object) -> str:
        frame_calls.append("frame")
        return "users/user/videos/video/scans/scan/frames/000001.jpg"

    def fake_upload_thumbnail_bytes(**_kwargs: object) -> str:
        thumb_calls.append("thumb")
        return "videos/youtube_video-1.jpg"

    async def fake_to_thread(func: object, *args: object, **kwargs: object) -> object:
        return func(*args, **kwargs)  # type: ignore[operator]

    settings = Settings(
        supabase_jwt_secret="test-secret",
        supabase_url="https://example.supabase.co",
        supabase_s3_thumbnails_bucket="thumbnails",
    )
    cf_store = FakeCheckFirstStore()
    job_store = FakeUploadJobStore()
    app = create_app(settings)
    monkeypatch.setattr("deepfake_backend.storage.upload_frame_bytes", fake_upload_frame_bytes)
    monkeypatch.setattr("deepfake_backend.main.upload_thumbnail_bytes", fake_upload_thumbnail_bytes)
    monkeypatch.setattr("deepfake_backend.main.asyncio.to_thread", fake_to_thread)
    client = TestClient(app)
    app.state.check_first_store = cf_store
    app.state.job_store = job_store
    app.dependency_overrides[get_settings] = lambda: settings

    response = client.post(
        "/v1/videos/video-1/frames",
        headers=_bearer("test-secret"),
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
        headers=_bearer("test-secret"),
        json=_frames_payload(batch_index=1),
    )
    assert second.status_code == 200
    assert thumb_calls == []


def test_upload_frames_later_batch_skips_thumbnail(monkeypatch: pytest.MonkeyPatch) -> None:
    thumb_calls: list[str] = []

    def fake_upload_frame_bytes(**_kwargs: object) -> str:
        return "users/user/videos/video/scans/scan/frames/000021.jpg"

    def fake_upload_thumbnail_bytes(**_kwargs: object) -> str:
        thumb_calls.append("thumb")
        return "videos/youtube_video-1.jpg"

    async def fake_to_thread(func: object, *args: object, **kwargs: object) -> object:
        return func(*args, **kwargs)  # type: ignore[operator]

    settings = Settings(
        supabase_jwt_secret="test-secret",
        supabase_url="https://example.supabase.co",
        supabase_s3_thumbnails_bucket="thumbnails",
    )
    cf_store = FakeCheckFirstStore()
    app = create_app(settings)
    monkeypatch.setattr("deepfake_backend.storage.upload_frame_bytes", fake_upload_frame_bytes)
    monkeypatch.setattr("deepfake_backend.main.upload_thumbnail_bytes", fake_upload_thumbnail_bytes)
    monkeypatch.setattr("deepfake_backend.main.asyncio.to_thread", fake_to_thread)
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
        headers=_bearer("test-secret"),
        json=payload,
    )

    assert response.status_code == 200
    assert thumb_calls == []
