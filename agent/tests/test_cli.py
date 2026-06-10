from __future__ import annotations

from io import BytesIO
from pathlib import Path

from PIL import Image

from deepfake_grid_analyzer.cli import (
    ExtractedFrame,
    build_arg_parser,
    _build_manual_request,
    _build_constant_fps_timestamps,
    _build_multipart_batch,
    _build_sample_timestamps,
    _find_channel_video,
    _iter_batches,
    _list_channel_videos,
    _natural_key,
    _resolve_input_images,
)


def _write_image(path: Path, color: str = "white") -> None:
    buffer = BytesIO()
    Image.new("RGB", (16, 16), color=color).save(buffer, format="PNG")
    path.write_bytes(buffer.getvalue())


def test_serve_defaults_to_port_8002(monkeypatch) -> None:
    monkeypatch.delenv("AGENT_PORT", raising=False)
    args = build_arg_parser().parse_args(["serve"])
    assert args.port == 8002


def test_resolve_input_images_supports_files_and_directories(tmp_path: Path) -> None:
    image_a = tmp_path / "a.png"
    image_b = tmp_path / "b.jpg"
    text_file = tmp_path / "note.txt"

    _write_image(image_a, "red")
    _write_image(image_b, "blue")
    text_file.write_text("ignore me", encoding="utf-8")

    resolved = _resolve_input_images([image_a, tmp_path])

    assert resolved == [image_a, image_b]


def test_build_manual_request_builds_contiguous_batch(tmp_path: Path) -> None:
    image_1 = tmp_path / "01.png"
    image_2 = tmp_path / "02.png"
    _write_image(image_1, "white")
    _write_image(image_2, "black")

    request = _build_manual_request([image_1, image_2], uid="manual_uid", request_id="req_manual_fixed")

    assert request.request_id == "req_manual_fixed"
    assert request.uid == "manual_uid"
    assert request.frame_count == 2
    assert request.batch_start_frame == 1
    assert request.batch_end_frame == 2
    assert request.frames[0].frame_number == 1
    assert request.frames[1].frame_number == 2
    assert request.frames[0].content_type == "image/png"
    assert request.frames[1].content_type == "image/png"


def test_natural_key_sorts_video_names() -> None:
    values = ["V10_1.jpg", "V2_1.jpg", "V1_2.jpg", "V1_10.jpg"]

    assert sorted(values, key=_natural_key) == ["V1_2.jpg", "V1_10.jpg", "V2_1.jpg", "V10_1.jpg"]


def test_find_channel_video_checks_regular_and_shorts(tmp_path: Path) -> None:
    channel = tmp_path / "Channel"
    regular = channel / "videos" / "regular"
    shorts = channel / "videos" / "shorts"
    regular.mkdir(parents=True)
    shorts.mkdir(parents=True)
    video = shorts / "V9.mp4"
    video.write_bytes(b"video")

    assert _find_channel_video(channel, "V9") == video


def test_list_channel_videos_sorts_naturally_across_regular_and_shorts(tmp_path: Path) -> None:
    channel = tmp_path / "Channel"
    regular = channel / "videos" / "regular"
    shorts = channel / "videos" / "shorts"
    regular.mkdir(parents=True)
    shorts.mkdir(parents=True)

    for path in [regular / "V10.mp4", shorts / "V2.mp4", regular / "V1.mp4", regular / "note.txt"]:
        path.write_bytes(b"video")

    videos = _list_channel_videos(channel)

    assert [path.name for path in videos] == ["V1.mp4", "V2.mp4", "V10.mp4"]


def test_build_sample_timestamps_matches_capture_policy() -> None:
    timestamps = _build_sample_timestamps(7.1)

    assert timestamps[:5] == [0.0, 0.25, 0.5, 0.75, 1.0]
    assert timestamps[19] == 4.75
    assert timestamps[20:] == [5.0, 6.0, 7.0]


def test_build_constant_fps_timestamps_uses_four_fps_for_whole_video() -> None:
    timestamps = _build_constant_fps_timestamps(2.1, 4.0)

    assert timestamps == [0.0, 0.25, 0.5, 0.75, 1.0, 1.25, 1.5, 1.75, 2.0]


def test_iter_batches_uses_requested_batch_size(tmp_path: Path) -> None:
    frames = [
        ExtractedFrame(frame_number=index, timestamp_ms=index * 1000, path=tmp_path / f"{index}.jpg")
        for index in range(1, 6)
    ]

    batches = _iter_batches(frames, 2)

    assert [[frame.frame_number for frame in batch] for batch in batches] == [[1, 2], [3, 4], [5]]


def test_build_multipart_batch_contains_metadata_and_binary_parts(tmp_path: Path) -> None:
    image_1 = tmp_path / "frame_0001.jpg"
    image_2 = tmp_path / "frame_0002.jpg"
    image_1.write_bytes(b"first-frame")
    image_2.write_bytes(b"second-frame")
    frames = [
        ExtractedFrame(frame_number=1, timestamp_ms=0, path=image_1),
        ExtractedFrame(frame_number=2, timestamp_ms=250, path=image_2),
    ]

    body, content_type = _build_multipart_batch(
        uid="Channel:V9",
        batch_index=1,
        frames=frames,
    )

    assert content_type.startswith("multipart/form-data; boundary=")
    assert b'name="metadata"' in body
    assert b'"uid":"Channel:V9"' in body
    assert b'"field_name":"frame_1"' in body
    assert b'name="frame_1"; filename="frame_0001.jpg"' in body
    assert b"first-frame" in body
    assert b"second-frame" in body
