from __future__ import annotations

import pytest

from deepfake_common.s3_client import client_for_config, create_s3_client, io_worker_count
from deepfake_common.s3_config import S3Config, load_s3_config_from_env, s3_config_from_settings


def test_io_worker_count() -> None:
    assert io_worker_count(0, 8) == 0
    assert io_worker_count(3, 8) == 3
    assert io_worker_count(20, 8) == 8
    assert io_worker_count(5, 0) == 1


def test_create_s3_client_is_cached() -> None:
    create_s3_client.cache_clear()
    first = create_s3_client(
        "https://s3.example.test",
        "us-east-1",
        "key-id",
        "secret",
        "path",
    )
    second = create_s3_client(
        "https://s3.example.test",
        "us-east-1",
        "key-id",
        "secret",
        "path",
    )
    assert first is second


def test_client_for_config_uses_settings() -> None:
    create_s3_client.cache_clear()
    config = S3Config(
        endpoint_url="https://s3.example.test",
        region_name="eu-west-1",
        bucket="frames",
        access_key_id="ak",
        secret_access_key="sk",
        addressing_style="virtual",
        io_concurrency=4,
    )
    client = client_for_config(config)
    assert client.meta.region_name == "eu-west-1"


def test_load_s3_config_from_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("SUPABASE_S3_ENDPOINT", "https://project.supabase.co/storage/v1/s3")
    monkeypatch.setenv("SUPABASE_S3_REGION", "us-west-2")
    monkeypatch.setenv("SUPABASE_S3_BUCKET", "frames")
    monkeypatch.setenv("SUPABASE_S3_ACCESS_KEY_ID", "access")
    monkeypatch.setenv("SUPABASE_S3_SECRET_ACCESS_KEY", "secret")
    monkeypatch.setenv("SUPABASE_S3_ADDRESSING_STYLE", "path")
    monkeypatch.setenv("S3_IO_CONCURRENCY", "12")

    config = load_s3_config_from_env()
    assert config.endpoint_url.endswith("/storage/v1/s3")
    assert config.region_name == "us-west-2"
    assert config.bucket == "frames"
    assert config.addressing_style == "path"
    assert config.io_concurrency == 12


def test_load_s3_config_rejects_invalid_concurrency(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("S3_IO_CONCURRENCY", "not-a-number")
    with pytest.raises(ValueError, match="S3_IO_CONCURRENCY"):
        load_s3_config_from_env()


def test_s3_config_from_settings_object() -> None:
    class FakeSettings:
        supabase_s3_endpoint = "https://example.test"
        supabase_s3_region = "ap-southeast-1"
        supabase_s3_bucket = "bucket"
        supabase_s3_access_key_id = "a"
        supabase_s3_secret_access_key = "b"
        supabase_s3_addressing_style = "auto"
        s3_io_concurrency = 6

    config = s3_config_from_settings(FakeSettings())
    assert config.endpoint_url == "https://example.test"
    assert config.io_concurrency == 6
