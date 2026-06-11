import { useEffect, useRef, useState } from 'react';
import { motion, useMotionValue, useSpring } from 'framer-motion';
import { useReducedMotion } from '../lib/useReducedMotion';
import { useSound } from '../lib/sound';

/* A focusing-reticle cursor. Follows the pointer with a light spring and
   tightens into a focus bracket over interactive elements. Fine pointers only:
   on touch / coarse pointers it renders nothing and the system cursor stays. */
export function Cursor() {
  const reduced = useReducedMotion();
  const { play } = useSound();
  const [supported, setSupported] = useState(false);
  const [focused, setFocused] = useState(false);
  const [down, setDown] = useState(false);
  const [label, setLabel] = useState('');
  const lastFocus = useRef(false);

  const x = useMotionValue(-100);
  const y = useMotionValue(-100);
  const sx = useSpring(x, { stiffness: reduced ? 1400 : 520, damping: 40, mass: 0.5 });
  const sy = useSpring(y, { stiffness: reduced ? 1400 : 520, damping: 40, mass: 0.5 });

  useEffect(() => {
    const fine = window.matchMedia('(pointer: fine)').matches;
    if (!fine) return;
    setSupported(true);
    document.documentElement.classList.add('cursor-ready');

    const onMove = (e: PointerEvent) => {
      x.set(e.clientX);
      y.set(e.clientY);
      const el = (e.target as HTMLElement)?.closest?.(
        'a, button, input, label, [data-cursor="focus"]',
      ) as HTMLElement | null;
      const isFocus = !!el;
      if (isFocus !== lastFocus.current) {
        lastFocus.current = isFocus;
        setFocused(isFocus);
        if (isFocus) play('hover');
      }
      setLabel(el?.dataset.cursorLabel ?? '');
    };
    const onDown = () => setDown(true);
    const onUp = () => setDown(false);
    const onLeave = () => {
      x.set(-100);
      y.set(-100);
    };

    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerdown', onDown, { passive: true });
    window.addEventListener('pointerup', onUp, { passive: true });
    document.addEventListener('pointerleave', onLeave);
    return () => {
      document.documentElement.classList.remove('cursor-ready');
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointerup', onUp);
      document.removeEventListener('pointerleave', onLeave);
    };
  }, [x, y, play]);

  if (!supported) return null;

  return (
    <motion.div
      className={`cursor ${focused ? 'is-focus' : ''} ${down ? 'is-down' : ''} ${
        label ? 'has-label' : ''
      }`}
      style={{ x: sx, y: sy }}
      aria-hidden="true"
    >
      <span className="cursor__reticle">
        <span className="cursor__corner cursor__corner--tl" />
        <span className="cursor__corner cursor__corner--tr" />
        <span className="cursor__corner cursor__corner--bl" />
        <span className="cursor__corner cursor__corner--br" />
      </span>
      <span className="cursor__dot" />
      {label && <span className="cursor__label mono">{label}</span>}
    </motion.div>
  );
}
