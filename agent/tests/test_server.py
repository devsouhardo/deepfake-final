from __future__ import annotations

import base64
import http.client
import json
import threading
from io import BytesIO

from PIL import Image

from deepfake_grid_analyzer.analyzer import BatchAnalyzer
from deepfake_grid_analyzer.config import Settings
from deepfake_grid_analyzer.server import DeepfakeAgentHTTPServer


def _encode_image(color: str) -> str:
    buffer = BytesIO()
    Image.new("RGB", (32, 32), color=color).save(buffer, format="PNG")
    return base64.b64encode(buffer.getvalue()).decode("ascii")


def _payload() -> dict[str, object]:
    return {
        "request_id": "req_test_003",
        "uid": "uid_789",
        "video_total_seconds": 30,
        "batch_index": 1,
        "batch_start_frame": 1,
        "batch_end_frame": 2,
        "is_final_batch": True,
        "frame_count": 2,
        "frames": [
            {
                "frame_number": 1,
                "timestamp_ms": 0,
                "content_type": "image/png",
                "image_base64": _encode_image("white"),
            },
            {
                "frame_number": 2,
                "timestamp_ms": 1000,
                "content_type": "image/png",
                "image_base64": _encode_image("white"),
            },
        ],
    }


def _multipart_body(parts: list[tuple[str, bytes, str | None, str | None]]) -> tuple[bytes, str]:
    boundary = "----deepfake-agent-test-boundary"
    chunks: list[bytes] = []
    for name, payload, content_type, filename in parts:
        chunks.append(f"--{boundary}\r\n".encode("ascii"))
        disposition = f'Content-Disposition: form-data; name="{name}"'
        if filename is not None:
            disposition += f'; filename="{filename}"'
        chunks.append(f"{disposition}\r\n".encode("ascii"))
        if content_type is not None:
            chunks.append(f"Content-Type: {content_type}\r\n".encode("ascii"))
        chunks.append(b"\r\n")
        chunks.append(payload)
        chunks.append(b"\r\n")
    chunks.append(f"--{boundary}--\r\n".encode("ascii"))
    return b"".join(chunks), f"multipart/form-data; boundary={boundary}"


def _multipart_batch_payload(*, include_second_frame: bool = True) -> tuple[bytes, str]:
    metadata = {
        "request_id": "req_test_multipart",
        "uid": "uid_multipart",
        "video_total_seconds": 30,
        "batch_index": 1,
        "batch_start_frame": 61,
        "batch_end_frame": 62,
        "is_final_batch": True,
        "frame_count": 2,
        "frames": [
            {"frame_number": 61, "timestamp_ms": 60000, "field_name": "frame_0"},
            {"frame_number": 62, "timestamp_ms": 61000, "field_name": "frame_1"},
        ],
    }
    parts = [
        ("metadata", json.dumps(metadata).encode("utf-8"), "application/json", None),
        ("frame_0", base64.b64decode(_encode_image("white")), "image/png", "frame_0.png"),
    ]
    if include_second_frame:
        parts.append(("frame_1", base64.b64decode(_encode_image("black")), "image/png", "frame_1.png"))
    return _multipart_body(parts)


class _FakeResponse:
    def __init__(self, text: str) -> None:
        self.text = text


class _FakeModels:
    def generate_content(self, **kwargs):
        return _FakeResponse("No - Confidence: 12%\nFrames: none")


class _FakeClient:
    def __init__(self) -> None:
        self.models = _FakeModels()


def test_http_server_returns_json_response(monkeypatch) -> None:
    monkeypatch.setattr("deepfake_grid_analyzer.analyzer.create_gemini_client", lambda settings: _FakeClient())

    server = DeepfakeAgentHTTPServer(
        ("127.0.0.1", 0),
        BatchAnalyzer(settings=Settings(gemini_api_key="test-key", gemini_model="gemini-3.1-flash-lite-preview", request_timeout_seconds=90)),
    )
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()

    try:
        host, port = server.server_address
        connection = http.client.HTTPConnection(host, port, timeout=5)
        connection.request(
            "POST",
            "/v1/analyze/batch",
            body=json.dumps(_payload()),
            headers={"Content-Type": "application/json", "Accept": "application/json"},
        )
        response = connection.getresponse()
        body = json.loads(response.read().decode("utf-8"))

        assert response.status == 200
        assert body["status"] == "ok"
        assert body["request_id"] == "req_test_003"
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)


