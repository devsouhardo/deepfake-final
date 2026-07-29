import lqipData from '../media/lqip.json';

/**
 *  Every clip and poster, by filename, resolved to its built URL.
 *
 *  The media lives under `src/media/` rather than `public/` for one reason:
 *  Vite content-hashes anything it processes, so the built filenames change
 *  whenever the bytes do. That is what makes `Cache-Control: immutable` on the
 *  CDN correct rather than a bet — there is no cache to purge on deploy, because
 *  a re-encode is a different URL. Files in `public/` are copied verbatim and
 *  would need purging by hand.
 *
 *  `scripts/encode-media.sh` writes into that directory. Both are generated
 *  output; edit the script, not the files.
 */
const FILES = import.meta.glob('../media/*.{mp4,webm,webp}', {
  query: '?url',
  import: 'default',
  eager: true,
}) as Record<string, string>;

const byName: Record<string, string> = Object.fromEntries(
  Object.entries(FILES).map(([path, url]) => [path.split('/').pop() as string, url]),
);

/** `demo-real-av1.mp4` → `/assets/demo-real-av1-a1b2c3d4.mp4` */
export function asset(filename: string): string {
  const url = byName[filename];
  if (!url) {
    // A typo here would ship a silently broken <source>, which fails invisibly:
    // the browser just moves to the next one, or plays nothing at all.
    throw new Error(`unknown media asset: ${filename} — run scripts/encode-media.sh?`);
  }
  return url;
}

/**
 *  Base64 WebP placeholders, 24px wide, ~250-400 bytes each.
 *
 *  Inlined in the bundle so a frame paints on the very first render with zero
 *  requests — the poster and then the video cover it as they arrive. Scaled up
 *  to full width, the browser's own bilinear filtering does the blurring, so no
 *  CSS filter and no second element are needed.
 */
export const lqip: Record<string, string> = lqipData;

/** Ready-to-spread style for a media frame: its placeholder, cover-fitted. */
export function lqipStyle(name: string) {
  const uri = lqip[name];
  return uri
    ? { backgroundImage: `url(${uri})`, backgroundSize: 'cover', backgroundPosition: 'center' }
    : undefined;
}
