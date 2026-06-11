import { Reveal } from './Reveal';
import { ResolveText } from './ResolveText';
import { useInView } from '../lib/useInView';

const VERDICTS = [
  {
    id: 'real',
    icon: '✓',
    label: 'Real',
    meaning: 'No synthesis signatures across the frames it checked.',
    when: 'Trust it, and the green you see on the timeline.',
  },
  {
    id: 'fake',
    icon: '✕',
    label: 'Deepfake',
    meaning: 'Synthetic manipulation found, with the stretch pinned on the seekbar.',
    when: 'Stop before you share. Look at what was flagged.',
  },
  {
    id: 'unsure',
    icon: '?',
    label: 'Not Sure',
    meaning: 'The signal was too weak to call, often low light or heavy compression.',
    when: 'Treat it as unverified, not as cleared.',
  },
] as const;

export function Verdicts() {
  const [titleRef, titleIn] = useInView<HTMLHeadingElement>();

  return (
    <section className="section verdicts" id="verdicts">
      <div className="shell">
        <header className="verdicts__head">
          <span className="kicker">The verdicts</span>
          <h2 className="verdicts__title" ref={titleRef}>
            <ResolveText text="Three answers." active={titleIn} />{' '}
            <ResolveText text="Including “I’m not sure.”" active={titleIn} />
          </h2>
          <Reveal as="p" className="verdicts__sub" delay={0.05}>
            Most detectors round their doubt up to a confident yes or no, because
            it looks smarter. Odin shows the doubt instead. Knowing a clip is
            unverified is worth more than a guess dressed up as certainty.
          </Reveal>
        </header>

        <div className="verdicts__grid">
          {VERDICTS.map((v, i) => (
            <Reveal as="article" key={v.id} className={`vcard vcard--${v.id}`} delay={i * 0.06}>
              <span className="vcard__chip">
                <span className="vcard__icon" aria-hidden="true">{v.icon}</span>
                {v.label}
              </span>
              <p className="vcard__meaning">{v.meaning}</p>
              <p className="vcard__when mono">{v.when}</p>
            </Reveal>
          ))}
        </div>
      </div>
    </section>
  );
}
