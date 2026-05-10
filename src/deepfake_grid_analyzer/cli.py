from __future__ import annotations

import argparse
import http.client
import json
import mimetypes
import os
import re
import shutil
import subprocess
import sys
import tempfile
import uuid
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urlparse

from .analyzer import BatchAnalyzer
from .contracts import BatchAnalysisRequest, FramePayload, ValidationError, parse_batch_request
from .server import run_server


SUPPORTED_IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp", ".bmp"}
DEFAULT_BATCH_SIZE = 20
FIRST_PHASE_SECONDS = 5.0
FIRST_PHASE_FPS = 4.0
SECOND_PHASE_FPS = 1.0
FULL_VIDEO_FPS = 4.0


@dataclass(frozen=True, slots=True)
class ExtractedFrame:
    frame_number: int
    timestamp_ms: int
    path: Path
    content_type: str = "image/jpeg"


@dataclass(frozen=True, slots=True)
class BatchPostResult:
    request_body: bytes
    content_type: str
    response: dict[str, object]


def _read_request_payload(path: Path | None) -> dict[str, object]:
    if path is None:
        raw_text = sys.stdin.read()
    else:
        raw_text = path.read_text(encoding="utf-8")
    return json.loads(raw_text)


def _read_image_as_frame(path: Path, frame_number: int) -> FramePayload:
    image_bytes = path.read_bytes()
    guessed_content_type, _ = mimetypes.guess_type(path.name)
    content_type = guessed_content_type or "image/jpeg"
    return FramePayload(
        frame_number=frame_number,
        timestamp_ms=(frame_number - 1) * 1000,
        content_type=content_type,
        image_bytes=image_bytes,
        field_name=path.name,
    )


def _resolve_input_images(raw_paths: list[Path]) -> list[Path]:
    resolved: list[Path] = []
    seen: set[Path] = set()

    def append_unique(candidate: Path) -> None:
        absolute = candidate.resolve()
        if absolute in seen:
            return
        seen.add(absolute)
        resolved.append(candidate)

    for raw_path in raw_paths:
        path = raw_path.expanduser()
        if not path.exists():
            raise ValidationError(f"Input path does not exist: {path}")

        if path.is_dir():
            for candidate in sorted(path.iterdir()):
                if candidate.is_file() and candidate.suffix.lower() in SUPPORTED_IMAGE_EXTENSIONS:
                    append_unique(candidate)
            continue

        if path.is_file() and path.suffix.lower() in SUPPORTED_IMAGE_EXTENSIONS:
            append_unique(path)
            continue

        raise ValidationError(
            f"Unsupported image input: {path}. Supported extensions: {', '.join(sorted(SUPPORTED_IMAGE_EXTENSIONS))}"
        )

    if not resolved:
        raise ValidationError("No images found in the provided input paths")
    return resolved


def _build_manual_request(raw_paths: list[Path], uid: str, request_id: str | None) -> BatchAnalysisRequest:
    image_paths = _resolve_input_images(raw_paths)
    frames = tuple(_read_image_as_frame(path, index + 1) for index, path in enumerate(image_paths))
    generated_request_id = request_id or f"req_manual_{uuid.uuid4().hex[:12]}"
    frame_count = len(frames)
    return BatchAnalysisRequest(
        request_id=generated_request_id,
        uid=uid,
        video_total_seconds=max(1, frame_count),
        batch_index=1,
        batch_start_frame=1,
        batch_end_frame=frame_count,
        is_final_batch=True,
        frame_count=frame_count,
        frames=frames,
        vector_match=None,
    )


def _natural_key(value: str) -> list[int | str]:
    return [int(part) if part.isdigit() else part.lower() for part in re.split(r"(\d+)", value)]


def _find_channel_video(channel_dir: Path, video_id: str) -> Path:
    channel = channel_dir.expanduser()
    if not channel.is_dir():
        raise ValidationError(f"Channel directory does not exist: {channel}")

    candidates: list[Path] = []
    for folder_name in ("regular", "shorts"):
        videos_dir = channel / "videos" / folder_name
        if not videos_dir.is_dir():
            continue
        candidates.extend(path for path in videos_dir.iterdir() if path.is_file() and path.stem == video_id)

    candidates = sorted(candidates, key=lambda path: (_natural_key(path.parent.name), _natural_key(path.name)))
    if not candidates:
        raise ValidationError(f"Video {video_id} was not found under {channel / 'videos'}")
    if len(candidates) > 1:
        raise ValidationError(f"Video {video_id} matched multiple files: {', '.join(str(path) for path in candidates)}")
    return candidates[0]


