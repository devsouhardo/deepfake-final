from __future__ import annotations

import base64
import http.client
import json
import threading

from deepfake_grid_analyzer.analyzer import AudioAnalyzer, BatchAnalyzer
from deepfake_grid_analyzer.config import Settings
from deepfake_grid_analyzer.server import DeepfakeAgentHTTPServer


def _payload() -> dict[str, object]:
    return {
        "request_id": "req_audio_003",
        "video_uuid": "vid_audio_789",
        "audio_base64": base64.b64encode(b"audio-bytes").decode("ascii"),
        "mime_type": "audio/webm",
    }


class _FakeAudioAnalyzer(AudioAnalyzer):
    def analyze(self, request, *, call_tracker=None):  # type: ignore[override]
        return type(
            "Response",
            (),
            {
                "to_dict": lambda self: {
                    "request_id": request.request_id,
                    "video_uuid": request.video_uuid,
                    "verdict": "authentic",
                    "status": "ok",
                }
            },
        )()


def test_http_server_returns_audio_json_response() -> None:
    server = DeepfakeAgentHTTPServer(
        ("127.0.0.1", 0),
        BatchAnalyzer(settings=Settings(gemini_api_key="test-key", gemini_model="gemini-3.1-flash-lite-preview", request_timeout_seconds=90)),
        _FakeAudioAnalyzer(settings=Settings(gemini_api_key="test-key", gemini_model="gemini-3.1-flash-lite-preview", request_timeout_seconds=90)),
    )
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()

    try:
        host, port = server.server_address
        connection = http.client.HTTPConnection(host, port, timeout=5)
        connection.request(
            "POST",
            "/v1/analyze/audio",
            body=json.dumps(_payload()),
            headers={"Content-Type": "application/json", "Accept": "application/json"},
        )
        response = connection.getresponse()
        body = json.loads(response.read().decode("utf-8"))

        assert response.status == 200
        assert body["status"] == "ok"
        assert body["verdict"] == "authentic"
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)
