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
  button: HTMLButtonElement,
  phase: CheckButtonVideoPhase
): void {
  const video = button.querySelector('video');
  if (!(video instanceof HTMLVideoElement)) {
    return;
  }

  const existing = finishListeners.get(video);
  if (existing) {
    video.removeEventListener('ended', existing);
    finishListeners.delete(video);
  }

  const showPoster = () => {
    button.classList.remove('is-video-active');
    video.loop = false;
    video.pause();
    video.currentTime = 0;
  };

  if (prefersReducedMotion()) {
    showPoster();
    return;
  }

  if (phase === 'idle') {
    showPoster();
    return;
  }

  if (phase === 'analyzing') {
    button.classList.add('is-video-active');
    video.loop = true;
    void video.play().catch(() => undefined);
    return;
  }

  button.classList.add('is-video-active');
  video.loop = false;
  const onEnded = () => {
    video.removeEventListener('ended', onEnded);
    finishListeners.delete(video);
    showPoster();
  };
  finishListeners.set(video, onEnded);
  video.addEventListener('ended', onEnded);

  if (video.ended) {
    onEnded();
    return;
  }

  void video.play().catch(() => undefined);
}
