from __future__ import annotations

from functools import lru_cache

from google.cloud import storage

from .s3_config import S3Config


@lru_cache
def create_s3_client() -> storage.Client:
    """GCS client authenticated via Application Default Credentials (no keys)."""
    return storage.Client()


def client_for_config(config: S3Config) -> storage.Client:
    return create_s3_client()


def io_worker_count(item_count: int, concurrency: int) -> int:
    if item_count <= 0:
        return 0
    return min(item_count, max(1, concurrency))
