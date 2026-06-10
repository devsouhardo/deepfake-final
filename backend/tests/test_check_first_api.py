from __future__ import annotations

from fastapi.testclient import TestClient

from deepfake_backend.config import Settings
from deepfake_backend.main import create_app
from fakes import FakeCheckFirstStore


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
