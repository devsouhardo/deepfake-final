from __future__ import annotations

from dataclasses import dataclass
from io import BytesIO
import json
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont, ImageOps

# Explicit rather than relying on Pillow's default: bounds decompression-bomb
# frames (e.g. a small file whose header claims an enormous decoded size)
# before Image.open() allocates raster memory for it.
Image.MAX_IMAGE_PIXELS = 64_000_000

FRAMES_PER_GRID = 20
GRID_COLUMNS = 5
GRID_ROWS = 4
TARGET_CELL_LONG_SIDE = 320


class GridGenerationError(Exception):
    pass


@dataclass(frozen=True, slots=True)
class GridFrame:
    frame_number: int
    image_bytes: bytes
    content_type: str
    source_name: str | None = None


@dataclass(frozen=True, slots=True)
class GridImage:
    name: str
    data: bytes
    mime_type: str = "image/png"


def _draw_frame_index_label(draw: ImageDraw.ImageDraw, x: int, y: int, frame_index: int) -> None:
    font = ImageFont.load_default()
    label = str(frame_index)
    left, top, right, bottom = draw.textbbox((0, 0), label, font=font)
    text_width = right - left
    text_height = bottom - top

    pad_x = 4
    pad_y = 2
    box_left = x + 6
    box_top = y + 6
    box_right = box_left + text_width + (pad_x * 2)
    box_bottom = box_top + text_height + (pad_y * 2)

    draw.rectangle((box_left, box_top, box_right, box_bottom), fill=(0, 0, 0))
    draw.text((box_left + pad_x, box_top + pad_y), label, fill=(255, 255, 255), font=font)


def _dynamic_cell_size(first_frame: GridFrame) -> tuple[int, int]:
    with Image.open(BytesIO(first_frame.image_bytes)) as im:
        width, height = im.size

    if width <= 0 or height <= 0:
        raise GridGenerationError(f"Invalid frame dimensions for frame {first_frame.frame_number}")

    if width >= height:
        cell_width = TARGET_CELL_LONG_SIDE
        cell_height = max(1, round(TARGET_CELL_LONG_SIDE * (height / width)))
    else:
        cell_height = TARGET_CELL_LONG_SIDE
        cell_width = max(1, round(TARGET_CELL_LONG_SIDE * (width / height)))

    return cell_width, cell_height


def build_contact_sheets(frames: list[GridFrame]) -> tuple[list[GridImage], list[dict[str, int | str]]]:
    if not frames:
        raise GridGenerationError("No frames provided")

    grids: list[GridImage] = []
    manifest: list[dict[str, int | str]] = []
    cell_width, cell_height = _dynamic_cell_size(frames[0])

    for batch_start in range(0, len(frames), FRAMES_PER_GRID):
        batch = frames[batch_start : batch_start + FRAMES_PER_GRID]
        grid_index = len(grids) + 1
        grid_name = f"grid_{grid_index:03d}.png"

        sheet = Image.new(
            "RGB",
            (GRID_COLUMNS * cell_width, GRID_ROWS * cell_height),
            color=(0, 0, 0),
        )
        draw = ImageDraw.Draw(sheet)

        for i, frame in enumerate(batch):
            row = i // GRID_COLUMNS
            col = i % GRID_COLUMNS
            x = col * cell_width
            y = row * cell_height
            frame_index = frame.frame_number

            with Image.open(BytesIO(frame.image_bytes)) as im:
                rgb = im.convert("RGB")
                fitted = ImageOps.contain(
                    rgb,
                    (cell_width, cell_height),
                    method=Image.Resampling.LANCZOS,
                )

                paste_x = x + (cell_width - fitted.width) // 2
                paste_y = y + (cell_height - fitted.height) // 2
                sheet.paste(fitted, (paste_x, paste_y))

            _draw_frame_index_label(draw, x, y, frame_index)

            manifest.append(
                {
                    "frame_file": frame.source_name or f"frame_{frame.frame_number:04d}",
                    "frame_sequence_index": frame_index,
                    "frame_number": frame.frame_number,
                    "content_type": frame.content_type,
                    "grid_index": grid_index,
                    "grid_row": row,
                    "grid_col": col,
                    "cell_width": cell_width,
                    "cell_height": cell_height,
                }
            )

        buffer = BytesIO()
        sheet.save(buffer, format="PNG")
        grids.append(GridImage(name=grid_name, data=buffer.getvalue()))

    return grids, manifest


def write_debug_grids(grid_images: list[GridImage], manifest: list[dict[str, int | str]], output_dir: Path) -> Path:
    output_dir.mkdir(parents=True, exist_ok=True)
    for grid_image in grid_images:
        (output_dir / grid_image.name).write_bytes(grid_image.data)

    manifest_path = output_dir / "grid_manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    return manifest_path
