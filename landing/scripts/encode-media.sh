#!/usr/bin/env bash
#
# Regenerate every clip and poster in landing/public/media from the raw screen
# recordings. Idempotent — safe to re-run.
#
#   usage: scripts/encode-media.sh [SOURCE_DIR]      (default: ~/Downloads)
#
# ---------------------------------------------------------------------------
# Why it is shaped like this
#
# The recordings are screen captures: mostly-static UI with small text. That
# makes two things true, and both are baked in below.
#
#   1. AV1 crushes VP9 on this content. Measured on demo-real against a lossless
#      reference: VP9 crf36 = 1.1MB @ SSIM 0.9917; AV1 crf46 = 660kB @ SSIM
#      0.9924. Smaller *and* measurably better, and indistinguishable on the
#      ODIN panel's 9px type. So AV1 is the primary and VP9 is not shipped at
#      all — H.264 is the single fallback for pre-AV1 Safari.
#   2. `scm=2` (screen-content mode) and `tune=0` are what buy that; without
#      them AV1 is merely level with VP9.
#
# Posters are WebP, and they are the *first* frame of the trim so the video does
# not visibly jump when it starts. The hero clips get a second `-still` poster of
# their last frame, which is the landed verdict — that one is for reduced motion,
# where a finished state beats a paused one.
#
# The hero pair (demo-*) is what loads on first paint, so it gets the safer CRF.
# The proof clips are below the fold behind `preload="none"` and can take more.
# ---------------------------------------------------------------------------
set -euo pipefail

SRC="${1:-$HOME/Downloads}"
# src/, not public/: Vite content-hashes anything under src/, which is what makes
# `Cache-Control: immutable` safe on the CDN. See src/lib/media.ts.
OUT="$(cd "$(dirname "$0")/.." && pwd)/src/media"
mkdir -p "$OUT"

have() { [[ -f "$SRC/$1" ]] || { echo "missing: $SRC/$1" >&2; return 1; }; }

# $1 out-name  $2 source  $3 filter chain  $4 ss  $5 dur  $6 av1-crf  $7 h264-crf
clip() {
  local name=$1 src=$2 vf=$3 ss=$4 dur=$5 acrf=$6 hcrf=$7

  # primary: AV1 in MP4. MP4 rather than WebM because Safari only decodes AV1
  # in MP4, and every AV1-capable browser reads it there.
  ffmpeg -v error -y -ss "$ss" -t "$dur" -i "$src" -an -sn -dn \
    -map_metadata -1 -map_chapters -1 -vf "$vf" \
    -c:v libsvtav1 -crf "$acrf" -preset 4 -g 120 \
    -svtav1-params tune=0:scm=2 \
    -pix_fmt yuv420p -movflags +faststart "$OUT/$name-av1.mp4"

  # fallback: H.264. Only pre-AV1 Safari and old Android land here.
  ffmpeg -v error -y -ss "$ss" -t "$dur" -i "$src" -an -sn -dn \
    -map_metadata -1 -map_chapters -1 -vf "$vf" \
    -c:v libx264 -crf "$hcrf" -preset slow -profile:v high -level 4.0 \
    -pix_fmt yuv420p -movflags +faststart "$OUT/$name-h264.mp4"
}

# $1 out-name  $2 source  $3 filter chain (no fps/tpad)  $4 timestamp  $5 suffix
#
# Quality splits by role. `-poster` is transient — it covers the LQIP for the
# moment before the video paints, so 58 is plenty and buys back ~20kB on first
# paint. `-still` is what reduced-motion readers keep looking at, so it gets 80.
poster() {
  local q=58
  [[ $5 == still ]] && q=80
  ffmpeg -v error -y -ss "$4" -i "$2" -frames:v 1 -vf "$3" \
    -c:v libwebp -quality "$q" -compression_level 6 "$OUT/$1-$5.webp"
}

# ---------------------------------------------------------------------------
# Hero — the full demonstration, cropped only to drop the macOS titlebar, tab
# strip, URL bar and bottom window edge. The ODIN panel, voice pill, mascot and
# seekbar markers all stay: they are the product.
#
# The last frame is held 1.6s so the verdict has time to read. If you change a
# trim, re-measure `verdictAt` in BrowserScene.tsx.
# ---------------------------------------------------------------------------
HERO_CROP="crop=1712:964:4:98,scale=1400:788:flags=lanczos"
HERO_VF="$HERO_CROP,fps=25,tpad=stop_mode=clone:stop_duration=1.6"

if have hero1.mp4; then
  clip demo-real "$SRC/hero1.mp4" "$HERO_VF" 0.35 10.65 44 28
  poster demo-real "$SRC/hero1.mp4" "$HERO_CROP" 0.35 poster   # first frame
  poster demo-real "$SRC/hero1.mp4" "$HERO_CROP" 10.90 still   # verdict landed
fi

