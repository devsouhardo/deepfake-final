from __future__ import annotations

from pathlib import Path

import pytest
from PIL import Image

from deepfake_grid_analyzer.config import Settings
from deepfake_grid_analyzer.gemini_client import (
    GeminiAnalysisError,
    GeminiCallTracker,
    analyze_audio_with_gemini,
    analyze_grids_with_gemini,
    create_gemini_client,
)
from deepfake_grid_analyzer.grids import GridImage


def _make_grid(path: Path) -> GridImage:
    Image.new("RGB", (64, 64), color=(255, 255, 255)).save(path, format="PNG")
    return GridImage(name=path.name, data=path.read_bytes())


class _FakeResponse:
    def __init__(self, text: str) -> None:
        self.text = text


class _FakeModels:
    def __init__(self, responses: list[str | Exception]) -> None:
        self._responses = responses
        self.calls = 0
        self.calls_payloads = []

    def generate_content(self, **kwargs):
        self.calls_payloads.append(kwargs)
        response_text = self._responses[self.calls]
        self.calls += 1
        if isinstance(response_text, Exception):
            raise response_text
        response = _FakeResponse(response_text)
        return response


class _FakeClient:
    def __init__(self, responses: list[str | Exception]) -> None:
        self.models = _FakeModels(responses)
        self.files = _FakeFiles()


class _FakeUploadedFile:
    uri = "file://uploaded-audio"


class _FakeFiles:
    def __init__(self) -> None:
        self.uploaded = []

    def upload(self, *, file: str):
        self.uploaded.append(file)
        return _FakeUploadedFile()


def test_analyze_grids_with_gemini_repairs_invalid_response(monkeypatch, tmp_path: Path) -> None:
    grid = _make_grid(tmp_path / "grid_001.png")

    fake_client = _FakeClient(["not valid", "Yes - Confidence: 91%\nFrames: 61"])
    monkeypatch.setattr("deepfake_grid_analyzer.gemini_client.create_gemini_client", lambda settings: fake_client)

    result = analyze_grids_with_gemini(
        [grid],
        Settings(gemini_api_key="test-key", gemini_model="gemini-3.1-flash-lite-preview", request_timeout_seconds=90),
        frame_bounds=(61, 80),
    )

    assert result.is_deepfake is True
    assert result.confidence == 91
    assert result.frame_indices == (61,)
    image_part = fake_client.models.calls_payloads[0]["contents"][1]
    assert image_part.inline_data.mime_type == "image/png"


def test_analyze_audio_with_gemini_uses_one_line_audio_prompt(monkeypatch) -> None:
    fake_client = _FakeClient(["Yes - Confidence: 88%"])
    monkeypatch.setattr("deepfake_grid_analyzer.gemini_client.create_gemini_client", lambda settings: fake_client)

    result = analyze_audio_with_gemini(
        b"audio",
        "audio/webm",
        Settings(gemini_api_key="test-key", gemini_model="gemini-3.1-flash-lite-preview", request_timeout_seconds=90),
    )

    assert result["verdict"] == "deepfake"
    assert result["confidence"] == 88
    prompt = fake_client.models.calls_payloads[0]["contents"][0]
    assert "FOCUS EXCLUSIVELY on human speech and voice analysis" in prompt
    assert "Respond with exactly one line and nothing else." in prompt


def test_analyze_audio_with_gemini_falls_back_to_configured_model(monkeypatch) -> None:
    fake_client = _FakeClient([RuntimeError("primary unavailable"), "No - Confidence: 0%"])
    monkeypatch.setattr("deepfake_grid_analyzer.gemini_client.create_gemini_client", lambda settings: fake_client)

    result = analyze_audio_with_gemini(
        b"audio",
        "audio/webm",
        Settings(
            gemini_api_key="test-key",
            gemini_model="gemini-3.1-flash-lite-preview",
            request_timeout_seconds=90,
            gemini_fallback_model="gemini-3-flash-preview",
        ),
    )

    assert result["verdict"] == "authentic"
    assert [call["model"] for call in fake_client.models.calls_payloads] == [
        "gemini-3.1-flash-lite-preview",
        "gemini-3-flash-preview",
    ]


def test_create_gemini_client_uses_vertex_branch_when_enabled(monkeypatch) -> None:
    captured = {}

    def fake_client(**kwargs):
        captured.update(kwargs)
        return "vertex-client"

    monkeypatch.setattr("deepfake_grid_analyzer.gemini_client.genai.Client", fake_client)

    settings = Settings(
        gemini_api_key="",
        gemini_model="gemini-3.1-flash-lite-preview",
        request_timeout_seconds=90,
        gemini_use_vertex=True,
        gcp_project="odin-deepfake",
        gcp_location="global",
    )

    result = create_gemini_client(settings)

    assert result == "vertex-client"
    assert captured["vertexai"] is True
    assert captured["project"] == "odin-deepfake"
    assert captured["location"] == "global"
    assert "api_key" not in captured


