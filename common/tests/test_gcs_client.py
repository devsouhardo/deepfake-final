from __future__ import annotations

import pytest

from deepfake_common.gcs_client import create_gcs_client, io_worker_count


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
