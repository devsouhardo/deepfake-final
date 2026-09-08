from __future__ import annotations

from functools import lru_cache

from google.cloud import storage


@lru_cache
def create_gcs_client() -> storage.Client:
    """GCS client authenticated via Application Default Credentials (no keys)."""
    return storage.Client()


def io_worker_count(item_count: int, concurrency: int) -> int:
    if item_count <= 0:
        return 0
    return min(item_count, max(1, concurrency))
