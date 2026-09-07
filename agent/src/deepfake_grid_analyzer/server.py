from __future__ import annotations

import json
import logging
import time
from concurrent.futures import ThreadPoolExecutor
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import ClassVar

from .analyzer import AudioAnalyzer, BatchAnalyzer
from .contracts import (
    ValidationError,
    parse_audio_request,
    parse_batch_request,
    parse_multipart_audio_request,
    parse_multipart_batch_request,
)
from .gemini_client import GeminiCallTracker, RequestDeadlineExceededError
from .s3_batch import parse_s3_batch_request

logger = logging.getLogger(__name__)

_READ_CHUNK_SIZE = 64 * 1024


class DeepfakeAgentHTTPServer(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(
        self,
        server_address: tuple[str, int],
        analyzer: BatchAnalyzer,
        audio_analyzer: AudioAnalyzer | None = None,
    ) -> None:
        self.analyzer = analyzer
        self.settings = analyzer.settings
        self.audio_analyzer = audio_analyzer or AudioAnalyzer()
        self._thread_pool = ThreadPoolExecutor(
            max_workers=self.settings.max_concurrent_requests,
            thread_name_prefix="agent-worker",
        )
        super().__init__(server_address, DeepfakeAgentRequestHandler)

    def process_request(self, request, client_address) -> None:
        self._thread_pool.submit(self.process_request_thread, request, client_address)

    def server_close(self) -> None:
        super().server_close()
        self._thread_pool.shutdown(wait=False)


class DeepfakeAgentRequestHandler(BaseHTTPRequestHandler):
    server: DeepfakeAgentHTTPServer
    protocol_version: ClassVar[str] = "HTTP/1.1"
    timeout: ClassVar[float] = 30.0

    def setup(self) -> None:
        # Applied to the underlying socket by StreamRequestHandler.setup(), so
        # rfile/wfile reads and writes below all inherit this deadline.
        self.timeout = self.server.settings.request_socket_timeout_seconds
        super().setup()

    def do_GET(self) -> None:
        self._request_start = time.monotonic()
        if self.path == "/health":
            self._send_json(HTTPStatus.OK, {"status": "ok"})
            return
        self._send_json(HTTPStatus.NOT_FOUND, {"status": "error", "error_code": "not_found"})

    def do_POST(self) -> None:
        self._request_start = time.monotonic()
        if self.path not in {"/v1/analyze/batch", "/v1/analyze/batch/s3", "/v1/analyze/audio"}:
            self._send_json(HTTPStatus.NOT_FOUND, {"status": "error", "error_code": "not_found"})
            return

        content_length_header = self.headers.get("Content-Length")
        if content_length_header is None:
            self._send_json(HTTPStatus.LENGTH_REQUIRED, {"status": "error", "error_code": "missing_content_length"})
            return

        try:
            content_length = int(content_length_header)
        except ValueError:
            self._send_json(HTTPStatus.BAD_REQUEST, {"status": "error", "error_code": "invalid_content_length"})
            return

        if content_length < 0:
            self._send_json(HTTPStatus.BAD_REQUEST, {"status": "error", "error_code": "invalid_content_length"})
            return

        max_request_bytes = self.server.settings.max_request_bytes
        if content_length > max_request_bytes:
            # Reject before touching rfile: nothing is read into memory, and the
            # connection is dropped since the unread body would otherwise corrupt
            # framing for the next keep-alive request on this socket.
            self.close_connection = True
            self._send_json(
                HTTPStatus.REQUEST_ENTITY_TOO_LARGE,
                {
                    "status": "error",
                    "error_code": "payload_too_large",
                    "message": f"Content-Length {content_length} exceeds limit of {max_request_bytes} bytes",
                },
            )
            return

        try:
            raw_body = self._read_body(content_length)
        except OSError:
            # Stalled or dropped connection mid-body; the socket timeout set in
            # setup() already bounds how long this can take. Nothing to send to
            # a peer that isn't reading, so just drop the connection.
            self.close_connection = True
            return

        # Tracks real Gemini API calls made while servicing this request (including
        # any made before a downstream failure) so the caller's daily quota counter
        # can reconcile against actual usage instead of assuming one call per
        # request (#51). Created outside the try block so its count survives an
        # exception raised out of analyze().
        # Monotonic per-request deadline (#82): the whole retry/fallback/repair graph
        # below refuses to start a new Gemini attempt once this passes, so a slow or
        # stuck request can't keep burning calls after the backend has already given up
        # and redelivered the job. Computed inside BatchAnalyzer.analyze /
        # AudioAnalyzer.analyze from settings.request_deadline_seconds (see there for
        # the arithmetic) rather than passed in here, since the fixed test double in
        # test_server_audio.py overrides analyze() without a deadline parameter.
        call_tracker = GeminiCallTracker()
        try:
            if self.path == "/v1/analyze/batch":
                content_type = self.headers.get("Content-Type", "")
                if content_type.lower().startswith("multipart/form-data"):
                    request = parse_multipart_batch_request(raw_body, content_type)
                else:
                    payload = json.loads(raw_body.decode("utf-8"))
                    request = parse_batch_request(payload)
                response = self.server.analyzer.analyze(request, call_tracker=call_tracker)
                response_payload = response.to_dict()
            elif self.path == "/v1/analyze/batch/s3":
                payload = json.loads(raw_body.decode("utf-8"))
                request = parse_s3_batch_request(payload, self.server.settings)
                response = self.server.analyzer.analyze(request, call_tracker=call_tracker)
                response_payload = response.to_dict()
            else:
                content_type = self.headers.get("Content-Type", "")
                if content_type.lower().startswith("multipart/form-data"):
                    request = parse_multipart_audio_request(raw_body, content_type)
                else:
                    payload = json.loads(raw_body.decode("utf-8"))
                    request = parse_audio_request(payload)
                response = self.server.audio_analyzer.analyze(request, call_tracker=call_tracker)
                response_payload = response.to_dict()
        except json.JSONDecodeError:
            self._send_json(HTTPStatus.BAD_REQUEST, {"status": "error", "error_code": "invalid_json"})
            return
        except ValidationError as exc:
            self._send_json(
                HTTPStatus.UNPROCESSABLE_ENTITY,
                {"status": "error", "error_code": "invalid_request", "message": str(exc)},
            )
            return
        except RequestDeadlineExceededError as exc:
            # Logged at warning level (in addition to the access-log marker set below)
            # so a future measurement run can grep how often the deadline trips.
            logger.warning(
                "request deadline exceeded for %s after %d real Gemini call(s): %s",
                self.path,
                call_tracker.count,
                exc,
            )
            self._deadline_exceeded = True
            self._send_json(
                HTTPStatus.GATEWAY_TIMEOUT,
                {
                    "status": "error",
                    "error_code": "deadline_exceeded",
                    "message": str(exc),
                    "gemini_call_count": call_tracker.count,
                },
            )
            return
        except Exception as exc:  # pragma: no cover - defensive catch-all for server errors
            self._send_json(
                HTTPStatus.INTERNAL_SERVER_ERROR,
                {
                    "status": "error",
                    "error_code": "internal_error",
                    "message": str(exc),
                    "gemini_call_count": call_tracker.count,
                },
            )
            return

        response_payload["gemini_call_count"] = call_tracker.count
        self._send_json(HTTPStatus.OK, response_payload)

    def _read_body(self, content_length: int) -> bytes:
        remaining = content_length
        chunks: list[bytes] = []
        while remaining > 0:
            chunk = self.rfile.read(min(_READ_CHUNK_SIZE, remaining))
            if not chunk:
                raise ConnectionError("Connection closed before the full request body was received")
            chunks.append(chunk)
            remaining -= len(chunk)
        return b"".join(chunks)

    def log_message(self, format: str, *args) -> None:
        logger.info("%s - %s", self.address_string(), format % args)

    def log_request(self, code: int | str = "-", size: int | str = "-") -> None:
        start = getattr(self, "_request_start", None)
        duration_ms = (time.monotonic() - start) * 1000 if start is not None else -1.0
        # Grep-able marker so a later measurement run can count how often the
        # per-request deadline (#82) actually trips in the access log.
        marker = " deadline_exceeded=1" if getattr(self, "_deadline_exceeded", False) else ""
        self.log_message('"%s" %s %.1fms%s', self.requestline, str(code), duration_ms, marker)

    def _send_json(self, status: HTTPStatus, payload: dict[str, object]) -> None:
        body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        if self.close_connection:
            self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(body)


def run_server(host: str, port: int, *, model_version: str = "gemini-v1") -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(message)s")
    analyzer = BatchAnalyzer(model_version=model_version)
    audio_analyzer = AudioAnalyzer(model_version=model_version)
    with DeepfakeAgentHTTPServer((host, port), analyzer, audio_analyzer) as server:
        host_name, bound_port = server.server_address
        print(f"Deepfake agent listening on http://{host_name}:{bound_port}")
        server.serve_forever()
