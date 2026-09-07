from __future__ import annotations

import time

import pytest
from google.genai import errors as genai_errors

from deepfake_grid_analyzer.config import Settings
from deepfake_grid_analyzer.gemini_client import (
    GeminiAnalysisError,
    GeminiCallTracker,
    RequestDeadlineExceededError,
    analyze_audio_with_gemini,
)


class _FakeResponse:
    def __init__(self, text: str) -> None:
        self.text = text


class _FakeModels:
    def __init__(self, responses: list[str | Exception]) -> None:
        self._responses = responses
        self.calls = 0

    def generate_content(self, **kwargs):
        outcome = self._responses[self.calls]
        self.calls += 1
        if isinstance(outcome, Exception):
            raise outcome
        return _FakeResponse(outcome)


class _FakeClient:
    def __init__(self, responses: list[str | Exception]) -> None:
        self.models = _FakeModels(responses)


def _settings(**overrides) -> Settings:
    defaults = dict(
        gemini_api_key="test-key",
        gemini_model="gemini-3.1-flash-lite-preview",
        request_timeout_seconds=90,
        gemini_fallback_model="gemini-3-flash-preview",
    )
    defaults.update(overrides)
    return Settings(**defaults)


def _permission_error() -> genai_errors.ClientError:
    return genai_errors.ClientError(403, {"error": {"message": "denied", "status": "PERMISSION_DENIED"}})


def _quota_error() -> genai_errors.ClientError:
    return genai_errors.ClientError(429, {"error": {"message": "quota", "status": "RESOURCE_EXHAUSTED"}})


def _malformed_request_error() -> genai_errors.ClientError:
    return genai_errors.ClientError(400, {"error": {"message": "bad request", "status": "INVALID_ARGUMENT"}})


def _model_overloaded_error() -> genai_errors.ServerError:
    return genai_errors.ServerError(503, {"error": {"message": "overloaded", "status": "UNAVAILABLE"}})


def test_permission_error_is_not_retried_and_not_sent_to_fallback() -> None:
    fake_client = _FakeClient([_permission_error()])
    tracker = GeminiCallTracker()

    with pytest.raises(genai_errors.ClientError):
        analyze_audio_with_gemini(
            b"audio",
            "audio/webm",
            _settings(),
            client=fake_client,
            call_tracker=tracker,
        )

    assert fake_client.models.calls == 1
    assert tracker.count == 1


@pytest.mark.parametrize("build_error", [_quota_error, _malformed_request_error])
def test_permanent_client_errors_are_not_retried_and_not_sent_to_fallback(build_error) -> None:
    fake_client = _FakeClient([build_error()])
    tracker = GeminiCallTracker()

    with pytest.raises(genai_errors.ClientError):
        analyze_audio_with_gemini(
            b"audio",
            "audio/webm",
            _settings(),
            client=fake_client,
            call_tracker=tracker,
        )

    assert fake_client.models.calls == 1
    assert tracker.count == 1


def test_model_overloaded_error_falls_back_and_succeeds() -> None:
    fake_client = _FakeClient([_model_overloaded_error(), "No - Confidence: 5%"])
    tracker = GeminiCallTracker()

    result = analyze_audio_with_gemini(
        b"audio",
        "audio/webm",
        _settings(),
        client=fake_client,
        call_tracker=tracker,
    )

    assert result["verdict"] == "authentic"
    assert fake_client.models.calls == 2
    assert tracker.count == 2


def test_transient_error_on_both_models_retries_to_tenacity_cap() -> None:
    always_transient = [TimeoutError("network blip")] * 6
    fake_client = _FakeClient(always_transient)
    tracker = GeminiCallTracker()

    with pytest.raises(GeminiAnalysisError):
        analyze_audio_with_gemini(
            b"audio",
            "audio/webm",
            _settings(),
            client=fake_client,
            call_tracker=tracker,
        )

    assert fake_client.models.calls == 6
    assert tracker.count == 6


def test_deadline_expiry_is_not_retried_and_not_sent_to_fallback() -> None:
    """Companion to #82's test_request_deadline.py: a deadline that has already
    passed must surface as RequestDeadlineExceededError, not get reclassified as
    a retryable/fallback-worthy failure. This is the regression #88 could most
    easily reintroduce -- classifying exceptions must never touch this path."""
    fake_client = _FakeClient(["unused"])
    tracker = GeminiCallTracker()
    deadline = time.monotonic() - 1.0

    with pytest.raises(RequestDeadlineExceededError):
        analyze_audio_with_gemini(
            b"audio",
            "audio/webm",
            _settings(),
            client=fake_client,
            call_tracker=tracker,
            deadline=deadline,
        )

    assert fake_client.models.calls == 0
    assert tracker.count == 0
