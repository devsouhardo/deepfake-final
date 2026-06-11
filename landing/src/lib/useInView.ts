import { useEffect, useRef, useState } from 'react';

/** Fires when the element enters the viewport. `once` (default true) latches it
 *  on, so resolve-on-scroll headings never flip back to a glitched state. */
export function useInView<T extends Element>(
  options: IntersectionObserverInit & { once?: boolean } = {},
) {
  const { once = true, threshold = 0.35, ...rest } = options;
  const ref = useRef<T>(null);
  const [inView, setInView] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setInView(true);
          if (once) io.disconnect();
        } else if (!once) {
          setInView(false);
        }
      },
      { threshold, ...rest },
    );
    io.observe(el);
    return () => io.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return [ref, inView] as const;
}
