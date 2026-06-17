export function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

export type CheckButtonVideoPhase = 'idle' | 'analyzing' | 'finishing';

const finishListeners = new WeakMap<HTMLVideoElement, () => void>();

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

export function syncCheckButtonVideoPlayback(
  video: HTMLVideoElement,
  phase: CheckButtonVideoPhase
): void {
  const existing = finishListeners.get(video);
  if (existing) {
    video.removeEventListener('ended', existing);
    finishListeners.delete(video);
  }

  if (prefersReducedMotion()) {
    video.loop = false;
    video.pause();
    video.currentTime = 0;
    return;
  }

  if (phase === 'idle') {
    video.loop = false;
    video.pause();
    video.currentTime = 0;
    if (video.poster) {
      video.load();
    }
    return;
  }

  if (phase === 'analyzing') {
    video.loop = true;
    void video.play().catch(() => undefined);
    return;
  }

  video.loop = false;
  const onEnded = () => {
    video.removeEventListener('ended', onEnded);
    finishListeners.delete(video);
    video.pause();
    video.currentTime = 0;
    if (video.poster) {
      video.load();
    }
  };
  finishListeners.set(video, onEnded);
  video.addEventListener('ended', onEnded);

  if (video.ended) {
    onEnded();
    return;
  }

  void video.play().catch(() => undefined);
}
