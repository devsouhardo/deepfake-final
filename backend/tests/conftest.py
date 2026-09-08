from __future__ import annotations

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent))


@pytest.fixture(autouse=True)
def _no_real_gcs(monkeypatch: pytest.MonkeyPatch) -> None:
    """Fail loudly if a test reaches real GCS.

    The worker loop deletes frames after a successful job (redis_store.py) on a
    thread pool that can outlive the test, and that delete only logs its errors.
    Unpatched it fired a real storage.googleapis.com call while the suite still
    reported green, so the tests silently depended on ADC and the network.

    Patched at the same seam the tests use, so a test's own monkeypatch of
    storage.Client overrides this and anything unpatched is a hard error.
    """
    from deepfake_common.gcs_client import create_gcs_client

    def _forbidden(*_args: object, **_kwargs: object) -> object:
        raise AssertionError(
            "test attempted a real GCS call; patch "
            "deepfake_common.gcs_client.storage.Client in the test"
        )

    create_gcs_client.cache_clear()
    monkeypatch.setattr("deepfake_common.gcs_client.storage.Client", _forbidden)
    yield
    create_gcs_client.cache_clear()
