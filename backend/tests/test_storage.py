import time
from unittest.mock import MagicMock

import pytest

from deepfake_backend.config import Settings
from deepfake_common import create_gcs_client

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
    blobs_by_key: dict[str, MagicMock] = {}
    mock_client = MagicMock()

    def blob_for(key: str) -> MagicMock:
        return blobs_by_key.setdefault(key, MagicMock())

    mock_client.bucket.return_value.blob.side_effect = blob_for
    monkeypatch.setattr(
        "deepfake_backend.storage._gcs_client",
        lambda _settings: mock_client,
    )
    settings = Settings(gcs_bucket="mybucket")
    delete_objects_by_keys(["a.jpg", "a.jpg", "b.png"], settings=settings)

    assert set(blobs_by_key) == {"a.jpg", "b.png"}
    for blob in blobs_by_key.values():
        blob.delete.assert_called_once()


def test_upload_frame_bytes_accepts_unhashable_settings(monkeypatch: pytest.MonkeyPatch) -> None:
    create_gcs_client.cache_clear()
    mock_client = MagicMock()
    monkeypatch.setattr("deepfake_common.gcs_client.storage.Client", lambda: mock_client)
    settings = Settings(gcs_bucket="mybucket")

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
    mock_client.bucket.assert_called_with("mybucket")
    mock_client.bucket.return_value.blob.return_value.upload_from_string.assert_called_once_with(
        b"frame", content_type="image/jpeg"
    )


def test_thumbnail_object_key_shape() -> None:
    key = thumbnail_object_key("youtube:abc123")
    assert key == "videos/youtube_abc123.jpg"


def test_upload_thumbnail_bytes_uses_thumbnails_bucket(monkeypatch: pytest.MonkeyPatch) -> None:
    create_gcs_client.cache_clear()
    mock_client = MagicMock()
    monkeypatch.setattr("deepfake_common.gcs_client.storage.Client", lambda: mock_client)
    settings = Settings(
        gcs_bucket="frames",
        gcs_thumbnails_bucket="thumbnails",
        thumbnail_cdn_base="https://example.test",
    )

    key = upload_thumbnail_bytes(
        video_uuid="youtube:abc123",
        body=b"thumb",
        content_type="image/jpeg",
        settings=settings,
    )

    assert key == "videos/youtube_abc123.jpg"
    mock_client.bucket.assert_called_with("thumbnails")
    mock_client.bucket.return_value.blob.return_value.upload_from_string.assert_called_once_with(
        b"thumb", content_type="image/jpeg"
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
    settings = Settings(gcs_bucket="mybucket", gcs_io_concurrency=4)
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

    def slow_delete() -> None:
        nonlocal active, peak
        with lock:
            active += 1
            peak = max(peak, active)
        time.sleep(0.05)
        with lock:
            active -= 1

    mock_client = MagicMock()
    blob = MagicMock()
    blob.delete = MagicMock(side_effect=slow_delete)
    mock_client.bucket.return_value.blob.return_value = blob
    monkeypatch.setattr(
        "deepfake_backend.storage._gcs_client",
        lambda _settings: mock_client,
    )
    settings = Settings(gcs_bucket="mybucket", gcs_io_concurrency=4)

    started = time.monotonic()
    delete_objects_by_keys([f"k{i}.jpg" for i in range(4)], settings=settings)
    elapsed = time.monotonic() - started

    assert blob.delete.call_count == 4
    assert peak >= 2
    assert elapsed < 0.16


def test_thumbnail_public_url_uses_cdn_base() -> None:
    settings = Settings(
        thumbnail_cdn_base="https://storage.googleapis.com/odin-thumbnails",
        gcs_thumbnails_bucket="thumbnails",
    )
    url = thumbnail_public_url("videos/youtube_abc123.jpg", settings=settings)
    assert url == "https://storage.googleapis.com/odin-thumbnails/videos/youtube_abc123.jpg"


def test_thumbnail_public_url_ignores_supabase_url() -> None:
    settings = Settings(
        supabase_url="https://example.supabase.co",
        thumbnail_cdn_base="https://storage.googleapis.com/odin-thumbnails",
        gcs_thumbnails_bucket="thumbnails",
    )
    url = thumbnail_public_url("videos/youtube_abc123.jpg", settings=settings)
    assert url == "https://storage.googleapis.com/odin-thumbnails/videos/youtube_abc123.jpg"


def test_thumbnail_public_url_raises_without_cdn_base() -> None:
    # model_construct bypasses Settings' own validator (which now forbids this
    # pairing at boot) so we can still exercise thumbnail_public_url's own
    # guarantee -- it raises rather than building a broken URL (#50) -- as a
    # guarantee distinct from and below the startup pairing check (#85).
    settings = Settings.model_construct(gcs_thumbnails_bucket="thumbnails", supabase_url="")
    with pytest.raises(RuntimeError):
        thumbnail_public_url("videos/youtube_abc123.jpg", settings=settings)
