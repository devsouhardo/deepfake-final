import { useEffect, useRef, useState } from 'react';
import { asset, lqipStyle } from '../lib/media';
import { sources } from '../lib/videoSources';

/** A short looping clip that costs nothing until it is nearly looked at.
 *
 *  Three layers, each covering the last as it arrives: the inlined LQIP paints
 *  on first render with zero requests, the WebP poster replaces it, then the
 *  video. Both the video *and* its poster sit behind `preload="none"` until the
 *  clip is 200px from view — a `poster` attribute is fetched eagerly, and four
 *  of these would otherwise race the hero for bandwidth.
 *
 *  Under reduced motion it is the poster and nothing else; the video is never
 *  requested at all. */
export function LoopClip({
  name,
  alt,
  className = '',
  frameClassName,
  still = false,
  /** VP9-with-alpha WebM instead of the AV1/H.264 ladder — the mascot needs a
   *  real alpha channel and no browser decodes AV1 alpha. Also skips the LQIP,
   *  since a blurred blob behind a transparent asset helps nobody. */
  alpha = false,
  width,
  height,
  style,
}: {
  /** base name, e.g. `proof-x` — see `scripts/encode-media.sh` */
  name: string;
  alt: string;
  className?: string;
  frameClassName?: string;
  still?: boolean;
  alpha?: boolean;
  width?: number;
  height?: number;
  style?: React.CSSProperties;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const [armed, setArmed] = useState(false);
  const poster = asset(`${name}-poster.webp`);

  useEffect(() => {
    const v = ref.current;
    if (!v || still) return;
    const io = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) {
          v.pause();
          return;
        }
        setArmed(true);
        void v.play().catch(() => {});
      },
      { rootMargin: '200px 0px', threshold: 0 },
    );
    io.observe(v);
    return () => io.disconnect();
  }, [still]);

  const media = still ? (
    <img
      className={className}
      src={poster}
      alt={alt}
      width={width}
      height={height}
      loading="lazy"
      decoding="async"
    />
  ) : (
    <video
      ref={ref}
      className={className}
      poster={armed ? poster : undefined}
      width={width}
      height={height}
      aria-label={alt}
      loop
      muted
      playsInline
      preload="none"
      disablePictureInPicture
    >
      {alpha ? (
        <source src={asset(`${name}.webm`)} type="video/webm" />
      ) : (
        sources(name).map((s) => <source key={s.src} src={s.src} type={s.type} />)
      )}
    </video>
  );

  if (!frameClassName) return media;

  return (
    <div
      className={frameClassName}
      style={{ ...(alpha ? undefined : lqipStyle(name)), ...style }}
    >
      {media}
    </div>
  );
}
