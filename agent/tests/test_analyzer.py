from __future__ import annotations

import base64
from io import BytesIO
from pathlib import Path

from PIL import Image

from deepfake_grid_analyzer.analyzer import AudioAnalyzer, BatchAnalyzer
from deepfake_grid_analyzer.config import Settings
from deepfake_grid_analyzer.contracts import AudioAnalysisRequest, parse_batch_request
from deepfake_grid_analyzer.gemini_client import GeminiCallTracker


def _encode_image(color: str) -> str:
    buffer = BytesIO()
    Image.new("RGB", (32, 32), color=color).save(buffer, format="PNG")
    return base64.b64encode(buffer.getvalue()).decode("ascii")


def _make_payload(colors: list[str]) -> dict[str, object]:
    return {
        "request_id": "req_test_002",
        "uid": "uid_456",
        "video_total_seconds": 60,
        "batch_index": 2,
        "batch_start_frame": 1,
        "batch_end_frame": len(colors),
        "is_final_batch": True,
        "frame_count": len(colors),
        "frames": [
            {
                "frame_number": index + 1,
                "timestamp_ms": index * 1000,
                "content_type": "image/png",
                "image_base64": _encode_image(color),
            }
            for index, color in enumerate(colors)
        ],
    }


class _FakeResponse:
    def __init__(self, text: str) -> None:
        self.text = text


class _FakeModels:
    def __init__(self) -> None:
        self.calls_payloads = []

    def generate_content(self, **kwargs):
        self.calls_payloads.append(kwargs)
        return _FakeResponse("No - Confidence: 12%\nFrames: none")


class _FakeClient:
    def __init__(self) -> None:
        self.models = _FakeModels()


def test_analyzer_returns_authentic(tmp_path: Path, monkeypatch) -> None:
    fake_client = _FakeClient()
    monkeypatch.setattr("deepfake_grid_analyzer.analyzer.create_gemini_client", lambda settings: fake_client)

    analyzer = BatchAnalyzer(
        settings=Settings(gemini_api_key="test-key", gemini_model="gemini-3.1-flash-lite-preview", request_timeout_seconds=90),
    )
    request = parse_batch_request(_make_payload(["white", "white", "white"]))

    response = analyzer.analyze(request)

    assert response.batch_verdict == "authentic"
    assert response.suspicious_frame_numbers == tuple()
    image_part = fake_client.models.calls_payloads[0]["contents"][1]
    assert image_part.inline_data.mime_type == "image/png"


def test_analyzer_optionally_saves_grids(tmp_path: Path, monkeypatch) -> None:
    save_grid_dir = tmp_path / "saved_grids"

    monkeypatch.setattr("deepfake_grid_analyzer.analyzer.create_gemini_client", lambda settings: _FakeClient())

    analyzer = BatchAnalyzer(
        settings=Settings(gemini_api_key="test-key", gemini_model="gemini-3.1-flash-lite-preview", request_timeout_seconds=90),
        save_grid_dir=save_grid_dir,
    )
    request = parse_batch_request(_make_payload(["white", "white", "white"]))

    response = analyzer.analyze(request)

    assert response.batch_verdict == "authentic"
    assert (save_grid_dir / "grid_001.png").exists()
    assert (save_grid_dir / "grid_manifest.json").exists()


def _vertex_settings() -> Settings:
    return Settings(
        gemini_api_key="",
        gemini_model="gemini-3.1-flash-lite-preview",
        request_timeout_seconds=90,
        gemini_use_vertex=True,
        gcp_project="odin-deepfake",
        gcp_location="global",
    )


class _FakeAudioModels:
    def __init__(self) -> None:
        self.calls_payloads = []

    def generate_content(self, **kwargs):
        self.calls_payloads.append(kwargs)
        return _FakeResponse("No - Confidence: 12%")


class _FakeAudioClient:
    def __init__(self) -> None:
        self.models = _FakeAudioModels()


def test_batch_analyzer_builds_client_eagerly_in_vertex_mode(monkeypatch) -> None:
    """GEMINI_USE_VERTEX=true with no GEMINI_API_KEY (production's Vertex/ADC mode)
    must still get an eagerly-cached client, not fall through to per-request creation."""
    create_calls: list[Settings] = []

    def fake_create(settings: Settings):
        create_calls.append(settings)
        return _FakeClient()

    monkeypatch.setattr("deepfake_grid_analyzer.analyzer.create_gemini_client", fake_create)

    analyzer = BatchAnalyzer(settings=_vertex_settings())

    assert analyzer._gemini_client is not None
    assert len(create_calls) == 1


