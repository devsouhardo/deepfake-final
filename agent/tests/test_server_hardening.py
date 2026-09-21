from __future__ import annotations

import http.client
import json
import socket
import threading
import time
from io import BytesIO

from PIL import Image

from deepfake_grid_analyzer.analyzer import BatchAnalyzer
from deepfake_grid_analyzer.config import Settings
from deepfake_grid_analyzer.server import DeepfakeAgentHTTPServer


def _frame_png(color: str = "white") -> bytes:
    buffer = BytesIO()
    Image.new("RGB", (32, 32), color=color).save(buffer, format="PNG")
    return buffer.getvalue()


class _FakeResponse:
    def __init__(self, text: str) -> None:
        self.text = text


class _FakeModels:
    def generate_content(self, **kwargs):
        return _FakeResponse("No - Confidence: 12%\nFrames: none")


class _FakeClient:
    def __init__(self) -> None:
        self.models = _FakeModels()


def _start_server(settings: Settings) -> tuple[DeepfakeAgentHTTPServer, threading.Thread]:
    server = DeepfakeAgentHTTPServer(("127.0.0.1", 0), BatchAnalyzer(settings=settings))
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, thread


def _stop_server(server: DeepfakeAgentHTTPServer, thread: threading.Thread) -> None:
    server.shutdown()
    server.server_close()
    thread.join(timeout=5)


def test_oversized_content_length_rejected_with_413_before_body_read(monkeypatch) -> None:
    monkeypatch.setattr("deepfake_grid_analyzer.analyzer.create_gemini_client", lambda settings: _FakeClient())

    settings = Settings(
        gemini_api_key="test-key",
        gemini_model="gemini-3.1-flash-lite-preview",
        request_timeout_seconds=90,
        max_request_bytes=1024,
    )
    server, thread = _start_server(settings)

    try:
        host, port = server.server_address
        sock = socket.create_connection((host, port), timeout=5)
        try:
            # Claim a body far larger than the cap, but never actually send it.
            # If the server read before checking the cap, this would hang until
            # the socket timeout instead of responding immediately.
            request = (
                "POST /v1/analyze/batch/s3 HTTP/1.1\r\n"
                "Host: test\r\n"
                "Content-Type: application/json\r\n"
                f"Content-Length: {10 * 1024 * 1024}\r\n"
                "\r\n"
            ).encode("ascii")
            start = time.monotonic()
            sock.sendall(request)

            sock.settimeout(5)
            response_bytes = b""
            while True:
                chunk = sock.recv(4096)
                if not chunk:
                    break
                response_bytes += chunk
            elapsed = time.monotonic() - start
        finally:
            sock.close()

        assert b"413" in response_bytes
        assert b"payload_too_large" in response_bytes
        # Should respond promptly, not after buffering/waiting on the body.
        assert elapsed < 3
    finally:
        _stop_server(server, thread)


def test_stalled_client_is_disconnected_within_configured_timeout(monkeypatch) -> None:
    monkeypatch.setattr("deepfake_grid_analyzer.analyzer.create_gemini_client", lambda settings: _FakeClient())

    settings = Settings(
        gemini_api_key="test-key",
        gemini_model="gemini-3.1-flash-lite-preview",
        request_timeout_seconds=90,
        request_socket_timeout_seconds=0.5,
    )
    server, thread = _start_server(settings)

    try:
        host, port = server.server_address
        sock = socket.create_connection((host, port), timeout=5)
        try:
            # Send headers announcing a body, then stall forever.
            request = (
                "POST /v1/analyze/batch/s3 HTTP/1.1\r\n"
                "Host: test\r\n"
                "Content-Type: application/json\r\n"
                "Content-Length: 1000\r\n"
                "\r\n"
            ).encode("ascii")
            start = time.monotonic()
            sock.sendall(request)

            # The server should close the connection (EOF) within roughly the
            # configured socket timeout rather than hanging indefinitely.
            sock.settimeout(5)
            data = sock.recv(4096)
            elapsed = time.monotonic() - start
        finally:
            sock.close()

        assert data == b""
        assert elapsed < 3
    finally:
        _stop_server(server, thread)


