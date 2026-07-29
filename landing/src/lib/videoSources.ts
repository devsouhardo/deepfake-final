import { asset } from './media';

/** The one source ladder every clip on the page uses.
 *
 *  AV1 first, and it is the only real encode: measured against a lossless
 *  reference of the hero recording, VP9 crf36 gave 1.1MB at SSIM 0.9917 while
 *  AV1 crf44 gave 716kB at SSIM 0.9930 — smaller *and* measurably better, and
 *  indistinguishable on the ODIN panel's 9px type. VP9 is therefore not shipped
 *  at all; H.264 is the single fallback, for Safari without AV1 hardware and old
 *  Android. `scripts/encode-media.sh` is what produces both.
 *
 *  AV1 rides in MP4 rather than WebM because Safari only decodes it there, and
 *  every other AV1-capable browser reads it there too. The declared level (4.0)
 *  is at or above every clip's real level, so a decoder that accepts the string
 *  can decode the file.
 */
export const AV1_MP4 = 'video/mp4; codecs="av01.0.08M.08"';
export const H264_MP4 = 'video/mp4; codecs="avc1.640028"';

/** `demo-real` → the two `<source>` entries, in preference order. */
export function sources(name: string) {
  return [
    { src: asset(`${name}-av1.mp4`), type: AV1_MP4 },
    { src: asset(`${name}-h264.mp4`), type: H264_MP4 },
  ];
}
