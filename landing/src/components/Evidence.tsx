import { Reveal } from './Reveal';
import { ResolveText } from './ResolveText';
import { useInView } from '../lib/useInView';

function GlyphAI() {
  return (
    <svg viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <circle cx="8" cy="9" r="2.4" stroke="currentColor" strokeWidth="1.6" />
      <circle cx="24" cy="7" r="2.4" stroke="currentColor" strokeWidth="1.6" />
      <circle cx="16" cy="18" r="2.4" stroke="currentColor" strokeWidth="1.6" />
      <circle cx="9" cy="25" r="2.4" stroke="currentColor" strokeWidth="1.6" />
      <circle cx="25" cy="24" r="2.4" stroke="currentColor" strokeWidth="1.6" />
      <path d="M10 10.5l4.5 6M21.8 8.6l-4 7.6M14.4 19.6L11 23M18 19.4l5.4 3.4" stroke="currentColor" strokeWidth="1.3" opacity="0.55" />
    </svg>
  );
}
function GlyphDB() {
  return (
    <svg viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <ellipse cx="16" cy="8" rx="9" ry="3.4" stroke="currentColor" strokeWidth="1.6" />
      <path d="M7 8v7c0 1.9 4 3.4 9 3.4s9-1.5 9-3.4V8" stroke="currentColor" strokeWidth="1.6" />
      <path d="M7 15v7c0 1.9 4 3.4 9 3.4s9-1.5 9-3.4v-7" stroke="currentColor" strokeWidth="1.6" />
    </svg>
  );
}
function GlyphChain() {
  return (
    <svg viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <rect x="5" y="11.5" width="13" height="9" rx="4.5" stroke="currentColor" strokeWidth="1.6" />
      <rect x="14" y="11.5" width="13" height="9" rx="4.5" stroke="currentColor" strokeWidth="1.6" />
    </svg>
  );
}

const PILLARS = [
  {
    Glyph: GlyphAI,
    title: 'Frame-level analysis',
    body: 'Models trained on the artifacts that synthesis leaves behind make the call, frame by frame, not on a hunch.',
  },
  {
    Glyph: GlyphDB,
    title: 'Shared memory',
    body: 'A global database means a clip checked once is checked for everyone. Results compound instead of starting from zero.',
  },
  {
    Glyph: GlyphChain,
    title: 'A record you can re-check',
    body: 'Each verdict is anchored to a tamper-evident record, so it can be verified again later, not just taken on faith.',
  },
];

export function Evidence() {
  const [titleRef, titleIn] = useInView<HTMLHeadingElement>();

  return (
    <section className="section evidence" id="evidence">
      <div className="shell">
        <header className="evidence__head">
          <span className="kicker">The evidence</span>
          <h2 className="evidence__title" ref={titleRef}>
            <ResolveText text="A verdict you can check," active={titleIn} />{' '}
            <ResolveText text="not just trust." active={titleIn} />
          </h2>
        </header>
        <div className="evidence__grid">
          {PILLARS.map(({ Glyph, title, body }, i) => (
            <Reveal as="article" key={title} className="pillar" delay={i * 0.07}>
              <span className="pillar__glyph" aria-hidden="true"><Glyph /></span>
              <h3 className="pillar__title">{title}</h3>
              <p className="pillar__body">{body}</p>
            </Reveal>
          ))}
        </div>
      </div>
    </section>
  );
}
