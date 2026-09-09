export function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

export function syncLoopingVideo(video: HTMLVideoElement, playing: boolean): void {
  if (!playing || prefersReducedMotion()) {
    video.loop = false;
    video.pause();
    video.currentTime = 0;
    return;
  }

  video.loop = true;
  void video.play().catch(() => undefined);
}
