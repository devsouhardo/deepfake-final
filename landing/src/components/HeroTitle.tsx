import { Fragment, useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { useReducedMotion } from '../lib/useReducedMotion';

const ease = [0.16, 1, 0.3, 1] as const;
const RADIUS = 134; // px of cursor influence

type Line = { text: string; accent?: boolean };

/* The hero title as a living optical field. Each letter carries chromatic
   ghosts and reacts to the cursor — lifting, repelling, splitting, and igniting
   toward aqua by proximity, then settling as the pointer moves on. The reaction
   is written straight to per-letter CSS vars on pointermove (no React re-render,
   transforms stay composited). Disabled under reduced motion. */
export function HeroTitle({ lines, revealed }: { lines: Line[]; revealed: boolean }) {
  const reduced = useReducedMotion();
  const ref = useRef<HTMLHeadingElement>(null);
  const chars = useRef<{ el: HTMLElement; cx: number; cy: number }[]>([]);
  // once the rise-in finishes, unclip the lines so the hover lift isn't masked
  const [settled, setSettled] = useState(reduced);

  // cache each letter's centre relative to the title box
  useEffect(() => {
    if (reduced) return;
    const root = ref.current;
    if (!root) return;
    const measure = () => {
      const box = root.getBoundingClientRect();
      chars.current = Array.from(root.querySelectorAll<HTMLElement>('.ht__char')).map((el) => {
        const r = el.getBoundingClientRect();
        return { el, cx: r.left + r.width / 2 - box.left, cy: r.top + r.height / 2 - box.top };
      });
    };
    measure();
    // the lines slide in, so positions are only final once settled; re-measure
    // then (and on font swap / resize) so the cursor maps to the right letters
    const t = window.setTimeout(measure, 650);
    window.addEventListener('resize', measure);
    document.fonts?.ready.then(measure).catch(() => {});
    return () => {
      window.removeEventListener('resize', measure);
      clearTimeout(t);
    };
  }, [reduced, lines, settled]);

  // drive the per-letter reaction
  useEffect(() => {
    if (reduced) return;
    const root = ref.current;
    if (!root) return;
    const onMove = (e: PointerEvent) => {
      const box = root.getBoundingClientRect();
      const mx = e.clientX - box.left;
      const my = e.clientY - box.top;
      for (const c of chars.current) {
        const dx = c.cx - mx;
        const dy = c.cy - my;
        const d = Math.hypot(dx, dy) || 1;
        const raw = Math.max(0, 1 - d / RADIUS);
        const p = raw * raw * (3 - 2 * raw); // smoothstep
        const s = c.el.style;
        s.setProperty('--p', p.toFixed(3));
        s.setProperty('--px', (dx / d).toFixed(3));
        s.setProperty('--py', (dy / d).toFixed(3));
      }
    };
    const onLeave = () => {
      for (const c of chars.current) c.el.style.setProperty('--p', '0');
    };
    root.addEventListener('pointermove', onMove);
    root.addEventListener('pointerleave', onLeave);
    return () => {
      root.removeEventListener('pointermove', onMove);
      root.removeEventListener('pointerleave', onLeave);
    };
  }, [reduced]);

  useEffect(() => {
    if (!revealed) return;
    const t = window.setTimeout(() => setSettled(true), reduced ? 0 : 1450);
    return () => clearTimeout(t);
  }, [revealed, reduced]);

  const hidden = reduced ? { y: 0 } : { y: '112%' };

  return (
    <h1 className={`hero__title ht ${settled ? 'is-settled' : ''}`} ref={ref}>
      {lines.map((line, li) => (
        <span className="hero__line" key={li}>
          <motion.span
            className={`hero__line-inner ht__line ${line.accent ? 'hero__title-accent' : ''}`}
            initial={hidden}
            animate={revealed ? { y: 0 } : hidden}
            transition={{ duration: 1, ease, delay: 0.15 + li * 0.13 }}
          >
            {splitLine(line.text)}
          </motion.span>
        </span>
      ))}
    </h1>
  );
}

function splitLine(text: string) {
  return text.split(' ').map((word, wi) => (
    <Fragment key={wi}>
      {wi > 0 ? ' ' : null}
      <span className="ht__word">
        {[...word].map((ch, ci) => (
          <span className="ht__char" data-char={ch} key={ci}>
            <span className="ht__char-face">{ch}</span>
          </span>
        ))}
      </span>
    </Fragment>
  ));
}
