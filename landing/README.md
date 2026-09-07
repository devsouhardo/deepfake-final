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
| `scripts/make-og.sh` → `public/og.png` | the 1200×630 link-preview card. Same rule: re-run it |
| `scripts/simplify-mark.py` → `components/Logo.tsx` | shrinks the traced mascot mark for nav size. The path data in `Logo.tsx` is its output |
| `src/lib/media.ts` | filename → hashed build URL, plus the inlined LQIP placeholders |
| `src/lib/videoSources.ts` | the AV1 → H.264 source ladder |
| `public/_headers` | cache policy (see below) |
| `Dockerfile` · `nginx.conf` | build + serve. `docker compose up landing` from the repo root puts it on `:8081` |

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

## Deploying — Cloud Run, via the same CI/CD pipeline as backend/agent

The landing page ships from `landing/Dockerfile` (build with `pnpm`, serve with
nginx) to the Cloud Run service `odin-landing`, by `.github/workflows/ci.yml`'s
`deploy` job running `scripts/gcp-deploy.sh all all` — the same push-to-`main`
pipeline that deploys `odin-backend` and `odin-agent`. See the root
[`README.md`](../README.md#production) and [`docs/gcp-infra.md`](../docs/gcp-infra.md)
for the live topology. `docker-compose.yml`'s `landing` service is a
loopback-bound local preview of the same image, not part of any deploy path.

Confirmed against the live service (`gcloud run services describe odin-landing`):
same image tag and `lastModifier` as the other two services, deployed
`--allow-unauthenticated --port=80 --min-instances=0`, answering directly at
its `*.run.app` URL with no custom domain mapped. An earlier plan considered a
Dokploy origin behind Cloudflare for a custom domain (see `GCP_DEPLOY.md`); it
was never wired up and nothing in GCP reflects it — don't follow it.

`SITE_URL` is the one build input `gcp-deploy.sh` passes as a build arg; only
the link-preview tags read it, and unset they degrade to root-relative URLs
that some scrapers (Twitter in particular) won't follow.

### Why there is no purge step

Media lives in `src/media/` rather than `public/` so Vite hashes it, which means
a re-encode is a different URL. Only `index.html`, the font and the favicon keep
stable names, and none of them are `immutable`. So a deploy needs no cache
purge — if you ever do need one, it is because something stopped being hashed.

## Caching and the CDN

`public/_headers` is the policy, and it is the source of truth for the values.
Cloudflare Pages and Netlify read it directly. `nginx.conf` is the same policy
written for nginx — it is what `Dockerfile` ships, so the two have to stay in
agreement.

⚠ Cloudflare's free plan restricts serving significant volumes of video through
the CDN. The full set is ~2.3 MB of AV1 and a visitor pulls at most ~1.8 MB of
it, which sits well inside normal usage — but if the proof section grows into
many or longer clips, move them to **R2** or **Cloudflare Stream** rather than
serving them from the origin.