def test_create_gemini_client_uses_api_key_branch_by_default(monkeypatch) -> None:
    captured = {}

    def fake_client(**kwargs):
        captured.update(kwargs)
        return "api-key-client"

    monkeypatch.setattr("deepfake_grid_analyzer.gemini_client.genai.Client", fake_client)

    settings = Settings(
        gemini_api_key="test-key",
        gemini_model="gemini-3.1-flash-lite-preview",
        request_timeout_seconds=90,
    )

    result = create_gemini_client(settings)

    assert result == "api-key-client"
    assert captured["api_key"] == "test-key"
    assert "vertexai" not in captured


def test_call_tracker_counts_one_call_for_a_clean_response(monkeypatch, tmp_path: Path) -> None:
    """The common case -- a well-formed response on the first try -- must
    report exactly the one real Gemini call that was actually made (#51)."""
    grid = _make_grid(tmp_path / "grid_001.png")
    fake_client = _FakeClient(["No - Confidence: 12%\nFrames: none"])
    monkeypatch.setattr("deepfake_grid_analyzer.gemini_client.create_gemini_client", lambda settings: fake_client)
    tracker = GeminiCallTracker()

    analyze_grids_with_gemini(
        [grid],
        Settings(gemini_api_key="test-key", gemini_model="gemini-3.1-flash-lite-preview", request_timeout_seconds=90),
        frame_bounds=(1, 20),
        call_tracker=tracker,
    )

    assert tracker.count == 1
    assert fake_client.models.calls == 1


def test_call_tracker_counts_repair_round_trip(monkeypatch, tmp_path: Path) -> None:
    """A malformed first response that gets fixed by the repair prompt is two
    real Gemini calls, not one -- undercounting this is the core of #51."""
    grid = _make_grid(tmp_path / "grid_001.png")
    fake_client = _FakeClient(["not valid", "Yes - Confidence: 91%\nFrames: 61"])
    monkeypatch.setattr("deepfake_grid_analyzer.gemini_client.create_gemini_client", lambda settings: fake_client)
    tracker = GeminiCallTracker()

    analyze_grids_with_gemini(
        [grid],
        Settings(gemini_api_key="test-key", gemini_model="gemini-3.1-flash-lite-preview", request_timeout_seconds=90),
        frame_bounds=(61, 80),
        call_tracker=tracker,
    )

    assert tracker.count == 2
    assert fake_client.models.calls == 2


def test_call_tracker_counts_model_fallback_attempt(monkeypatch) -> None:
    """Primary model failing over to the fallback model is two real calls."""
    fake_client = _FakeClient([RuntimeError("primary unavailable"), "No - Confidence: 0%"])
    monkeypatch.setattr("deepfake_grid_analyzer.gemini_client.create_gemini_client", lambda settings: fake_client)
    tracker = GeminiCallTracker()

    analyze_audio_with_gemini(
        b"audio",
        "audio/webm",
        Settings(
            gemini_api_key="test-key",
            gemini_model="gemini-3.1-flash-lite-preview",
            request_timeout_seconds=90,
            gemini_fallback_model="gemini-3-flash-preview",
        ),
        call_tracker=tracker,
    )

    assert tracker.count == 2


def test_call_tracker_accumulates_across_tenacity_retries(monkeypatch, tmp_path: Path) -> None:
    """When both the primary and fallback model fail on every tenacity attempt,
    analyze_grids_with_gemini retries the whole call up to 3 times -- each
    attempt burning up to 2 real Gemini calls (primary + fallback), for a
    worst-case real multiplier of 6 calls per one logical backend job. The
    tracker must reflect the true total, not the number of logical attempts."""
    grid = _make_grid(tmp_path / "grid_001.png")
    always_failing = [RuntimeError("down")] * 6
    fake_client = _FakeClient(always_failing)
    monkeypatch.setattr("deepfake_grid_analyzer.gemini_client.create_gemini_client", lambda settings: fake_client)
    tracker = GeminiCallTracker()

    with pytest.raises(GeminiAnalysisError):
        analyze_grids_with_gemini(
            [grid],
            Settings(
                gemini_api_key="test-key",
                gemini_model="gemini-3.1-flash-lite-preview",
                request_timeout_seconds=90,
                gemini_fallback_model="gemini-3-flash-preview",
            ),
            frame_bounds=(1, 20),
            call_tracker=tracker,
        )

    assert tracker.count == 6
    assert fake_client.models.calls == 6


def test_create_gemini_client_rejects_vertex_without_project() -> None:
    settings = Settings(
        gemini_api_key="",
        gemini_model="gemini-2.5-flash-lite",
        request_timeout_seconds=90,
        gemini_use_vertex=True,
    )

    with pytest.raises(GeminiAnalysisError):
        create_gemini_client(settings)