def _list_channel_videos(channel_dir: Path) -> list[Path]:
    channel = channel_dir.expanduser()
    if not channel.is_dir():
        raise ValidationError(f"Channel directory does not exist: {channel}")

    videos: list[Path] = []
    for folder_name in ("regular", "shorts"):
        videos_dir = channel / "videos" / folder_name
        if not videos_dir.is_dir():
            continue
        videos.extend(path for path in videos_dir.iterdir() if path.is_file())

    supported = [path for path in videos if path.suffix.lower() in {".mp4", ".mov", ".m4v", ".webm", ".mkv"}]
    if not supported:
        raise ValidationError(f"No supported videos found under {channel / 'videos'}")

    return sorted(supported, key=lambda path: (_natural_key(path.stem), _natural_key(path.parent.name), _natural_key(path.name)))


def _require_command(name: str) -> str:
    resolved = shutil.which(name)
    if resolved is None:
        raise ValidationError(f"{name} is required for test-channel but was not found on PATH")
    return resolved


def _probe_video_duration(video_path: Path, *, ffprobe_bin: str = "ffprobe") -> float:
    command = [
        ffprobe_bin,
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
        str(video_path),
    ]
    completed = subprocess.run(command, check=True, capture_output=True, text=True)
    duration = float(completed.stdout.strip())
    if duration <= 0:
        raise ValidationError(f"Video duration must be positive for {video_path}")
    return duration


def _build_sample_timestamps(duration_seconds: float) -> list[float]:
    if duration_seconds <= 0:
        raise ValidationError("duration_seconds must be positive")

    timestamps: list[float] = []
    first_step = 1.0 / FIRST_PHASE_FPS
    second_step = 1.0 / SECOND_PHASE_FPS

    timestamp = 0.0
    first_limit = min(FIRST_PHASE_SECONDS, duration_seconds)
    while timestamp < first_limit:
        timestamps.append(round(timestamp, 3))
        timestamp += first_step

    timestamp = FIRST_PHASE_SECONDS
    while timestamp < duration_seconds:
        rounded = round(timestamp, 3)
        if not timestamps or rounded > timestamps[-1]:
            timestamps.append(rounded)
        timestamp += second_step

    return timestamps or [0.0]


def _build_constant_fps_timestamps(duration_seconds: float, fps: float) -> list[float]:
    if duration_seconds <= 0:
        raise ValidationError("duration_seconds must be positive")
    if fps <= 0:
        raise ValidationError("fps must be positive")

    timestamps: list[float] = []
    step = 1.0 / fps
    timestamp = 0.0
    while timestamp < duration_seconds:
        timestamps.append(round(timestamp, 3))
        timestamp += step

    return timestamps or [0.0]


def _extract_video_frames(
    video_path: Path,
    output_dir: Path,
    *,
    ffmpeg_bin: str = "ffmpeg",
    duration_seconds: float | None = None,
    fps: float | None = None,
) -> tuple[list[ExtractedFrame], float]:
    duration = duration_seconds if duration_seconds is not None else _probe_video_duration(video_path)
    timestamps = _build_constant_fps_timestamps(duration, fps) if fps is not None else _build_sample_timestamps(duration)
    output_dir.mkdir(parents=True, exist_ok=True)

    frames: list[ExtractedFrame] = []
    for index, timestamp in enumerate(timestamps, start=1):
        frame_path = output_dir / f"frame_{index:04d}.jpg"
        command = [
            ffmpeg_bin,
            "-hide_banner",
            "-loglevel",
            "error",
            "-ss",
            f"{timestamp:.3f}",
            "-i",
            str(video_path),
            "-frames:v",
            "1",
            "-q:v",
            "2",
            str(frame_path),
        ]
        subprocess.run(command, check=True)
        if not frame_path.exists() or frame_path.stat().st_size == 0:
            raise ValidationError(f"ffmpeg did not extract frame at {timestamp:.3f}s")
        frames.append(
            ExtractedFrame(
                frame_number=index,
                timestamp_ms=int(round(timestamp * 1000)),
                path=frame_path,
            )
        )

    return frames, duration


