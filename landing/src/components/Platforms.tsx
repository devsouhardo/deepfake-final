import { Reveal } from './Reveal';

function YouTube() {
  return (
    <svg viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <rect x="2" y="7" width="28" height="18" rx="5" stroke="currentColor" strokeWidth="1.8" />
      <path d="M14 12.5l6 3.5-6 3.5z" fill="currentColor" />
    </svg>
  );
}
function TikTok() {
  return (
    <svg viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <path
        d="M18.5 5v13.2a3.8 3.8 0 1 1-3.3-3.77"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
      <path d="M18.5 6.4c.6 2.7 2.6 4.3 5 4.6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}
function XMark() {
  return (
    <svg viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <path d="M8 7l16 18M24 7L8 25" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
    </svg>
  );
}

const PLATFORMS = [
  { name: 'YouTube', Mark: YouTube },
  { name: 'TikTok', Mark: TikTok },
  { name: 'X', Mark: XMark },
];

export function Platforms() {
  return (
    <section className="section platforms" id="platforms">
      <div className="shell platforms__inner">
        <Reveal as="span" className="platforms__label">
          Works where you watch
        </Reveal>
        <Reveal as="ul" className="platforms__list" delay={0.06}>
          {PLATFORMS.map(({ name, Mark }) => (
            <li key={name} className="platforms__item">
              <span className="platforms__mark"><Mark /></span>
              <span className="platforms__name">{name}</span>
            </li>
          ))}
        </Reveal>
        <Reveal as="span" className="platforms__note mono" delay={0.12}>
          more platforms in progress
        </Reveal>
      </div>
    </section>
  );
}
