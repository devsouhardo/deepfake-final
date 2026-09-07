from __future__ import annotations

import pytest

from deepfake_common.s3_client import client_for_config, create_s3_client, io_worker_count
from deepfake_common.s3_config import S3Config, load_s3_config_from_env, s3_config_from_settings


def test_io_worker_count() -> None:
    assert io_worker_count(0, 8) == 0
    assert io_worker_count(3, 8) == 3
    assert io_worker_count(20, 8) == 8
    assert io_worker_count(5, 0) == 1


def test_create_s3_client_is_cached(monkeypatch: pytest.MonkeyPatch) -> None:
    create_s3_client.cache_clear()
    monkeypatch.setattr("deepfake_common.s3_client.storage.Client", lambda: object())
    first = create_s3_client()
    second = create_s3_client()
    assert first is second


def test_client_for_config_uses_cached_client(monkeypatch: pytest.MonkeyPatch) -> None:
    create_s3_client.cache_clear()
    sentinel = object()
    monkeypatch.setattr("deepfake_common.s3_client.storage.Client", lambda: sentinel)
    config = S3Config(bucket="frames", io_concurrency=4)
    client = client_for_config(config)
    assert client is sentinel


def test_load_s3_config_from_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("GCS_BUCKET", "odin-frames")
    monkeypatch.setenv("GCS_IO_CONCURRENCY", "12")

    config = load_s3_config_from_env()
    assert config.bucket == "odin-frames"
    assert config.io_concurrency == 12


def test_load_s3_config_falls_back_to_s3_io_concurrency(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("GCS_IO_CONCURRENCY", raising=False)
    monkeypatch.setenv("S3_IO_CONCURRENCY", "5")

    config = load_s3_config_from_env()
    assert config.io_concurrency == 5


def test_load_s3_config_rejects_invalid_concurrency(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("GCS_IO_CONCURRENCY", "not-a-number")
    with pytest.raises(ValueError, match="GCS_IO_CONCURRENCY"):
        load_s3_config_from_env()


def test_s3_config_from_settings_object() -> None:
    class FakeSettings:
        gcs_bucket = "bucket"
        gcs_io_concurrency = 6

    config = s3_config_from_settings(FakeSettings())
    assert config.bucket == "bucket"
    assert config.io_concurrency == 6
