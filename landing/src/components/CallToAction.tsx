import { motion } from 'framer-motion';
import { MagneticButton } from './MagneticButton';
import { ResolveText } from './ResolveText';
import { useInView } from '../lib/useInView';
import { useReducedMotion } from '../lib/useReducedMotion';

export function CallToAction() {
  const reduced = useReducedMotion();
  const [ref, inView] = useInView<HTMLDivElement>({ threshold: 0.4 });

  return (
    <section className="section cta" id="install">
      <div className="shell cta__inner" ref={ref}>
        <span className="cta__sweep" aria-hidden="true" />
        <span className="kicker">Free to add</span>
        <h2 className="cta__title">
          <ResolveText text="Know before" active={inView} />{' '}
          <ResolveText text="you share." active={inView} />
        </h2>
        <motion.p
          className="cta__sub"
          initial={reduced ? false : { opacity: 0, y: 16 }}
          animate={inView ? { opacity: 1, y: 0 } : {}}
          transition={{ duration: 0.7, ease: [0.16, 1, 0.3, 1], delay: 0.1 }}
        >
          Add Odin to Chrome and get a straight answer on every clip you watch.
        </motion.p>
        <motion.div
          className="cta__actions"
          initial={reduced ? false : { opacity: 0, y: 16 }}
          animate={inView ? { opacity: 1, y: 0 } : {}}
          transition={{ duration: 0.7, ease: [0.16, 1, 0.3, 1], delay: 0.18 }}
        >
          <MagneticButton href="#install" variant="primary">
            Add to Chrome
          </MagneticButton>
          <span className="cta__fineprint">Runs in a side panel on YouTube, TikTok, and X.</span>
        </motion.div>
      </div>
    </section>
  );
}
