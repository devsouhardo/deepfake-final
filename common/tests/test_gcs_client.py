from __future__ import annotations

import pytest

from deepfake_common.gcs_client import create_gcs_client, io_worker_count
from deepfake_common.gcs_config import GCSConfig, gcs_config_from_settings, load_gcs_config_from_env


def test_io_worker_count() -> None:
    assert io_worker_count(0, 8) == 0
    assert io_worker_count(3, 8) == 3
    assert io_worker_count(20, 8) == 8
    assert io_worker_count(5, 0) == 1


def test_create_gcs_client_is_cached(monkeypatch: pytest.MonkeyPatch) -> None:
    create_gcs_client.cache_clear()
    monkeypatch.setattr("deepfake_common.gcs_client.storage.Client", lambda: object())
    first = create_gcs_client()
    second = create_gcs_client()
    assert first is second


def test_load_gcs_config_from_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("GCS_BUCKET", "odin-frames")
    monkeypatch.setenv("GCS_IO_CONCURRENCY", "12")

    config = load_gcs_config_from_env()
    assert config.bucket == "odin-frames"
    assert config.io_concurrency == 12


def test_load_gcs_config_falls_back_to_s3_io_concurrency(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("GCS_IO_CONCURRENCY", raising=False)
    monkeypatch.setenv("S3_IO_CONCURRENCY", "5")

    config = load_gcs_config_from_env()
    assert config.io_concurrency == 5


def test_load_gcs_config_rejects_invalid_concurrency(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("GCS_IO_CONCURRENCY", "not-a-number")
    with pytest.raises(ValueError, match="GCS_IO_CONCURRENCY"):
        load_gcs_config_from_env()


def test_gcs_config_from_settings_object() -> None:
    class FakeSettings:
        gcs_bucket = "bucket"
        gcs_io_concurrency = 6

    config = gcs_config_from_settings(FakeSettings())
    assert config.bucket == "bucket"
    assert config.io_concurrency == 6