if have hero2.mp4; then
  clip demo-fake "$SRC/hero2.mp4" "$HERO_VF" 0.30 10.55 44 28
  poster demo-fake "$SRC/hero2.mp4" "$HERO_CROP" 0.30 poster
  poster demo-fake "$SRC/hero2.mp4" "$HERO_CROP" 10.70 still
fi

# ---------------------------------------------------------------------------
# Proof — the same behaviour on three sites. Two portrait, one landscape; the
# grid's column fractions in sections.css are these aspect ratios, so if you
# re-crop one, update the matching fraction.
#
# tiktok2-odin, not tiktok-odin: the latter has TikTok's "Find related content"
# panel in the same horizontal band as the Odin badge, so no crop can remove one
# without the other, and a proof card with no Odin signal proves nothing.
# ---------------------------------------------------------------------------
SHORTS_CROP="crop=860:945:0:130,scale=720:792:flags=lanczos"
TIKTOK_CROP="crop=768:948:0:127,scale=640:790:flags=lanczos"
X_CROP="crop=1200:750:200:190,scale=880:550:flags=lanczos"

if have youtube-odin.mp4; then
  clip proof-shorts "$SRC/youtube-odin.mp4" "$SHORTS_CROP,fps=25" 1.5 8.0 46 31
  poster proof-shorts "$SRC/youtube-odin.mp4" "$SHORTS_CROP" 1.5 poster
fi

if have tiktok2-odin.mp4; then
  clip proof-tiktok "$SRC/tiktok2-odin.mp4" "$TIKTOK_CROP,fps=25" 1.5 8.5 46 31
  poster proof-tiktok "$SRC/tiktok2-odin.mp4" "$TIKTOK_CROP" 1.5 poster
fi

# Ends before t=12: the recording's window resizes there and the post shrinks to
# a corner of a zoomed-out X page, which reads as a broken crop.
if have twitter-odin.mp4; then
  clip proof-x "$SRC/twitter-odin.mp4" "$X_CROP,fps=25" 4.0 7.5 46 31
  poster proof-x "$SRC/twitter-odin.mp4" "$X_CROP" 4.0 poster
fi

# ---------------------------------------------------------------------------
# The mascot. Stays VP9/WebM: it needs a real alpha channel and no browser
# decodes AV1 alpha. Source is the extension's own asset.
# ---------------------------------------------------------------------------
GHOST="$(cd "$(dirname "$0")/../.." && pwd)/extension/public/icons/odin-ghost.webm"
if [[ -f "$GHOST" ]]; then
  ffmpeg -v error -y -c:v libvpx-vp9 -i "$GHOST" -an -sn -map_metadata -1 \
    -vf "scale=260:260:flags=lanczos" \
    -c:v libvpx-vp9 -crf 40 -b:v 0 -row-mt 1 -deadline good -cpu-used 3 \
    -pix_fmt yuva420p -auto-alt-ref 0 "$OUT/odin-ghost.webm"
  # poster from the webm itself, so the still and the video frame identically
  ffmpeg -v error -y -c:v libvpx-vp9 -i "$GHOST" -frames:v 1 \
    -vf "scale=260:260:flags=lanczos,format=rgba" \
    -c:v libwebp -lossless 0 -quality 82 -compression_level 6 \
    "$OUT/odin-ghost-poster.webp"
fi

# ---------------------------------------------------------------------------
# LQIP — a 24px-wide WebP of each poster, inlined as base64 so the frames paint
# on the very first render with zero requests. Scaled up to full width the
# browser's own bilinear filtering does the blurring, so no CSS filter is needed.
# Poster, then video, each covering the last.
# ---------------------------------------------------------------------------
python3 - "$OUT" <<'PYEOF'
import base64, json, subprocess, sys, pathlib
out = pathlib.Path(sys.argv[1])
lqip = {}
for poster in sorted(out.glob('*-poster.webp')):
    name = poster.name.removesuffix('-poster.webp')
    if name == 'odin-ghost':
        continue  # transparent asset: a blurred blob on the blue slab helps nobody
    tiny = subprocess.run(
        ['ffmpeg', '-v', 'error', '-y', '-i', str(poster),
         '-vf', 'scale=24:-1', '-c:v', 'libwebp', '-quality', '38',
         '-f', 'image2pipe', '-'],
        capture_output=True, check=True).stdout
    lqip[name] = 'data:image/webp;base64,' + base64.b64encode(tiny).decode()
target = out / 'lqip.json'
target.write_text(json.dumps(lqip, indent=2, sort_keys=True) + '\n')
print(f'lqip.json: {len(lqip)} placeholders, '
      f'{sum(len(v) for v in lqip.values()) // 1024}kB of base64')
PYEOF

echo
printf '%-28s %s\n' FILE SIZE
for f in "$OUT"/*; do printf '%-28s %s\n' "$(basename "$f")" "$(du -h "$f" | cut -f1)"; done
echo
echo "total: $(du -sh "$OUT" | cut -f1)"
