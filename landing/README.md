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

## Deploying — Dokploy origin behind Cloudflare

The landing page is its own Dokploy application, built from `landing/Dockerfile`.
It is **not** part of the compose stack: the `landing` service in
`docker-compose.yml` is a loopback-bound local preview of the same image, so you
can look at the built site without deploying it.

**Dokploy** → Create Application → Provider *GitHub*, this repo, branch `main`:

| Field | Value |
|---|---|
| Build type | Dockerfile |
| Docker file | `landing/Dockerfile` |
| Build context | `landing` |
| Container port | `80` |
| Domain | your hostname, HTTPS on, Let's Encrypt |
| Build arg | `SITE_URL=https://your-hostname` |

No secrets — everything the page serves is baked into the image at `pnpm build`.
`SITE_URL` is the one build input, and only the link-preview tags read it: they
need absolute URLs, and unset they degrade to root-relative ones that some
scrapers (Twitter in particular) will not follow. Set it and the previews work
everywhere; it is not needed for the page itself to render.

Keep Dokploy's certificate even though Cloudflare terminates TLS at the edge.
Cloudflare's SSL mode must be **Full (strict)**; *Flexible* would make the
Cloudflare→origin hop plaintext, and Dokploy's own HTTPS redirect would then
bounce forever.

**Cloudflare**, once the app answers on its domain:

1. **DNS** → `A`/`CNAME` for the hostname → the Dokploy host, **proxied**
   (orange cloud). Grey cloud means no CDN at all, which is the whole point here.
2. **SSL/TLS** → **Full (strict)**, per above.
3. **Caching → Configuration → Browser Cache TTL** → *Respect Existing Headers*.
   Without this a dashboard default overrides the `immutable` below and the
   entire hashing scheme buys nothing. (A Cache Rule with *Respect origin TTL*
   scoped to the hostname does the same and is easier to keep straight if other
   sites share the account.)
4. **Speed → Optimization → Content → Brotli** on. It does nothing for the clips
   (already compressed) but takes the JS and CSS to ~60 kB and ~6 kB.

Nothing else needs a rule. Cloudflare already caches `.js`, `.css`, `.webp`,
`.mp4` and `.woff2` by extension, and does not cache HTML by default — which is
exactly the split `nginx.conf` asks for.

Two things to leave alone. **Auto Minify** is retired and would in any case only
re-do what Vite did. **Rocket Loader** defers scripts in a way that breaks
hydration timing — the hero clip's start is welded to it.

Do not publish the origin's port on the server. Anything reachable directly by
IP bypasses Cloudflare, and the compose service above is bound to `127.0.0.1`
for that reason; Dokploy's own Traefik reaches the container over the Docker
network, not a published port.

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
