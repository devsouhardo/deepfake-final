import { useEffect } from 'react';
import Lenis from 'lenis';

/** Lenis smooth scroll on a plain rAF loop. GSAP used to drive this ticker so
 *  ScrollTrigger stayed in sync; nothing scroll-scrubs any more — the scan is a
 *  CSS timeline — so 150kb of GSAP went with it. Off entirely under
 *  reduced-motion: native scroll, no inertia. */
export function useSmoothScroll(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;

    const lenis = new Lenis({
      duration: 1.05,
      easing: (t) => Math.min(1, 1.001 - Math.pow(2, -10 * t)),
      smoothWheel: true,
      touchMultiplier: 1.6,
    });

    let frame = requestAnimationFrame(function raf(time) {
      lenis.raf(time);
      frame = requestAnimationFrame(raf);
    });

    return () => {
      cancelAnimationFrame(frame);
      lenis.destroy();
    };
  }, [enabled]);
}
