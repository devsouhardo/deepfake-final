# Odin landing page

Vite + React, no CSS framework. `pnpm dev` · `pnpm build` · `pnpm preview`.

Run it from this directory — never from the repo root, where pnpm walks up past
the workspace and finds `~/package.json`.

## Where things are

| | |
|---|---|
| `src/styles/tokens.css` | **every design value.** Add tokens here, don't hardcode in components |
| `src/media/` | generated clips and posters — output, not source |
| `scripts/encode-media.sh` | the media pipeline: crops, trims, encoder settings. Re-run it, don't hand-edit `src/media/` |
| `src/lib/media.ts` | filename → hashed build URL, plus the inlined LQIP placeholders |
| `src/lib/videoSources.ts` | the AV1 → H.264 source ladder |
| `public/_headers` | cache policy (see below) |

## Media

`scripts/encode-media.sh [SOURCE_DIR]` regenerates everything from the raw screen
recordings (default `~/Downloads`). It needs `ffmpeg` with `libsvtav1`,
`libvpx-vp9` and `libwebp`.

**AV1 is the primary encode and VP9 is not shipped.** Measured on the hero
recording against a lossless reference: VP9 crf36 = 1.1 MB at SSIM 0.9917; AV1
crf44 = 716 kB at SSIM 0.9930 — smaller *and* measurably better, and
indistinguishable on the ODIN panel's 9px type. `tune=0:scm=2` (screen-content
mode) is what buys that margin; without it AV1 only ties VP9. H.264 is the single
fallback for Safari without AV1 hardware. The mascot stays VP9/WebM because it
needs a real alpha channel and no browser decodes AV1 alpha.

**Nothing is fetched by the markup.** Each frame fills in three stages, each
covering the last:

1. A **24px WebP inlined as base64** (~250 bytes, `src/media/lqip.json`) paints on
   the first render with zero requests. Scaled up, the browser's own bilinear
   filtering does the blurring — no CSS filter, no extra element.
2. The **WebP poster**, once the clip is within 200px of the viewport.
3. The **video**. Every clip is `preload="none"`; the hero's first one starts on
   hydration, its second waits until the first is half over.

Posters are withheld along with the video, because a `poster` attribute is
fetched eagerly and four of them would otherwise race the hero for bandwidth.
Under `prefers-reduced-motion` no video is requested at all.

First paint is **~860 kB, 156 kB of it not video.**

If you change a trim, re-measure `verdictAt` in `components/BrowserScene.tsx` —
it is the timestamp the hero's caption flips its verdict on, and it has to stay
welded to the frames that earned it.

## Caching and the CDN

`public/_headers` is the policy. Cloudflare Pages and Netlify read it directly;
if the build is served from nginx behind Cloudflare, this is the equivalent:

```nginx
# Content-hashed by Vite — filename changes whenever the bytes do.
location /assets/ {
    add_header Cache-Control "public, max-age=31536000, immutable";
}

# Copied verbatim out of public/, so same name every build: finite TTL.
location ~* ^/(fonts/|favicon\.svg) {
    add_header Cache-Control "public, max-age=2592000";
}

# The only file that knows the new hashed names. Never cache it.
location = /index.html {
    add_header Cache-Control "no-cache";
}
location / {
    try_files $uri $uri/ /index.html;
}
```

Two Cloudflare settings matter:

- **Respect existing headers** for Edge TTL (Caching → Configuration, or a Cache
  Rule), so the `immutable` above actually reaches the edge instead of being
  overridden by a dashboard default.
- **Brotli** on. It does nothing for the clips (already compressed) but takes the
  JS and CSS to ~60 kB and ~6 kB.

There is no purge-on-deploy step, and that is the point: media lives in
`src/media/` rather than `public/` so Vite hashes it, which means a re-encode is
a different URL. Only `index.html`, the font and the favicon keep stable names,
and none of them are `immutable`.

⚠ Cloudflare's free plan restricts serving significant volumes of video through
the CDN. The full set is ~2.3 MB of AV1 and a visitor pulls at most ~1.8 MB of
it, which sits well inside normal usage — but if the proof section grows into
many or longer clips, move them to **R2** or **Cloudflare Stream** rather than
serving them from the origin.
