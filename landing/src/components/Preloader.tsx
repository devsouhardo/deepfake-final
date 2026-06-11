import { useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';

/* Cinematic intro. A scan line reads the wordmark; it resolves from a chromatic
   split to a sharp lock-up, a verdict tick confirms, and the curtain lifts to
   the hero. Skippable (click or key). Never shown under reduced motion — App
   gates that and reveals immediately. */
export function Preloader({ onDone }: { onDone: () => void }) {
  const [stage, setStage] = useState<0 | 1 | 2>(0); // 0 scan, 1 locked, 2 lifting
  const [gone, setGone] = useState(false);
  const finished = useRef(false);

  useEffect(() => {
    document.body.classList.add('is-loading');
    const t1 = window.setTimeout(() => setStage(1), 1100);
    const t2 = window.setTimeout(() => setStage(2), 1750);
    const t3 = window.setTimeout(() => finish(), 2350);
    return () => {
      [t1, t2, t3].forEach(clearTimeout);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const finish = () => {
    if (finished.current) return;
    finished.current = true;
    document.body.classList.remove('is-loading');
    setGone(true);
    onDone();
  };

  const skip = () => {
    setStage(2);
    window.setTimeout(finish, 120);
  };

  return (
    <AnimatePresence>
      {!gone && (
        <motion.div
          className={`preloader stage-${stage}`}
          initial={false}
          exit={{ y: '-101%' }}
          transition={{ duration: 0.85, ease: [0.76, 0, 0.24, 1] }}
          onClick={skip}
          role="button"
          tabIndex={0}
          aria-label="Skip intro"
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ' || e.key === 'Escape') skip();
          }}
        >
          <div className="preloader__center">
            <div className={`preloader__word resolve ${stage >= 1 ? 'is-resolved' : ''}`} data-text="Odin">
              <span className="resolve__face">Odin</span>
            </div>
            <span className="preloader__scan" />
            <motion.span
              className="preloader__tick"
              initial={{ opacity: 0, scale: 0.6 }}
              animate={stage >= 1 ? { opacity: 1, scale: 1 } : {}}
              transition={{ type: 'spring', stiffness: 500, damping: 22 }}
              aria-hidden="true"
            >
              ✓
            </motion.span>
          </div>
          <span className="preloader__hint mono">click to skip</span>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
