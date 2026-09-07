from __future__ import annotations

import pytest

from deepfake_backend.config import Settings
from deepfake_backend.contracts import FrameInBatch, FramesUploadBody
from deepfake_backend.helpers import history_row_to_item, maybe_save_scan_thumbnail
from fakes import FakeCheckFirstStore, FakeJobStoreWithHistoryCache


def _frames_body(**overrides: object) -> FramesUploadBody:
    defaults: dict[str, object] = dict(
        user_id="user-1",
        scan_id="scan-1",
        video_total_seconds=60,
        batch_index=0,
        batch_start_frame=1,
        batch_end_frame=1,
        is_final_batch=False,
        frame_count=1,
        frames=[FrameInBatch(sequence_id=1, timestamp_seconds=0.0, mime_type="image/jpeg")],
    )
    defaults.update(overrides)
    return FramesUploadBody(**defaults)  # type: ignore[arg-type]


@pytest.mark.asyncio
async def test_maybe_save_scan_thumbnail_uploads_without_supabase_url(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    settings = Settings(
        gcs_thumbnails_bucket="thumbnails",
        thumbnail_cdn_base="https://example.test",
        supabase_url="",
    )
    assert settings.supabase_url == ""

    uploaded: dict[str, object] = {}

    async def fake_upload(**kwargs: object) -> str:
        uploaded.update(kwargs)
        return "videos/youtube_abc123.jpg"

    monkeypatch.setattr("deepfake_backend.helpers.upload_thumbnail_bytes_async", fake_upload)

    cf_store = FakeCheckFirstStore()
    job_store = FakeJobStoreWithHistoryCache()

    await maybe_save_scan_thumbnail(
        body=_frames_body(),
        video_id="abc123",
        cf_store=cf_store,
        job_store=job_store,
        auth_user_id="user-1",
        settings=settings,
        first_frame_bytes=b"jpeg-bytes",
        first_frame_mime="image/jpeg",
    )

    assert uploaded, "expected upload_thumbnail_bytes_async to be called"
    assert cf_store.thumbnails["youtube:abc123"] == "videos/youtube_abc123.jpg"
    assert job_store.cache == {}


@pytest.mark.asyncio
async def test_maybe_save_scan_thumbnail_skips_without_gcs_bucket(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    settings = Settings(gcs_thumbnails_bucket="", supabase_url="https://example.supabase.co")

    called = False

    async def fake_upload(**kwargs: object) -> str:
        nonlocal called
        called = True
        return "videos/youtube_abc123.jpg"

    monkeypatch.setattr("deepfake_backend.helpers.upload_thumbnail_bytes_async", fake_upload)

    cf_store = FakeCheckFirstStore()
    job_store = FakeJobStoreWithHistoryCache()

    await maybe_save_scan_thumbnail(
        body=_frames_body(),
        video_id="abc123",
        cf_store=cf_store,
        job_store=job_store,
        auth_user_id="user-1",
        settings=settings,
        first_frame_bytes=b"jpeg-bytes",
        first_frame_mime="image/jpeg",
    )

    assert called is False
    assert cf_store.thumbnails == {}


def test_history_row_to_item_populates_thumbnail_url_without_supabase_url() -> None:
    settings = Settings(
        gcs_thumbnails_bucket="thumbnails",
        thumbnail_cdn_base="https://storage.googleapis.com/odin-thumbnails",
        supabase_url="",
    )
    row = {
        "id": 1,
        "video_uuid": "youtube:abc123",
        "url": "https://www.youtube.com/watch?v=abc123",
        "platform_name": "YouTube",
        "channel_id": "channel-1",
        "result_shown": "Real",
        "session_status": "completed",
        "final_status": "Real",
        "coverage_status": "full",
        "analysis_status": "completed",
        "confidence_score": 92.5,
        "started_at": "2026-01-01T12:00:00+00:00",
        "ended_at": "2026-01-01T12:05:00+00:00",
        "checked_from_second": 0.0,
        "checked_to_second": 120.0,
        "thumbnail_object_key": "videos/youtube_abc123.jpg",
    }

    item = history_row_to_item(row, settings=settings)

    assert item.thumbnail_url == "https://storage.googleapis.com/odin-thumbnails/videos/youtube_abc123.jpg"


def test_history_row_to_item_no_thumbnail_url_without_gcs_bucket() -> None:
    settings = Settings(gcs_thumbnails_bucket="", supabase_url="https://example.supabase.co")
    row = {
        "id": 1,
        "video_uuid": "youtube:abc123",
        "url": "https://www.youtube.com/watch?v=abc123",
        "platform_name": "YouTube",
        "channel_id": "channel-1",
        "result_shown": "Real",
        "session_status": "completed",
        "final_status": "Real",
        "coverage_status": "full",
        "analysis_status": "completed",
        "confidence_score": 92.5,
        "started_at": "2026-01-01T12:00:00+00:00",
        "ended_at": "2026-01-01T12:05:00+00:00",
        "checked_from_second": 0.0,
        "checked_to_second": 120.0,
        "thumbnail_object_key": "videos/youtube_abc123.jpg",
    }

    item = history_row_to_item(row, settings=settings)

    assert item.thumbnail_url is None
