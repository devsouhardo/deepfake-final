import { useEffect } from 'react';

/** One observer for every `.reveal` on the page.
 *
 *  The class that *hides* them is added here, at runtime, and only when motion
 *  is wanted. Nothing is hidden by the stylesheet alone, so a dead bundle or a
 *  no-JS crawler still gets the whole page.
 */
export function useReveals(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    const root = document.documentElement;
    root.classList.add('reveals-on');

    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          e.target.classList.add('is-in');
          io.unobserve(e.target);
        }
      },
      { rootMargin: '0px 0px -8% 0px' },
    );
    for (const el of document.querySelectorAll('.reveal')) io.observe(el);

    return () => {
      io.disconnect();
      root.classList.remove('reveals-on');
    };
  }, [enabled]);
}