def test_batch_analyzer_reuses_client_across_analyze_calls(monkeypatch) -> None:
    create_calls: list[Settings] = []

    def fake_create(settings: Settings):
        create_calls.append(settings)
        return _FakeClient()

    monkeypatch.setattr("deepfake_grid_analyzer.analyzer.create_gemini_client", fake_create)

    analyzer = BatchAnalyzer(settings=_vertex_settings())
    request = parse_batch_request(_make_payload(["white", "white", "white"]))

    analyzer.analyze(request)
    analyzer.analyze(request)

    assert len(create_calls) == 1, "create_gemini_client must be called once, not once per analyze()"


def test_audio_analyzer_builds_client_eagerly_in_vertex_mode(monkeypatch) -> None:
    create_calls: list[Settings] = []

    def fake_create(settings: Settings):
        create_calls.append(settings)
        return _FakeAudioClient()

    monkeypatch.setattr("deepfake_grid_analyzer.analyzer.create_gemini_client", fake_create)

    analyzer = AudioAnalyzer(settings=_vertex_settings())

    assert analyzer._gemini_client is not None
    assert len(create_calls) == 1


class _SequencedModels:
    """Like _FakeModels, but replays a fixed sequence of responses/exceptions
    so a primary-model failure followed by a fallback success can be simulated."""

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
        return _FakeResponse(response_text)


class _SequencedClient:
    def __init__(self, responses: list[str | Exception]) -> None:
        self.models = _SequencedModels(responses)


def test_batch_analyzer_reports_one_real_gemini_call_for_a_clean_response(monkeypatch) -> None:
    """The common case (no fallback, no repair) is exactly one real Gemini call."""
    fake_client = _FakeClient()
    monkeypatch.setattr("deepfake_grid_analyzer.analyzer.create_gemini_client", lambda settings: fake_client)

    analyzer = BatchAnalyzer(
        settings=Settings(gemini_api_key="test-key", gemini_model="gemini-3.1-flash-lite-preview", request_timeout_seconds=90),
    )
    request = parse_batch_request(_make_payload(["white", "white", "white"]))
    tracker = GeminiCallTracker()

    analyzer.analyze(request, call_tracker=tracker)

    assert tracker.count == 1


def test_batch_analyzer_reports_multiple_real_gemini_calls_on_fallback(monkeypatch) -> None:
    """A batch that needs the fallback model is two real Gemini calls -- the
    reported count must reflect that, not a flat one-call-per-request guess (#51)."""
    fake_client = _SequencedClient([RuntimeError("primary down"), "No - Confidence: 12%\nFrames: none"])
    monkeypatch.setattr("deepfake_grid_analyzer.analyzer.create_gemini_client", lambda settings: fake_client)

    analyzer = BatchAnalyzer(
        settings=Settings(
            gemini_api_key="test-key",
            gemini_model="gemini-3.1-flash-lite-preview",
            gemini_fallback_model="gemini-3-flash-preview",
            request_timeout_seconds=90,
        ),
    )
    request = parse_batch_request(_make_payload(["white", "white", "white"]))
    tracker = GeminiCallTracker()

    response = analyzer.analyze(request, call_tracker=tracker)

    assert response.batch_verdict == "authentic"
    assert tracker.count == 2


def test_audio_analyzer_reuses_client_across_analyze_calls(monkeypatch) -> None:
    create_calls: list[Settings] = []

    def fake_create(settings: Settings):
        create_calls.append(settings)
        return _FakeAudioClient()

    monkeypatch.setattr("deepfake_grid_analyzer.analyzer.create_gemini_client", fake_create)

    analyzer = AudioAnalyzer(settings=_vertex_settings())
    request = AudioAnalysisRequest(
        request_id="req_audio_1",
        video_uuid="uid_1",
        audio_bytes=b"audio-bytes",
        mime_type="audio/webm",
    )

    analyzer.analyze(request)
    analyzer.analyze(request)

    assert len(create_calls) == 1, "create_gemini_client must be called once, not once per analyze()"
