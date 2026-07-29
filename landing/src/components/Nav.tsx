import { useEffect, useState } from 'react';
import { Logo } from './Logo';
import { ChromeMark } from './Marks';

const LINKS = [
  { href: '#how', label: 'How it works' },
  { href: '#verdicts', label: 'Verdicts' },
  { href: '#proof', label: 'Proof' },
  { href: '#pricing', label: 'Pricing' },
];

export function Nav() {
  const [stuck, setStuck] = useState(false);

  useEffect(() => {
    const onScroll = () => setStuck(window.scrollY > 12);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  return (
    <header className={`nav ${stuck ? 'nav--stuck' : ''}`}>
      <div className="nav__inner shell">
        <a className="nav__brand" href="#top" aria-label="Odin home">
          <Logo />
        </a>
        <nav className="nav__links" aria-label="Sections">
          {LINKS.map((l) => (
            <a className="navlink" key={l.href} href={l.href}>
              {l.label}
            </a>
          ))}
        </nav>
        <a className="btn btn--primary nav__cta" href="#install">
          <ChromeMark className="btn__icon" />
          Add to Chrome
        </a>
      </div>
    </header>
  );
}
