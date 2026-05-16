from __future__ import annotations

import http.client
import json
import threading
from io import BytesIO

from PIL import Image

from deepfake_grid_analyzer.analyzer import BatchAnalyzer
from deepfake_grid_analyzer.config import Settings
from deepfake_grid_analyzer.server import DeepfakeAgentHTTPServer


def _encode_image(color: str) -> bytes:
    buffer = BytesIO()
    Image.new("RGB", (32, 32), color=color).save(buffer, format="PNG")
    return buffer.getvalue()


def _s3_payload(*, object_key: str = "users/u1/videos/v1/scans/s1/frames/000001.png") -> dict[str, object]:
    return {
        "request_id": "req_s3_1",
        "uid": "uid_s3",
        "video_total_seconds": 30,
        "batch_index": 0,
        "batch_start_frame": 1,
        "batch_end_frame": 1,
        "is_final_batch": True,
        "frame_count": 1,
        "frames": [
            {
                "frame_number": 1,
                "timestamp_ms": 0,
                "object_key": object_key,
                "content_type": "image/png",
            },
        ],
        "vector_match": None,
    }


class _FakeResponse:
    def __init__(self, text: str) -> None:
        self.text = text


class _FakeModels:
    def generate_content(self, **kwargs):
        return _FakeResponse("No - Confidence: 12%\nFrames: none")


class _FakeClient:
    def __init__(self) -> None:
        self.models = _FakeModels()


def test_http_server_accepts_s3_batch_json(monkeypatch) -> None:
    monkeypatch.setattr("deepfake_grid_analyzer.gemini_client.genai.Client", lambda api_key: _FakeClient())

    def fake_download(key: str, settings) -> bytes:  # noqa: ARG001
        assert "frames" in key
        return _encode_image("white")

    monkeypatch.setattr("deepfake_grid_analyzer.s3_io.download_object_bytes", fake_download)

    s3_settings = Settings(
        gemini_api_key="test-key",
        gemini_model="gemini-3.1-flash-lite-preview",
        request_timeout_seconds=90,
        supabase_s3_endpoint="http://localhost:9000",
        supabase_s3_bucket="test-bucket",
        supabase_s3_access_key_id="x",
        supabase_s3_secret_access_key="y",
    )
    server = DeepfakeAgentHTTPServer(
        ("127.0.0.1", 0),
        BatchAnalyzer(settings=s3_settings, model_version="gemini-v1"),
    )
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()

    try:
        host, port = server.server_address
        connection = http.client.HTTPConnection(host, port, timeout=5)
        connection.request(
            "POST",
            "/v1/analyze/batch/s3",
            body=json.dumps(_s3_payload()),
            headers={"Content-Type": "application/json", "Accept": "application/json"},
        )
        response = connection.getresponse()
        body = json.loads(response.read().decode("utf-8"))

        assert response.status == 200
        assert body["status"] == "ok"
        assert body["batch_verdict"] == "authentic"
        assert body["request_id"] == "req_s3_1"
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)
