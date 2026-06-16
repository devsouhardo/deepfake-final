#!/usr/bin/env python3
"""Generate extension icons from toolbar PNG and overlay WebM sources."""

from __future__ import annotations

import subprocess
from pathlib import Path

ICONS_DIR = Path(__file__).parent
TOOLBAR_SOURCE = ICONS_DIR / 'odin-toolbar.png'
OVERLAY_SOURCE = ICONS_DIR / 'odin-ghost.webm'

TOOLBAR_SIZES = {
    'icon16.png': 16,
    'icon32.png': 32,
    'icon48.png': 48,
    'icon128.png': 128,
}


def create_scaled_icon(source: Path, size: int, output: Path) -> None:
    scale = (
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
        create_scaled_icon(TOOLBAR_SOURCE, size, ICONS_DIR / filename)

    if OVERLAY_SOURCE.exists():
        create_scaled_icon(OVERLAY_SOURCE, 128, ICONS_DIR / 'icon6.png')
    else:
        print('Skipped icon6.png (missing odin-ghost.webm)')

    print('Icon generation complete')


if __name__ == '__main__':
    main()
