#!/usr/bin/env python3
"""Generate extension icons from toolbar PNG and overlay WebM sources."""

from __future__ import annotations

import subprocess
from pathlib import Path

ICONS_DIR = Path(__file__).parent
TOOLBAR_SOURCE = ICONS_DIR / 'odin-icon.png'
OVERLAY_SOURCE = ICONS_DIR / 'odin-icon.png'

TOOLBAR_SIZES = {
    'icon16.png': 16,
    'icon32.png': 32,
    'icon48.png': 48,
    'icon128.png': 128,
}

# Square crop on the ghost head (source is 751x895).
TOOLBAR_HEAD_CROP = 'crop=580:580:110:20'


def create_scaled_icon(source: Path, size: int, output: Path, *, crop: str | None = None) -> None:
    filters = [crop] if crop else []
    filters.append(
        f'format=rgba,scale={size}:{size}:force_original_aspect_ratio=decrease:flags=lanczos,'
        f'pad={size}:{size}:(ow-iw)/2:(oh-ih)/2:color=0x00000000'
    )
    scale = ','.join(filters)
    subprocess.run(
        [
            'ffmpeg',
            '-y',
            '-i',
            str(source),
            '-frames:v',
            '1',
            '-vf',
            scale,
            str(output),
        ],
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    print(f'Created {output.name} ({size}x{size}) from {source.name}')


def create_overlay_poster(source: Path, size: int, output: Path) -> None:
    # WebM is yuv420p (no alpha); key out the black matte before scaling.
    scale = (
        'colorkey=0x000000:0.08:0.0,'
        f'format=rgba,scale={size}:{size}:force_original_aspect_ratio=decrease:flags=lanczos,'
        f'pad={size}:{size}:(ow-iw)/2:(oh-ih)/2:color=0x00000000'
    )
    subprocess.run(
        [
            'ffmpeg',
            '-y',
            '-i',
            str(source),
            '-frames:v',
            '1',
            '-vf',
            scale,
            str(output),
        ],
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    print(f'Created {output.name} ({size}x{size}) from {source.name}')


def main() -> None:
    if not TOOLBAR_SOURCE.exists():
        raise SystemExit(f'Missing toolbar source: {TOOLBAR_SOURCE}')

    for filename, size in TOOLBAR_SIZES.items():
        create_scaled_icon(
            TOOLBAR_SOURCE,
            size,
            ICONS_DIR / filename,
            crop=TOOLBAR_HEAD_CROP,
        )

    if OVERLAY_SOURCE.exists():
        create_scaled_icon(OVERLAY_SOURCE, 128, ICONS_DIR / 'icon6.png', crop=TOOLBAR_HEAD_CROP)
    else:
        print('Skipped icon6.png (missing odin-icon.png)')

    print('Icon generation complete')


if __name__ == '__main__':
    main()
