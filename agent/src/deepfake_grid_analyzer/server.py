from __future__ import annotations

import json
from concurrent.futures import ThreadPoolExecutor
from email import policy
from email.parser import BytesParser
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import ClassVar

from .analyzer import AudioAnalyzer, BatchAnalyzer
from .contracts import ValidationError, parse_audio_request, parse_batch_request, parse_multipart_audio_request
from .s3_batch import parse_s3_batch_request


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

    def do_GET(self) -> None:
        if self.path == "/healthz":
            self._send_json(HTTPStatus.OK, {"status": "ok"})
            return
        self._send_json(HTTPStatus.NOT_FOUND, {"status": "error", "error_code": "not_found"})

    def do_POST(self) -> None:
        if self.path not in {"/v1/analyze/batch", "/v1/analyze/batch/s3", "/v1/analyze/audio"}:
            self._send_json(HTTPStatus.NOT_FOUND, {"status": "error", "error_code": "not_found"})
            return

        content_length = self.headers.get("Content-Length")
        if content_length is None:
            self._send_json(HTTPStatus.LENGTH_REQUIRED, {"status": "error", "error_code": "missing_content_length"})
            return

        try:
            raw_body = self.rfile.read(int(content_length))
        except ValueError:
            self._send_json(HTTPStatus.BAD_REQUEST, {"status": "error", "error_code": "invalid_content_length"})
            return

        try:
            if self.path == "/v1/analyze/batch":
                content_type = self.headers.get("Content-Type", "")
                if content_type.lower().startswith("multipart/form-data"):
                    request = parse_multipart_batch_request(raw_body, content_type)
                else:
                    payload = json.loads(raw_body.decode("utf-8"))
                    request = parse_batch_request(payload)
                response = self.server.analyzer.analyze(request)
                response_payload = response.to_dict()
            elif self.path == "/v1/analyze/batch/s3":
                payload = json.loads(raw_body.decode("utf-8"))
                request = parse_s3_batch_request(payload, self.server.settings)
                response = self.server.analyzer.analyze(request)
                response_payload = response.to_dict()
            else:
                content_type = self.headers.get("Content-Type", "")
                if content_type.lower().startswith("multipart/form-data"):
                    request = parse_multipart_audio_request(raw_body, content_type)
                else:
                    payload = json.loads(raw_body.decode("utf-8"))
                    request = parse_audio_request(payload)
                response = self.server.audio_analyzer.analyze(request)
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
        except Exception as exc:  # pragma: no cover - defensive catch-all for server errors
            self._send_json(
                HTTPStatus.INTERNAL_SERVER_ERROR,
                {"status": "error", "error_code": "internal_error", "message": str(exc)},
            )
            return

        self._send_json(HTTPStatus.OK, response_payload)

    def log_message(self, format: str, *args) -> None:
        return

    def _send_json(self, status: HTTPStatus, payload: dict[str, object]) -> None:
        body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def run_server(host: str, port: int, *, model_version: str = "gemini-v1") -> None:
    analyzer = BatchAnalyzer(model_version=model_version)
    audio_analyzer = AudioAnalyzer(model_version=model_version)
    with DeepfakeAgentHTTPServer((host, port), analyzer, audio_analyzer) as server:
        host_name, bound_port = server.server_address
        print(f"Deepfake agent listening on http://{host_name}:{bound_port}")
        server.serve_forever()


def parse_multipart_batch_request(raw_body: bytes, content_type: str) -> BatchAnalysisRequest:
    message_bytes = (
        f"Content-Type: {content_type}\r\n"
        "MIME-Version: 1.0\r\n"
        "\r\n"
    ).encode("utf-8") + raw_body
    message = BytesParser(policy=policy.default).parsebytes(message_bytes)
    if not message.is_multipart():
        raise ValidationError("multipart request must contain form-data parts")

    metadata_payload: bytes | None = None
    frame_bytes_by_field: dict[str, bytes] = {}
    frame_content_types_by_field: dict[str, str] = {}
    seen_fields: set[str] = set()

    for part in message.iter_parts():
        name = part.get_param("name", header="content-disposition")
        if not name:
            raise ValidationError("multipart part is missing a form-data name")
        if name in seen_fields:
            raise ValidationError(f"duplicate multipart field: {name}")
        seen_fields.add(name)

        payload = part.get_payload(decode=True) or b""
        if name == "metadata":
            metadata_payload = payload
            continue

        frame_bytes_by_field[name] = payload
        frame_content_types_by_field[name] = part.get_content_type() or "application/octet-stream"

    if metadata_payload is None:
        raise ValidationError("multipart request must include metadata part")

    try:
        metadata = json.loads(metadata_payload.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ValidationError("metadata part must be valid UTF-8 JSON") from exc

    return parse_batch_request(
        metadata,
        frame_bytes_by_field=frame_bytes_by_field,
        frame_content_types_by_field=frame_content_types_by_field,
    )
