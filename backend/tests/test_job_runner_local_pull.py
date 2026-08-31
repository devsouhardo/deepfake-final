from __future__ import annotations

import asyncio
import threading
from collections.abc import Iterator
from unittest.mock import AsyncMock, MagicMock

import pytest

from deepfake_backend import job_runner
from deepfake_backend.config import Settings


@pytest.fixture
def bg_loop() -> Iterator[asyncio.AbstractEventLoop]:
    """A running event loop on a background thread, like the real app's loop
    is while a Pub/Sub subscriber thread calls into it via run_coroutine_threadsafe."""
    loop = asyncio.new_event_loop()
    thread = threading.Thread(target=loop.run_forever, daemon=True)
    thread.start()
    try:
        yield loop
    finally:
        loop.call_soon_threadsafe(loop.stop)
        thread.join(timeout=5)
        loop.close()


def test_handle_local_pull_message_acks_on_success(
    monkeypatch: pytest.MonkeyPatch, bg_loop: asyncio.AbstractEventLoop
) -> None:
    monkeypatch.setattr(job_runner, "process_job", AsyncMock(return_value=True))
    message = MagicMock()
    message.data = b"job-1"

    job_runner.handle_local_pull_message(message, MagicMock(), Settings(), bg_loop)

    message.ack.assert_called_once()
    message.nack.assert_not_called()


def test_handle_local_pull_message_nacks_on_retryable(
    monkeypatch: pytest.MonkeyPatch, bg_loop: asyncio.AbstractEventLoop
) -> None:
    monkeypatch.setattr(job_runner, "process_job", AsyncMock(return_value=False))
    message = MagicMock()
    message.data = b"job-1"

    job_runner.handle_local_pull_message(message, MagicMock(), Settings(), bg_loop)

    message.nack.assert_called_once()
    message.ack.assert_not_called()


def test_handle_local_pull_message_nacks_on_exception(
    monkeypatch: pytest.MonkeyPatch, bg_loop: asyncio.AbstractEventLoop
) -> None:
    async def _boom(*_a: object, **_k: object) -> bool:
        raise RuntimeError("boom")

    monkeypatch.setattr(job_runner, "process_job", _boom)
    message = MagicMock()
    message.data = b"job-1"

    job_runner.handle_local_pull_message(message, MagicMock(), Settings(), bg_loop)

    message.nack.assert_called_once()
    message.ack.assert_not_called()
