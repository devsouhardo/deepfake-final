from __future__ import annotations

import httpx
import pytest
from fastapi.testclient import TestClient

from deepfake_backend.config import Settings
from deepfake_backend.main import create_app, get_settings
from fakes import FakeUploadJobStore


def test_audio_upload_over_cap_returns_413() -> None:
    settings = Settings(max_audio_upload_bytes=10)
    app = create_app(settings)
    app.state.job_store = FakeUploadJobStore()
    app.dependency_overrides[get_settings] = lambda: settings
    client = TestClient(app)

    response = client.post(
        "/v1/videos/video-1/audio",
        data={"scan_id": "scan-1", "mime_type": "audio/webm"},
        files={"audio": ("audio.webm", b"x" * 1000, "audio/webm")},
    )

    assert response.status_code == 413
    assert "MB limit" in response.json()["detail"]


def test_audio_upload_under_cap_reaches_agent(monkeypatch: pytest.MonkeyPatch) -> None:
    settings = Settings(max_audio_upload_bytes=1000)
    app = create_app(settings)
    app.state.job_store = FakeUploadJobStore()
    app.dependency_overrides[get_settings] = lambda: settings

    async def fake_post(self, path: str, **kwargs: object) -> httpx.Response:
        assert path == "/v1/analyze/audio"
        return httpx.Response(200, json={"verdict": "authentic", "confidence": 0.9})

    monkeypatch.setattr(httpx.AsyncClient, "post", fake_post)
    client = TestClient(app)

    response = client.post(
        "/v1/videos/video-1/audio",
        data={"scan_id": "scan-1", "mime_type": "audio/webm"},
        files={"audio": ("audio.webm", b"x" * 10, "audio/webm")},
    )

    assert response.status_code == 200
    assert response.json()["verdict"] == "authentic"
