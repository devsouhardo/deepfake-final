from __future__ import annotations

from io import BytesIO

from PIL import Image

from deepfake_grid_analyzer.grids import GridFrame, build_contact_sheets, write_debug_grids


def _image_bytes(color: tuple[int, int, int] = (0, 0, 0)) -> bytes:
    buffer = BytesIO()
    Image.new("RGB", (32, 32), color=color).save(buffer, format="PNG")
    return buffer.getvalue()


def test_grid_overlay_draws_actual_frame_number_and_outputs_png(tmp_path) -> None:
    grids, manifest = build_contact_sheets(
        [
            GridFrame(
                frame_number=61,
                image_bytes=_image_bytes(),
                content_type="image/png",
                source_name="frame_61",
            )
        ]
    )

    assert len(grids) == 1
    assert grids[0].name == "grid_001.png"
    assert grids[0].mime_type == "image/png"
    assert manifest[0]["frame_sequence_index"] == 61
    assert manifest[0]["frame_number"] == 61

    with Image.open(BytesIO(grids[0].data)) as im:
        assert im.format == "PNG"
        region = im.crop((8, 8, 60, 30))
        pixels = list(region.getdata())

    assert any((r > 0 or g > 0 or b > 0) for (r, g, b) in pixels)


def test_write_debug_grids_saves_png_and_manifest(tmp_path) -> None:
    grids, manifest = build_contact_sheets(
        [GridFrame(frame_number=1, image_bytes=_image_bytes((255, 255, 255)), content_type="image/png")]
    )

    manifest_path = write_debug_grids(grids, manifest, tmp_path)

    assert (tmp_path / "grid_001.png").exists()
    assert manifest_path.name == "grid_manifest.json"
