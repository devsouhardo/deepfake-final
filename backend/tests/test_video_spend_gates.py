from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient

from deepfake_backend.config import Settings
from deepfake_backend.main import create_app
from fakes import FakeAccountsStore, FakeUploadJobStore, auth_header

SECRET = "unit-test-secret"


def _settings(**overrides: object) -> Settings:
    return Settings(
        supabase_jwt_secret=SECRET,
        check_first_enabled=False,
        user_db_enabled=True,
        database_url="",
        **overrides,  # type: ignore[arg-type]
    )


def _make_client(settings: Settings, *, account_overrides: dict | None = None) -> TestClient:
    app = create_app(settings)
    app.state.job_store = FakeUploadJobStore()
    app.state.check_first_store = None
    app.state.user_accounts_store = FakeAccountsStore(account_overrides=account_overrides)
    c = TestClient(app)
    c.auth_headers = auth_header(SECRET)  # type: ignore[attr-defined]
    return c


def _frames_payload() -> dict:
    return {
        "user_id": "anon",
        "scan_id": "scan-1",
        "video_total_seconds": 10,
        "batch_index": 0,
        "batch_start_frame": 1,
        "batch_end_frame": 1,
        "is_final_batch": True,
        "frame_count": 1,
        "frames": [
            {"sequence_id": 1, "timestamp_seconds": 0.0, "mime_type": "image/jpeg", "image_base64": "AA=="}
        ],
        "enqueue": False,
    }


def _audio_files() -> dict:
    return {"audio": ("audio.webm", b"x" * 10, "audio/webm")}


def _audio_data() -> dict:
    return {"scan_id": "scan-1", "mime_type": "audio/webm"}


def test_frames_upload_requires_auth_when_user_db_enabled() -> None:
    client = _make_client(_settings())
    response = client.post("/v1/videos/video-1/frames", json=_frames_payload())
    assert response.status_code == 401


def test_frames_upload_rejects_daily_limit_and_skips_gcs() -> None:
    client = _make_client(
        _settings(daily_limit_paid=1),
        account_overrides={"access_status": "paid", "videos_checked_today": 1},
    )
    response = client.post(
        "/v1/videos/video-1/frames",
        json=_frames_payload(),
        headers=client.auth_headers,  # type: ignore[attr-defined]
    )
    assert response.status_code == 403
    assert response.json()["detail"]["code"] == "daily_limit"


@pytest.mark.parametrize(
    ("overrides", "expected_code"),
    [
        ({"onboarding_status": "blocked"}, "account_blocked"),
        (
            {
                "access_status": "trial",
                "trial_ends_at": (datetime.now(tz=UTC) - timedelta(days=1)).isoformat(),
            },
            "trial_expired",
        ),
        ({"payment_status": "past_due"}, "payment_required"),
    ],
)
def test_frames_upload_rejects_gated_accounts(overrides: dict, expected_code: str) -> None:
    client = _make_client(_settings(), account_overrides=overrides)
    response = client.post(
        "/v1/videos/video-1/frames",
        json=_frames_payload(),
        headers=client.auth_headers,  # type: ignore[attr-defined]
    )
    assert response.status_code == 403
    assert response.json()["detail"]["code"] == expected_code


def test_audio_upload_requires_auth_when_user_db_enabled() -> None:
    client = _make_client(_settings())
    response = client.post("/v1/videos/video-1/audio", data=_audio_data(), files=_audio_files())
    assert response.status_code == 401


def test_audio_upload_rejects_daily_limit() -> None:
    client = _make_client(
        _settings(daily_limit_paid=1),
        account_overrides={"access_status": "paid", "videos_checked_today": 1},
    )
    response = client.post(
        "/v1/videos/video-1/audio",
        data=_audio_data(),
        files=_audio_files(),
        headers=client.auth_headers,  # type: ignore[attr-defined]
    )
    assert response.status_code == 403
    assert response.json()["detail"]["code"] == "daily_limit"


@pytest.mark.parametrize(
    ("overrides", "expected_code"),
    [
        ({"onboarding_status": "blocked"}, "account_blocked"),
        (
            {
                "access_status": "trial",
                "trial_ends_at": (datetime.now(tz=UTC) - timedelta(days=1)).isoformat(),
            },
            "trial_expired",
        ),
        ({"payment_status": "past_due"}, "payment_required"),
    ],
)
def test_audio_upload_rejects_gated_accounts(overrides: dict, expected_code: str) -> None:
    client = _make_client(_settings(), account_overrides=overrides)
    response = client.post(
        "/v1/videos/video-1/audio",
        data=_audio_data(),
        files=_audio_files(),
        headers=client.auth_headers,  # type: ignore[attr-defined]
    )
    assert response.status_code == 403
    assert response.json()["detail"]["code"] == expected_code
