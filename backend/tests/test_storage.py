import time
from unittest.mock import MagicMock

import pytest

from deepfake_backend.config import Settings
from deepfake_common import create_s3_client

from deepfake_backend.storage import (
    DecodedFrameUpload,
    delete_objects_by_keys,
    frame_object_key,
    sanitize_segment,
    thumbnail_object_key,
    thumbnail_public_url,
    upload_frame_bytes,
    upload_frames_parallel,
    upload_thumbnail_bytes,
)


def test_sanitize_segment_strips_unsafe_chars() -> None:
    assert sanitize_segment("a b/c") == "a_b_c"


def test_frame_object_key_shape() -> None:
    k = frame_object_key(
        user_id="user@1",
        video_id="vid#1",
        scan_id="scan 1",
        sequence_id=42,
        ext="jpg",
    )
    assert k.startswith("users/")
    assert "videos" in k
    assert "scans" in k
    assert k.endswith("000042.jpg")


def test_delete_objects_by_keys_calls_delete_object(monkeypatch: pytest.MonkeyPatch) -> None:
    mock_client = MagicMock()
    mock_client.delete_object = MagicMock()
    monkeypatch.setattr(
        "deepfake_backend.storage._s3_client",
        lambda _settings: mock_client,
    )
    settings = Settings(
        supabase_s3_endpoint="http://localhost:9000",
        supabase_s3_bucket="mybucket",
        supabase_s3_access_key_id="x",
        supabase_s3_secret_access_key="y",
    )
    delete_objects_by_keys(["a.jpg", "a.jpg", "b.png"], settings=settings)
    assert mock_client.delete_object.call_count == 2
    keys_called = {c.kwargs["Key"] for c in mock_client.delete_object.call_args_list}
    assert keys_called == {"a.jpg", "b.png"}


def test_upload_frame_bytes_accepts_unhashable_settings(monkeypatch: pytest.MonkeyPatch) -> None:
    create_s3_client.cache_clear()
    mock_client = MagicMock()
    monkeypatch.setattr("deepfake_common.s3_client.boto3.client", lambda *_, **__: mock_client)
    settings = Settings(
        supabase_s3_endpoint="http://localhost:9000",
        supabase_s3_bucket="mybucket",
        supabase_s3_access_key_id="x",
        supabase_s3_secret_access_key="y",
    )

    key = upload_frame_bytes(
        user_id="user",
        video_id="video",
        scan_id="scan",
        sequence_id=1,
        body=b"frame",
        content_type="image/jpeg",
        settings=settings,
    )

    assert key.endswith("000001.jpg")
    mock_client.put_object.assert_called_once()


def test_thumbnail_object_key_shape() -> None:
    key = thumbnail_object_key("youtube:abc123")
    assert key == "videos/youtube_abc123.jpg"


def test_upload_thumbnail_bytes_uses_thumbnails_bucket(monkeypatch: pytest.MonkeyPatch) -> None:
    create_s3_client.cache_clear()
    mock_client = MagicMock()
    monkeypatch.setattr("deepfake_common.s3_client.boto3.client", lambda *_, **__: mock_client)
    settings = Settings(
        supabase_s3_endpoint="http://localhost:9000",
        supabase_s3_bucket="frames",
        supabase_s3_thumbnails_bucket="thumbnails",
        supabase_s3_access_key_id="x",
        supabase_s3_secret_access_key="y",
    )

    key = upload_thumbnail_bytes(
        video_uuid="youtube:abc123",
        body=b"thumb",
        content_type="image/jpeg",
        settings=settings,
    )

    assert key == "videos/youtube_abc123.jpg"
    mock_client.put_object.assert_called_once_with(
        Bucket="thumbnails",
        Key="videos/youtube_abc123.jpg",
        Body=b"thumb",
        ContentType="image/jpeg",
    )


@pytest.mark.asyncio
async def test_upload_frames_parallel_runs_concurrently(monkeypatch: pytest.MonkeyPatch) -> None:
    active = 0
    peak = 0
    lock = __import__("threading").Lock()

    def slow_upload(**kwargs: object) -> str:
        nonlocal active, peak
        with lock:
            active += 1
            peak = max(peak, active)
        time.sleep(0.05)
        with lock:
            active -= 1
        seq = int(kwargs["sequence_id"])
        return f"users/u/videos/v/scans/s/frames/{seq:06d}.jpg"

    monkeypatch.setattr("deepfake_backend.storage.upload_frame_bytes", slow_upload)
    settings = Settings(
        supabase_s3_endpoint="http://localhost:9000",
        supabase_s3_bucket="mybucket",
        s3_io_concurrency=4,
    )
    frames = [
        DecodedFrameUpload(sequence_id=i, timestamp_seconds=float(i), mime_type="image/jpeg", body=b"x")
        for i in range(1, 5)
    ]

    started = time.monotonic()
    results = await upload_frames_parallel(
        frames,
        user_id="user",
        video_id="video",
        scan_id="scan",
        settings=settings,
    )
    elapsed = time.monotonic() - started

    assert [row["sequence_id"] for row in results] == [1, 2, 3, 4]
    assert peak >= 2
    assert elapsed < 0.16


def test_delete_objects_by_keys_parallel_runs_concurrently(monkeypatch: pytest.MonkeyPatch) -> None:
    active = 0
    peak = 0
    lock = __import__("threading").Lock()

    def slow_delete(**kwargs: object) -> None:
        nonlocal active, peak
        with lock:
            active += 1
            peak = max(peak, active)
        time.sleep(0.05)
        with lock:
            active -= 1

    mock_client = MagicMock()
    mock_client.delete_object = MagicMock(side_effect=slow_delete)
    monkeypatch.setattr(
        "deepfake_backend.storage._s3_client",
        lambda _settings: mock_client,
    )
    settings = Settings(
        supabase_s3_endpoint="http://localhost:9000",
        supabase_s3_bucket="mybucket",
        s3_io_concurrency=4,
    )

    started = time.monotonic()
    delete_objects_by_keys([f"k{i}.jpg" for i in range(4)], settings=settings)
    elapsed = time.monotonic() - started

    assert mock_client.delete_object.call_count == 4
    assert peak >= 2
    assert elapsed < 0.16


def test_thumbnail_public_url() -> None:
    settings = Settings(
        supabase_url="https://example.supabase.co",
        supabase_s3_thumbnails_bucket="thumbnails",
    )
    url = thumbnail_public_url("videos/youtube_abc123.jpg", settings=settings)
    assert url == "https://example.supabase.co/storage/v1/object/public/thumbnails/videos/youtube_abc123.jpg"
