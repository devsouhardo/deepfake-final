import { useEffect, useRef, useState } from 'react';
import { sources } from '../lib/videoSources';

/** A short looping clip that costs nothing until it is nearly looked at.
 *
 *  Two things keep it off the critical path. `preload="none"` means no video
 *  bytes move until it scrolls in — and the `poster` is withheld too, because a
 *  poster attribute is fetched eagerly and four of these would otherwise race
 *  the hero for bandwidth. Both are armed 200px before the clip is visible, so
 *  it is ready by the time anyone sees it, and playback stops when it leaves.
 *
 *  Under reduced motion it is the poster and nothing else — the video is never
 *  requested at all. */
export function LoopClip({
  src,
  poster,
  alt,
  className = '',
  still = false,
  /** VP9-with-alpha WebM instead of the AV1/H.264 ladder — the mascot needs a
   *  real alpha channel and no browser decodes AV1 alpha. */
  alpha = false,
  width,
  height,
}: {
  /** path without extension or codec suffix, e.g. `/media/proof-x` */
  src: string;
  poster: string;
  alt: string;
  className?: string;
  still?: boolean;
  alpha?: boolean;
  width?: number;
  height?: number;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const [armed, setArmed] = useState(false);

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

  if (still) {
    return (
      <img
        className={className}
        src={poster}
        alt={alt}
        width={width}
        height={height}
        loading="lazy"
        decoding="async"
      />
    );
  }

  return (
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
        <source src={`${src}.webm`} type="video/webm" />
      ) : (
        sources(src).map((s) => <source key={s.src} src={s.src} type={s.type} />)
      )}
    </video>
  );
}
