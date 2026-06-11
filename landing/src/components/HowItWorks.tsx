import { useRef } from 'react';
import { motion, useScroll, useSpring } from 'framer-motion';
import { Reveal } from './Reveal';
import { ResolveText } from './ResolveText';
import { useInView } from '../lib/useInView';
import { useReducedMotion } from '../lib/useReducedMotion';

const STEPS = [
  {
    n: '01',
    title: 'You just watch',
    body: 'Open YouTube, TikTok, or X like always. Odin rides along in the side panel; nothing about how you browse changes.',
    visual: 'watch',
  },
  {
    n: '02',
    title: 'It reads the frames',
    body: 'As the video plays it samples four frames a second, in twenty-frame batches, and looks for the signatures of synthesis.',
    visual: 'frames',
  },
  {
    n: '03',
    title: 'It checks what is known',
    body: 'Every clip is matched against a shared database of past results first, so anything already verified comes back in under a second.',
    visual: 'known',
  },
  {
    n: '04',
    title: 'You get a plain verdict',
    body: 'Real, Deepfake, or Not Sure, with the exact stretch flagged on the seekbar and the confidence behind the call.',
    visual: 'verdict',
  },
] as const;

export function HowItWorks() {
  const reduced = useReducedMotion();
  const [titleRef, titleIn] = useInView<HTMLHeadingElement>();
  const railRef = useRef<HTMLOListElement>(null);
  const { scrollYProgress } = useScroll({
    target: railRef,
    offset: ['start 65%', 'end 60%'],
  });
  const fill = useSpring(scrollYProgress, { stiffness: 120, damping: 30, mass: 0.4 });

  return (
    <section className="section how" id="how">
      <div className="shell">
        <header className="how__head">
          <span className="kicker">How it works</span>
          <h2 className="how__title" ref={titleRef}>
            <ResolveText text="How a verdict happens." active={titleIn} />
          </h2>
          <Reveal as="p" className="how__sub" delay={0.05}>
            One pipeline runs the whole time you watch. You only ever do the first step.
          </Reveal>
        </header>

        <ol className="how__steps" ref={railRef}>
          <span className="how__rail" aria-hidden="true">
            <motion.span
              className="how__rail-fill"
              style={{ scaleY: reduced ? 1 : fill }}
            />
          </span>
          {STEPS.map((s, i) => (
            <Reveal as="li" key={s.n} className="how__step" delay={i * 0.04}>
              <span className="how__step-node" aria-hidden="true">
                <span className="how__step-num mono">{s.n}</span>
              </span>
              <div className="how__step-body">
                <h3 className="how__step-title">{s.title}</h3>
                <p className="how__step-text">{s.body}</p>
              </div>
              <div className={`how__viz how__viz--${s.visual}`} aria-hidden="true">
                <StepVisual kind={s.visual} />
              </div>
            </Reveal>
          ))}
        </ol>
      </div>
    </section>
  );
}

function StepVisual({ kind }: { kind: (typeof STEPS)[number]['visual'] }) {
  if (kind === 'watch') {
    return (
      <div className="viz-watch">
        <span className="viz-watch__play" />
        <span className="viz-watch__bar" />
      </div>
    );
  }
  if (kind === 'frames') {
    return (
      <div className="viz-frames">
        {Array.from({ length: 20 }).map((_, i) => (
          <span key={i} style={{ animationDelay: `${(i % 10) * 70}ms` }} />
        ))}
      </div>
    );
  }
  if (kind === 'known') {
    return (
      <div className="viz-known">
        <span className="viz-known__db" />
        <span className="viz-known__time mono">&lt; 1s</span>
      </div>
    );
  }
  return (
    <div className="viz-verdict">
      <span className="verdict verdict--real">
        <span className="verdict__icon" aria-hidden="true">✓</span>
        <span>Real</span>
        <span className="verdict__conf mono">98%</span>
      </span>
    </div>
  );
}