def test_ninth_queued_request_still_gets_a_response_after_pool_frees_up(monkeypatch) -> None:
    monkeypatch.setattr("deepfake_grid_analyzer.analyzer.create_gemini_client", lambda settings: _FakeClient())

    settings = Settings(
        gemini_api_key="test-key",
        gemini_model="gemini-3.1-flash-lite-preview",
        request_timeout_seconds=90,
        request_socket_timeout_seconds=0.5,
        max_concurrent_requests=2,
    )
    server, thread = _start_server(settings)

    try:
        host, port = server.server_address

        stalled_sockets = []
        for _ in range(settings.max_concurrent_requests):
            sock = socket.create_connection((host, port), timeout=5)
            request = (
                "POST /v1/analyze/batch/s3 HTTP/1.1\r\n"
                "Host: test\r\n"
                "Content-Type: application/json\r\n"
                "Content-Length: 1000\r\n"
                "\r\n"
            ).encode("ascii")
            sock.sendall(request)
            stalled_sockets.append(sock)

        try:
            # All worker threads are now pinned on stalled connections. A fresh
            # request must still complete once those connections time out,
            # rather than queuing forever.
            connection = http.client.HTTPConnection(host, port, timeout=10)
            connection.request(
                "GET",
                "/health",
                headers={"Accept": "application/json"},
            )
            response = connection.getresponse()
            body = json.loads(response.read().decode("utf-8"))

            assert response.status == 200
            assert body["status"] == "ok"
        finally:
            for sock in stalled_sockets:
                sock.close()
    finally:
        _stop_server(server, thread)


def test_health_returns_200_while_requests_are_in_flight(monkeypatch) -> None:
    def _slow_generate_content(**kwargs):
        time.sleep(1.0)
        return _FakeResponse("No - Confidence: 12%\nFrames: none")

    fake_client = _FakeClient()
    fake_client.models.generate_content = _slow_generate_content
    monkeypatch.setattr("deepfake_grid_analyzer.analyzer.create_gemini_client", lambda settings: fake_client)

    monkeypatch.setattr(
        "deepfake_grid_analyzer.gcs_io.download_object_bytes",
        lambda key, settings: _frame_png(),  # noqa: ARG005
    )

    settings = Settings(
        gemini_api_key="test-key",
        gemini_model="gemini-3.1-flash-lite-preview",
        request_timeout_seconds=90,
        max_concurrent_requests=4,
        gcs_bucket="test-bucket",
    )
    server, thread = _start_server(settings)

    try:
        host, port = server.server_address

        payload = {
            "request_id": "req_inflight",
            "uid": "uid_inflight",
            "video_total_seconds": 30,
            "batch_index": 1,
            "batch_start_frame": 1,
            "batch_end_frame": 1,
            "is_final_batch": True,
            "frame_count": 1,
            "frames": [
                {
                    "frame_number": 1,
                    "timestamp_ms": 0,
                    "content_type": "image/png",
                    "object_key": "users/u1/videos/v1/scans/s1/frames/000001.png",
                }
            ],
        }

        def _send_slow_request() -> None:
            connection = http.client.HTTPConnection(host, port, timeout=10)
            connection.request(
                "POST",
                "/v1/analyze/batch/s3",
                body=json.dumps(payload),
                headers={"Content-Type": "application/json"},
            )
            connection.getresponse().read()
            connection.close()

        slow_thread = threading.Thread(target=_send_slow_request)
        slow_thread.start()
        try:
            time.sleep(0.2)  # let the slow request occupy a worker thread
            connection = http.client.HTTPConnection(host, port, timeout=5)
            connection.request("GET", "/health")
            response = connection.getresponse()
            body = json.loads(response.read().decode("utf-8"))
            connection.close()

            assert response.status == 200
            assert body["status"] == "ok"
        finally:
            slow_thread.join(timeout=10)
    finally:
        _stop_server(server, thread)
