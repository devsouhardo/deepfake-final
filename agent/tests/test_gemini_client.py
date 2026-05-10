from __future__ import annotations

from pathlib import Path

from PIL import Image

from deepfake_grid_analyzer.config import Settings
from deepfake_grid_analyzer.gemini_client import analyze_audio_with_gemini, analyze_grids_with_gemini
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
    monkeypatch.setattr("deepfake_grid_analyzer.gemini_client.genai.Client", lambda api_key: fake_client)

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


def test_analyze_audio_with_gemini_uses_one_line_audio_prompt(monkeypatch, tmp_path: Path) -> None:
    audio_path = tmp_path / "audio.webm"
    audio_path.write_bytes(b"audio")

    fake_client = _FakeClient(["Yes - Confidence: 88%"])
    monkeypatch.setattr("deepfake_grid_analyzer.gemini_client.genai.Client", lambda api_key: fake_client)

    result = analyze_audio_with_gemini(
        audio_path,
        "audio/webm",
        Settings(gemini_api_key="test-key", gemini_model="gemini-3.1-flash-lite-preview", request_timeout_seconds=90),
    )

    assert result["verdict"] == "deepfake"
    assert result["confidence"] == 88
    prompt = fake_client.models.calls_payloads[0]["contents"][0]
    assert "FOCUS EXCLUSIVELY on human speech and voice analysis" in prompt
    assert "Respond with exactly one line and nothing else." in prompt


def test_analyze_audio_with_gemini_falls_back_to_configured_model(monkeypatch, tmp_path: Path) -> None:
    audio_path = tmp_path / "audio.webm"
    audio_path.write_bytes(b"audio")

    fake_client = _FakeClient([RuntimeError("primary unavailable"), "No - Confidence: 0%"])
    monkeypatch.setattr("deepfake_grid_analyzer.gemini_client.genai.Client", lambda api_key: fake_client)

    result = analyze_audio_with_gemini(
        audio_path,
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
