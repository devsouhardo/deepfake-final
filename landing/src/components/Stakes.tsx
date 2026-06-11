import { Reveal } from './Reveal';
import { ResolveText } from './ResolveText';
import { useInView } from '../lib/useInView';

const CATCHES = [
  { label: 'Face-swaps', sub: 'one identity pasted onto another' },
  { label: 'Lip-sync & reenactment', sub: 'a real face made to say new things' },
  { label: 'Fully synthetic clips', sub: 'people who never stood in front of a camera' },
  { label: 'Cloned voices', sub: 'a familiar voice, generated from scratch' },
];

export function Stakes() {
  const [titleRef, titleIn] = useInView<HTMLHeadingElement>();

  return (
    <section className="section stakes" id="problem">
      <div className="shell stakes__inner">
        <div className="stakes__copy">
          <span className="kicker">The problem</span>
          <h2 className="stakes__title" ref={titleRef}>
            <ResolveText text="You can't spot" active={titleIn} />{' '}
            <ResolveText text="the seams anymore." active={titleIn} />
          </h2>
          <Reveal as="div" delay={0.05}>
            <p className="stakes__lead">
              Face-swaps and voice clones now clear the bar your intuition used to
              rely on. By the time something feels off, you have usually already
              believed it, or passed it on. Odin puts the check back into the
              moment you are watching, before you react.
            </p>
          </Reveal>
        </div>

        <Reveal as="div" delay={0.1} className="stakes__panel">
          <span className="stakes__panel-label mono">Built to catch</span>
          <ul className="stakes__list">
            {CATCHES.map((c) => (
              <li key={c.label} className="stakes__item">
                <span className="stakes__item-mark" aria-hidden="true" />
                <span className="stakes__item-text">
                  <span className="stakes__item-label">{c.label}</span>
                  <span className="stakes__item-sub">{c.sub}</span>
                </span>
                <span className="stakes__item-tick mono" aria-hidden="true">detectable</span>
              </li>
            ))}
          </ul>
        </Reveal>
      </div>
    </section>
  );
}
