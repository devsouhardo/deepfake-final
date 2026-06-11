import { motion } from 'framer-motion';
import { ScanViewport } from './ScanViewport';
import { MagneticButton } from './MagneticButton';
import { HeroTitle } from './HeroTitle';
import { useReducedMotion } from '../lib/useReducedMotion';

const HERO_LINES = [
  { text: 'Real, or a deepfake?' },
  { text: 'Know before you share.', accent: true },
];

const ease = [0.16, 1, 0.3, 1] as const;

export function Hero({ revealed }: { revealed: boolean }) {
  const reduced = useReducedMotion();
  const on = revealed || reduced;

  const rise = {
    hidden: { opacity: 0, y: 22 },
    show: (i: number) => ({
      opacity: 1,
      y: 0,
      transition: { duration: 0.8, ease, delay: 0.1 + i * 0.08 },
    }),
  };
  return (
    <section className="hero" id="top">
      <div className="hero__inner shell">
        <div className="hero__copy">
          <motion.span
            className="kicker"
            variants={rise}
            custom={0}
            initial="hidden"
            animate={on ? 'show' : 'hidden'}
          >
            Deepfake detection, while you watch
          </motion.span>

          <HeroTitle lines={HERO_LINES} revealed={on} />

          <motion.p
            className="hero__sub"
            variants={rise}
            custom={3}
            initial="hidden"
            animate={on ? 'show' : 'hidden'}
          >
            Odin watches videos on YouTube, TikTok, and X as you do, frame by
            frame, and tells you plainly: Real, Deepfake, or Not Sure.
          </motion.p>

          <motion.div
            className="hero__actions"
            variants={rise}
            custom={4}
            initial="hidden"
            animate={on ? 'show' : 'hidden'}
          >
            <MagneticButton href="#install" variant="primary">
              Add to Chrome
            </MagneticButton>
            <a href="#demo" className="hero__secondary" data-cursor="focus">
              Watch it work
              <span aria-hidden="true" className="hero__secondary-arrow">↓</span>
            </a>
          </motion.div>

          <motion.p
            className="hero__note mono"
            variants={rise}
            custom={4.6}
            initial="hidden"
            animate={on ? 'show' : 'hidden'}
          >
            Free to add · works on YouTube, TikTok, and X
          </motion.p>

          <motion.dl
            className="hero__stats"
            variants={rise}
            custom={5}
            initial="hidden"
            animate={on ? 'show' : 'hidden'}
          >
            <div>
              <dt className="mono">4 fps</dt>
              <dd>checked live, as it plays</dd>
            </div>
            <div>
              <dt className="mono">&lt; 1 s</dt>
              <dd>verdict on known clips</dd>
            </div>
            <div>
              <dt className="mono">3</dt>
              <dd>platforms covered</dd>
            </div>
          </motion.dl>
        </div>

        <motion.div
          className="hero__demo"
          initial={{ opacity: 0, y: 36 }}
          animate={on ? { opacity: 1, y: 0 } : { opacity: 0, y: 36 }}
          transition={{ duration: 1.05, ease, delay: 0.32 }}
        >
          <ScanViewport />
        </motion.div>
      </div>

      <div className="hero__scrollcue" aria-hidden="true">
        <span className="mono">scroll</span>
        <span className="hero__scrollcue-line" />
      </div>
    </section>
  );
}