def test_http_server_accepts_multipart_binary_frames(monkeypatch) -> None:
    monkeypatch.setattr("deepfake_grid_analyzer.analyzer.create_gemini_client", lambda settings: _FakeClient())

    server = DeepfakeAgentHTTPServer(
        ("127.0.0.1", 0),
        BatchAnalyzer(settings=Settings(gemini_api_key="test-key", gemini_model="gemini-3.1-flash-lite-preview", request_timeout_seconds=90)),
    )
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()

    try:
        body, content_type = _multipart_batch_payload()
        host, port = server.server_address
        connection = http.client.HTTPConnection(host, port, timeout=5)
        connection.request(
            "POST",
            "/v1/analyze/batch",
            body=body,
            headers={"Content-Type": content_type, "Accept": "application/json"},
        )
        response = connection.getresponse()
        parsed = json.loads(response.read().decode("utf-8"))

        assert response.status == 200
        assert parsed["status"] == "ok"
        assert parsed["request_id"] == "req_test_multipart"
        assert parsed["uid"] == "uid_multipart"
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)


def test_http_server_rejects_missing_multipart_frame(monkeypatch) -> None:
    monkeypatch.setattr("deepfake_grid_analyzer.analyzer.create_gemini_client", lambda settings: _FakeClient())

    server = DeepfakeAgentHTTPServer(
        ("127.0.0.1", 0),
        BatchAnalyzer(settings=Settings(gemini_api_key="test-key", gemini_model="gemini-3.1-flash-lite-preview", request_timeout_seconds=90)),
    )
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()

    try:
        body, content_type = _multipart_batch_payload(include_second_frame=False)
        host, port = server.server_address
        connection = http.client.HTTPConnection(host, port, timeout=5)
        connection.request(
            "POST",
            "/v1/analyze/batch",
            body=body,
            headers={"Content-Type": content_type, "Accept": "application/json"},
        )
        response = connection.getresponse()
        parsed = json.loads(response.read().decode("utf-8"))

        assert response.status == 422
        assert parsed["error_code"] == "invalid_request"
        assert "missing multipart frame part" in parsed["message"]
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)


def test_http_server_rejects_duplicate_multipart_field(monkeypatch) -> None:
    monkeypatch.setattr("deepfake_grid_analyzer.analyzer.create_gemini_client", lambda settings: _FakeClient())

    server = DeepfakeAgentHTTPServer(
        ("127.0.0.1", 0),
        BatchAnalyzer(settings=Settings(gemini_api_key="test-key", gemini_model="gemini-3.1-flash-lite-preview", request_timeout_seconds=90)),
    )
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()

    try:
        metadata = {
            "request_id": "req_test_duplicate",
            "uid": "uid_multipart",
            "video_total_seconds": 30,
            "batch_index": 1,
            "batch_start_frame": 1,
            "batch_end_frame": 1,
            "is_final_batch": True,
            "frame_count": 1,
            "frames": [{"frame_number": 1, "timestamp_ms": 0, "field_name": "frame_0"}],
        }
        frame_bytes = base64.b64decode(_encode_image("white"))
        body, content_type = _multipart_body(
            [
                ("metadata", json.dumps(metadata).encode("utf-8"), "application/json", None),
                ("frame_0", frame_bytes, "image/png", "frame_0.png"),
                ("frame_0", frame_bytes, "image/png", "frame_0_copy.png"),
            ]
        )
        host, port = server.server_address
        connection = http.client.HTTPConnection(host, port, timeout=5)
        connection.request(
            "POST",
            "/v1/analyze/batch",
            body=body,
            headers={"Content-Type": content_type, "Accept": "application/json"},
        )
        response = connection.getresponse()
        parsed = json.loads(response.read().decode("utf-8"))

        assert response.status == 422
        assert parsed["error_code"] == "invalid_request"
        assert "duplicate multipart field" in parsed["message"]
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)
