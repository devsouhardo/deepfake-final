import { useEffect, useState } from 'react';
import { Logo } from './Logo';
import { SoundToggle } from './SoundToggle';
import { MagneticButton } from './MagneticButton';

const LINKS = [
  { href: '#how', label: 'How it works' },
  { href: '#demo', label: 'Try it' },
  { href: '#features', label: 'Features' },
  { href: '#verdicts', label: 'Verdicts' },
];

export function Nav() {
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 24);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  return (
    <header className={`nav ${scrolled ? 'is-scrolled' : ''}`}>
      <div className="nav__inner shell">
        <a href="#top" className="nav__logo" aria-label="Odin home">
          <Logo />
        </a>
        <nav className="nav__links" aria-label="Primary">
          {LINKS.map((l) => (
            <a key={l.href} href={l.href} className="nav__link">
              {l.label}
            </a>
          ))}
        </nav>
        <div className="nav__actions">
          <SoundToggle />
          <MagneticButton href="#install" variant="primary" className="nav__cta">
            Add to Chrome
          </MagneticButton>
        </div>
      </div>
    </header>
  );
}
