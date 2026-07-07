import { useEffect, useRef } from 'react';
import { syncLoopingVideo } from '../../shared/sync-looping-video';

const LOGO_SRC = browser.runtime.getURL('/icons/odin-ghost.webm');
const LOGO_POSTER = browser.runtime.getURL('/icons/icon128.png');

export function OdinLogo({
  className,
  playing = false
}: {
  className?: string;
  playing?: boolean;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    syncLoopingVideo(video, playing);

    const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    const handleMotionChange = () => syncLoopingVideo(video, playing);
    motionQuery.addEventListener('change', handleMotionChange);
    return () => motionQuery.removeEventListener('change', handleMotionChange);
  }, [playing]);

  return (
    <video
      ref={videoRef}
      className={className}
      src={LOGO_SRC}
      poster={LOGO_POSTER}
      loop
      muted
      playsInline
      disablePictureInPicture
      aria-hidden
    />
  );
}