def _iter_batches(items: list[ExtractedFrame], batch_size: int) -> list[list[ExtractedFrame]]:
    if batch_size <= 0:
        raise ValidationError("batch_size must be positive")
    return [items[index : index + batch_size] for index in range(0, len(items), batch_size)]


def _build_multipart_batch(
    *,
    uid: str,
    video_total_seconds: int,
    batch_index: int,
    frames: list[ExtractedFrame],
    is_final_batch: bool,
) -> tuple[bytes, str]:
    if not frames:
        raise ValidationError("Cannot build a multipart batch without frames")

    boundary = f"deepfake-agent-{uuid.uuid4().hex}"
    metadata = {
        "request_id": str(uuid.uuid4()),
        "uid": uid,
        "video_total_seconds": max(video_total_seconds, 1),
        "batch_index": batch_index,
        "batch_start_frame": frames[0].frame_number,
        "batch_end_frame": frames[-1].frame_number,
        "is_final_batch": is_final_batch,
        "frame_count": len(frames),
        "frames": [
            {
                "frame_number": frame.frame_number,
                "timestamp_ms": frame.timestamp_ms,
                "field_name": f"frame_{frame.frame_number}",
                "content_type": frame.content_type,
            }
            for frame in frames
        ],
    }

    chunks: list[bytes] = []

    def add_part(name: str, payload: bytes, content_type: str, filename: str | None = None) -> None:
        chunks.append(f"--{boundary}\r\n".encode("ascii"))
        disposition = f'Content-Disposition: form-data; name="{name}"'
        if filename is not None:
            disposition += f'; filename="{filename}"'
        chunks.append(f"{disposition}\r\n".encode("ascii"))
        chunks.append(f"Content-Type: {content_type}\r\n\r\n".encode("ascii"))
        chunks.append(payload)
        chunks.append(b"\r\n")

    add_part("metadata", json.dumps(metadata, separators=(",", ":")).encode("utf-8"), "application/json")
    for frame in frames:
        add_part(
            f"frame_{frame.frame_number}",
            frame.path.read_bytes(),
            frame.content_type,
            frame.path.name,
        )

    chunks.append(f"--{boundary}--\r\n".encode("ascii"))
    return b"".join(chunks), f"multipart/form-data; boundary={boundary}"


