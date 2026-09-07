from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from deepfake_backend.config import Settings
from deepfake_backend.main import create_app, get_settings
from fakes import FakeUploadJobStore


def _frames_payload(*, image_base64: str) -> dict:
    return {
        "user_id": "user-1",
        "scan_id": "scan-1",
        "url": "https://example.test/video",
        "page_url": "https://example.test",
        "uid": "youtube:video-1",
        "video_total_seconds": 10,
        "batch_index": 1,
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
                "image_base64": image_base64,
            }
        ],
    }


def _client(monkeypatch: pytest.MonkeyPatch) -> TestClient:
    settings = Settings()
    app = create_app(settings)
    app.state.job_store = FakeUploadJobStore()
    app.dependency_overrides[get_settings] = lambda: settings
    monkeypatch.setattr(
        "deepfake_backend.storage.upload_frame_bytes",
        lambda **_kwargs: "users/user/videos/video/scans/scan/frames/000001.jpg",
    )
    return TestClient(app)


def test_non_base64_character_returns_422_naming_sequence_id(monkeypatch: pytest.MonkeyPatch) -> None:
    client = _client(monkeypatch)

    response = client.post(
        "/v1/videos/video-1/frames",
        json=_frames_payload(image_base64="not-valid-base64!!!"),
    )

    assert response.status_code == 422
    assert "1" in response.json()["detail"]


def test_non_ascii_character_returns_422(monkeypatch: pytest.MonkeyPatch) -> None:
    client = _client(monkeypatch)

    response = client.post(
        "/v1/videos/video-1/frames",
        json=_frames_payload(image_base64="ZnJhbWU=é"),
    )

    assert response.status_code == 422
    assert "1" in response.json()["detail"]


def test_valid_raw_base64_returns_200(monkeypatch: pytest.MonkeyPatch) -> None:
    client = _client(monkeypatch)

    response = client.post(
        "/v1/videos/video-1/frames",
        json=_frames_payload(image_base64="ZnJhbWU="),
    )

    assert response.status_code == 200


def test_valid_data_url_returns_200(monkeypatch: pytest.MonkeyPatch) -> None:
    client = _client(monkeypatch)

    response = client.post(
        "/v1/videos/video-1/frames",
        json=_frames_payload(image_base64="data:image/jpeg;base64,ZnJhbWU="),
    )

    assert response.status_code == 200


def test_data_url_with_header_over_80_chars_returns_200(monkeypatch: pytest.MonkeyPatch) -> None:
    client = _client(monkeypatch)
    long_header = "data:" + "x" * 100
    assert long_header.index("data:") == 0
    assert "," not in long_header[:80]

    response = client.post(
        "/v1/videos/video-1/frames",
        json=_frames_payload(image_base64=f"{long_header},ZnJhbWU="),
    )

    assert response.status_code == 200
