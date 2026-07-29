#!/usr/bin/env bash
#
# Render public/og.png — the 1200x630 card every link preview shows.
#
#   usage: scripts/make-og.sh
#
# It is a headless-Chromium screenshot of an HTML card rather than a drawing
# script, for one reason: the card can then use the real Satoshi file and the
# real token values, so it cannot drift from the page it advertises. The mascot
# is the extension's own artwork, same asset the CTA's animated ghost comes from.
set -euo pipefail

cd "$(dirname "$0")/.."
MASCOT="$(cd .. && pwd)/extension/public/icons/odin-icon.png"
[[ -f "$MASCOT" ]] || { echo "missing mascot: $MASCOT" >&2; exit 1; }

command -v chromium >/dev/null || { echo "needs chromium on PATH" >&2; exit 1; }

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# Values are copied from src/styles/tokens.css. Kept literal because this file
# is rendered by a browser with no build step — if a token moves, move it here.
cat > "$TMP/card.html" <<HTML
<!doctype html>
<meta charset="utf-8">
<style>
  @font-face {
    font-family: Satoshi;
    src: url("file://$PWD/public/fonts/Satoshi-Variable.woff2") format("woff2");
    font-weight: 300 900;
  }
  * { margin: 0; box-sizing: border-box; }
  body {
    width: 1200px; height: 630px; display: flex; align-items: center; gap: 64px;
    padding: 0 88px;
    background: oklch(0.52 0.22 263);            /* --slab-blue */
    color: oklch(0.976 0.005 85);                /* --paper */
    font-family: Satoshi, system-ui, sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  img { width: 340px; flex: none; }
  h1 {
    font-size: 82px; line-height: 1.02; letter-spacing: -0.03em; font-weight: 500;
  }
  p { margin-top: 26px; font-size: 31px; line-height: 1.35; opacity: 0.82; font-weight: 400; }
  .verdicts {
    margin-top: 40px; display: flex; gap: 12px;
    font-size: 21px; letter-spacing: 0.01em; font-weight: 500;
  }
  .verdicts span {
    padding: 9px 20px; border-radius: 999px;
    border: 1.5px solid rgba(255,255,255,0.34);
  }
</style>
<body>
  <img src="file://$MASCOT" alt="">
  <div>
    <h1>Trust your<br>eyes again.</h1>
    <p>Odin watches the video while it plays.</p>
    <div class="verdicts"><span>Real</span><span>Deepfake</span><span>Not Sure</span></div>
  </div>
</body>
HTML

chromium --headless --disable-gpu --hide-scrollbars \
  --window-size=1200,630 --force-device-scale-factor=1 \
  --virtual-time-budget=4000 \
  --screenshot="$TMP/og.png" "file://$TMP/card.html" >/dev/null 2>&1

# Flat blue behind flat artwork: a 128-colour palette is indistinguishable here
# and roughly a third of the size. Compare before raising it.
magick "$TMP/og.png" -strip -colors 128 public/og.png

printf 'public/og.png  %s  %s\n' \
  "$(magick identify -format '%wx%h' public/og.png)" "$(du -h public/og.png | cut -f1)"