def _post_multipart_batch(agent_url: str, body: bytes, content_type: str) -> dict[str, object]:
    parsed = urlparse(agent_url)
    if parsed.scheme not in {"http", "https"}:
        raise ValidationError("agent_url must start with http:// or https://")
    if not parsed.hostname:
        raise ValidationError("agent_url must include a host")

    connection_class = http.client.HTTPSConnection if parsed.scheme == "https" else http.client.HTTPConnection
    port = parsed.port
    path_prefix = parsed.path.rstrip("/")
    request_path = f"{path_prefix}/v1/analyze/batch" if path_prefix else "/v1/analyze/batch"

    connection = connection_class(parsed.hostname, port, timeout=120)
    try:
        connection.request(
            "POST",
            request_path,
            body=body,
            headers={
                "Content-Type": content_type,
                "Accept": "application/json",
            },
        )
        response = connection.getresponse()
        payload = response.read()
    finally:
        connection.close()

    try:
        parsed_response = json.loads(payload.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ValidationError(f"Agent returned non-JSON response with status {response.status}") from exc

    if response.status >= 400:
        raise ValidationError(f"Agent request failed with status {response.status}: {parsed_response}")
    if not isinstance(parsed_response, dict):
        raise ValidationError("Agent response must be a JSON object")
    return parsed_response


def _run_channel_test(
    *,
    channel_dir: Path,
    video_id: str,
    agent_url: str,
    batch_size: int,
    output_path: Path | None,
    keep_frame_dir: Path | None,
    fps: float | None = None,
) -> list[dict[str, object]]:
    ffmpeg_bin = _require_command("ffmpeg")
    ffprobe_bin = _require_command("ffprobe")
    video_path = _find_channel_video(channel_dir, video_id)
    uid = f"{channel_dir.expanduser().name}:{video_id}"

    if keep_frame_dir is None:
        workspace_context = tempfile.TemporaryDirectory(prefix="deepfake-agent-channel-")
        workspace_root = Path(workspace_context.__enter__())
    else:
        workspace_context = None
        workspace_root = keep_frame_dir.expanduser()
        workspace_root.mkdir(parents=True, exist_ok=True)

    try:
        frames_dir = workspace_root / uid.replace(":", "_")
        duration = _probe_video_duration(video_path, ffprobe_bin=ffprobe_bin)
        frames, _ = _extract_video_frames(
            video_path,
            frames_dir,
            ffmpeg_bin=ffmpeg_bin,
            duration_seconds=duration,
            fps=fps,
        )
        batches = _iter_batches(frames, batch_size)
        results: list[dict[str, object]] = []

        output_fd = None
        if output_path is not None:
            output_path.parent.mkdir(parents=True, exist_ok=True)
            output_fd = output_path.open("w", encoding="utf-8")

        try:
            for index, batch in enumerate(batches, start=1):
                body, content_type = _build_multipart_batch(
                    uid=uid,
                    video_total_seconds=int(round(duration)),
                    batch_index=index,
                    frames=batch,
                    is_final_batch=index == len(batches),
                )
                response = _post_multipart_batch(agent_url, body, content_type)
                result = {
                    "channel": channel_dir.expanduser().name,
                    "video": video_id,
                    "video_path": str(video_path),
                    "batch_index": index,
                    "batch_start_frame": batch[0].frame_number,
                    "batch_end_frame": batch[-1].frame_number,
                    **response,
                }
                results.append(result)
                if output_fd is not None:
                    output_fd.write(json.dumps(result, separators=(",", ":")) + "\n")
                    output_fd.flush()

                suspicious = response.get("suspicious_frame_numbers") or []
                suspicious_text = f" frames {suspicious}" if suspicious else ""
                print(
                    f"{uid} batch {index} frames {batch[0].frame_number}-{batch[-1].frame_number}: "
                    f"{response.get('batch_verdict', 'unknown')} {response.get('confidence', 0)}%{suspicious_text}"
                )
        finally:
            if output_fd is not None:
                output_fd.close()

        return results
    finally:
        if workspace_context is not None:
            workspace_context.__exit__(None, None, None)


def _run_channel_all_test(
    *,
    channel_dir: Path,
    agent_url: str,
    batch_size: int,
    output_dir: Path | None,
    keep_frame_dir: Path | None,
    fps: float | None = None,
) -> list[dict[str, object]]:
    videos = _list_channel_videos(channel_dir)
    all_results: list[dict[str, object]] = []

    for video_path in videos:
        video_id = video_path.stem
        per_video_output = None
        if output_dir is not None:
            suffix = "4fps" if fps is not None else "sampled"
            per_video_output = output_dir.expanduser() / f"{channel_dir.expanduser().name}-{video_id}-{suffix}.jsonl"

        per_video_frame_dir = None
        if keep_frame_dir is not None:
            per_video_frame_dir = keep_frame_dir.expanduser() / channel_dir.expanduser().name / video_id

        print(f"=== {channel_dir.expanduser().name}:{video_id} ({video_path.parent.name}) ===")
        results = _run_channel_test(
            channel_dir=channel_dir,
            video_id=video_id,
            agent_url=agent_url,
            batch_size=batch_size,
            output_path=per_video_output,
            keep_frame_dir=per_video_frame_dir,
            fps=fps,
        )
        all_results.extend(results)

    return all_results


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="deepfake-agent", description="Run the deepfake batch agent service")
    subparsers = parser.add_subparsers(dest="command")

    serve_parser = subparsers.add_parser("serve", help="Start the HTTP agent service")
    serve_parser.add_argument("--host", default=os.getenv("AGENT_HOST", "127.0.0.1"))
    serve_parser.add_argument("--port", type=int, default=int(os.getenv("AGENT_PORT", "8080")))
    serve_parser.add_argument("--model-version", default=os.getenv("AGENT_MODEL_VERSION", "gemini-v1"))

    analyze_parser = subparsers.add_parser("analyze", help="Analyze one batch request from a JSON file or stdin")
    analyze_parser.add_argument("--input", type=Path, default=None, help="Path to a JSON batch request; defaults to stdin")
    analyze_parser.add_argument("--model-version", default=os.getenv("AGENT_MODEL_VERSION", "gemini-v1"))

    image_parser = subparsers.add_parser(
        "analyze-images",
        help="Analyze local image files/folders directly and print the batch JSON response",
    )
    image_parser.add_argument(
        "paths",
        nargs="+",
        type=Path,
        help="One or more image files and/or directories containing images",
    )
    image_parser.add_argument("--uid", default="manual_local", help="UID to include in the synthetic batch request")
    image_parser.add_argument(
        "--request-id",
        default=None,
        help="Optional request_id for the synthetic batch request (auto-generated when omitted)",
    )
    image_parser.add_argument(
        "--save-grid-dir",
        type=Path,
        default=None,
        help="Optional output directory to save generated contact sheets and grid manifest",
    )
    image_parser.add_argument("--model-version", default=os.getenv("AGENT_MODEL_VERSION", "gemini-v1"))

    channel_parser = subparsers.add_parser(
        "test-channel",
        help="Extract sampled frames from a channel video and send multipart batches to a running agent",
    )
    channel_parser.add_argument("channel_dir", type=Path, help="Path to a channel folder under agent/channels")
    channel_parser.add_argument("--video", required=True, help="Video id/stem to test, for example V9")
    channel_parser.add_argument(
        "--agent-url",
        default=os.getenv("AGENT_BASE_URL", "http://127.0.0.1:8002"),
        help="Running agent base URL",
    )
    channel_parser.add_argument(
        "--batch-size",
        type=int,
        default=DEFAULT_BATCH_SIZE,
        help=f"Number of sampled frames per multipart batch (default: {DEFAULT_BATCH_SIZE})",
    )
    channel_parser.add_argument(
        "--output",
        type=Path,
        default=None,
        help="Optional JSONL path to write batch responses",
    )
    channel_parser.add_argument(
        "--save-frame-dir",
        type=Path,
        default=None,
        help="Optional directory to keep extracted test frames; defaults to a temporary directory",
    )

    channel_4fps_parser = subparsers.add_parser(
        "test-channel-4fps",
        help="Extract frames at 4 fps for the whole channel video and send multipart batches to a running agent",
    )
    channel_4fps_parser.add_argument("channel_dir", type=Path, help="Path to a channel folder under agent/channels")
    channel_4fps_parser.add_argument("--video", required=True, help="Video id/stem to test, for example V9")
    channel_4fps_parser.add_argument(
        "--agent-url",
        default=os.getenv("AGENT_BASE_URL", "http://127.0.0.1:8002"),
        help="Running agent base URL",
    )
    channel_4fps_parser.add_argument(
        "--batch-size",
        type=int,
        default=DEFAULT_BATCH_SIZE,
        help=f"Number of sampled frames per multipart batch (default: {DEFAULT_BATCH_SIZE})",
    )
    channel_4fps_parser.add_argument(
        "--output",
        type=Path,
        default=None,
        help="Optional JSONL path to write batch responses",
    )
    channel_4fps_parser.add_argument(
        "--save-frame-dir",
        type=Path,
        default=None,
        help="Optional directory to keep extracted test frames; defaults to a temporary directory",
    )

    channel_all_parser = subparsers.add_parser(
        "test-channel-all",
        help="Run test-channel over every supported video in a channel folder",
    )
    channel_all_parser.add_argument("channel_dir", type=Path, help="Path to a channel folder under agent/channels")
    channel_all_parser.add_argument(
        "--agent-url",
        default=os.getenv("AGENT_BASE_URL", "http://127.0.0.1:8002"),
        help="Running agent base URL",
    )
    channel_all_parser.add_argument(
        "--batch-size",
        type=int,
        default=DEFAULT_BATCH_SIZE,
        help=f"Number of sampled frames per multipart batch (default: {DEFAULT_BATCH_SIZE})",
    )
    channel_all_parser.add_argument(
        "--output-dir",
        type=Path,
        default=Path("artifacts/channel-tests"),
        help="Directory to write one JSONL response file per video",
    )
    channel_all_parser.add_argument(
        "--save-frame-dir",
        type=Path,
        default=None,
        help="Optional directory to keep extracted test frames; defaults to temporary directories",
    )

    channel_all_4fps_parser = subparsers.add_parser(
        "test-channel-all-4fps",
        help="Run test-channel-4fps over every supported video in a channel folder",
    )
    channel_all_4fps_parser.add_argument("channel_dir", type=Path, help="Path to a channel folder under agent/channels")
    channel_all_4fps_parser.add_argument(
        "--agent-url",
        default=os.getenv("AGENT_BASE_URL", "http://127.0.0.1:8002"),
        help="Running agent base URL",
    )
    channel_all_4fps_parser.add_argument(
        "--batch-size",
        type=int,
        default=DEFAULT_BATCH_SIZE,
        help=f"Number of sampled frames per multipart batch (default: {DEFAULT_BATCH_SIZE})",
    )
    channel_all_4fps_parser.add_argument(
        "--output-dir",
        type=Path,
        default=Path("artifacts/channel-tests"),
        help="Directory to write one JSONL response file per video",
    )
    channel_all_4fps_parser.add_argument(
        "--save-frame-dir",
        type=Path,
        default=None,
        help="Optional directory to keep extracted test frames; defaults to temporary directories",
    )

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_arg_parser()
    args = parser.parse_args(argv)
    command = args.command or "serve"

    if command == "serve":
        run_server(args.host, args.port, model_version=args.model_version)
        return 0

    if command == "analyze":
        analyzer = BatchAnalyzer(model_version=args.model_version)
        try:
            request_payload = _read_request_payload(args.input)
            request = parse_batch_request(request_payload)
            response = analyzer.analyze(request)
        except json.JSONDecodeError as exc:
            print(json.dumps({"status": "error", "error_code": "invalid_json", "message": str(exc)}), file=sys.stderr)
            return 2
        except ValidationError as exc:
            print(json.dumps({"status": "error", "error_code": "invalid_request", "message": str(exc)}), file=sys.stderr)
            return 2

        print(response.to_json())
        return 0

    if command == "analyze-images":
        analyzer = BatchAnalyzer(model_version=args.model_version, save_grid_dir=args.save_grid_dir)
        try:
            request = _build_manual_request(args.paths, uid=args.uid, request_id=args.request_id)
            response = analyzer.analyze(request)
        except ValidationError as exc:
            print(json.dumps({"status": "error", "error_code": "invalid_input", "message": str(exc)}), file=sys.stderr)
            return 2
        except OSError as exc:
            print(json.dumps({"status": "error", "error_code": "file_read_error", "message": str(exc)}), file=sys.stderr)
            return 2

        print(response.to_json())
        return 0

    if command == "test-channel":
        try:
            _run_channel_test(
                channel_dir=args.channel_dir,
                video_id=args.video,
                agent_url=args.agent_url,
                batch_size=args.batch_size,
                output_path=args.output,
                keep_frame_dir=args.save_frame_dir,
            )
        except (ValidationError, subprocess.CalledProcessError, OSError) as exc:
            print(json.dumps({"status": "error", "error_code": "channel_test_failed", "message": str(exc)}), file=sys.stderr)
            return 2

        return 0

    if command == "test-channel-4fps":
        try:
            _run_channel_test(
                channel_dir=args.channel_dir,
                video_id=args.video,
                agent_url=args.agent_url,
                batch_size=args.batch_size,
                output_path=args.output,
                keep_frame_dir=args.save_frame_dir,
                fps=FULL_VIDEO_FPS,
            )
        except (ValidationError, subprocess.CalledProcessError, OSError) as exc:
            print(json.dumps({"status": "error", "error_code": "channel_test_failed", "message": str(exc)}), file=sys.stderr)
            return 2

        return 0

    if command == "test-channel-all":
        try:
            _run_channel_all_test(
                channel_dir=args.channel_dir,
                agent_url=args.agent_url,
                batch_size=args.batch_size,
                output_dir=args.output_dir,
                keep_frame_dir=args.save_frame_dir,
            )
        except (ValidationError, subprocess.CalledProcessError, OSError) as exc:
            print(json.dumps({"status": "error", "error_code": "channel_test_failed", "message": str(exc)}), file=sys.stderr)
            return 2

        return 0

    if command == "test-channel-all-4fps":
        try:
            _run_channel_all_test(
                channel_dir=args.channel_dir,
                agent_url=args.agent_url,
                batch_size=args.batch_size,
                output_dir=args.output_dir,
                keep_frame_dir=args.save_frame_dir,
                fps=FULL_VIDEO_FPS,
            )
        except (ValidationError, subprocess.CalledProcessError, OSError) as exc:
            print(json.dumps({"status": "error", "error_code": "channel_test_failed", "message": str(exc)}), file=sys.stderr)
            return 2

        return 0

    parser.error(f"Unknown command: {command}")
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
