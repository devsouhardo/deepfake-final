import { Logo } from './Logo';

const COLUMNS = [
  {
    title: 'Product',
    links: [
      { label: 'How it works', href: '#how' },
      { label: 'Try it', href: '#demo' },
      { label: 'Verdicts', href: '#verdicts' },
      { label: 'Add to Chrome', href: '#install' },
    ],
  },
  {
    title: 'Company',
    links: [
      { label: 'About', href: '#' },
      { label: 'Privacy', href: '#' },
      { label: 'Contact', href: '#' },
    ],
  },
];

export function Footer() {
  return (
    <footer className="footer">
      <div className="shell footer__inner">
        <div className="footer__brand">
          <Logo />
          <p className="footer__tag">
            Deepfake detection that runs while you watch, and tells you plainly
            what it found.
          </p>
          <div className="footer__legend" aria-hidden="true">
            <span className="verdict verdict--real"><span className="verdict__icon">✓</span>Real</span>
            <span className="verdict verdict--fake"><span className="verdict__icon">✕</span>Deepfake</span>
            <span className="verdict verdict--unsure"><span className="verdict__icon">?</span>Not Sure</span>
          </div>
        </div>

        <nav className="footer__cols" aria-label="Footer">
          {COLUMNS.map((col) => (
            <div key={col.title} className="footer__col">
              <span className="footer__col-title mono">{col.title}</span>
              <ul>
                {col.links.map((l) => (
                  <li key={l.label}>
                    <a href={l.href} className="footer__link">{l.label}</a>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
      </div>

      <div className="shell footer__base">
        <span className="footer__fine">
          Odin is a detection aid, not a guarantee. It can be wrong, which is
          why it shows confidence and says when it is not sure. Use your judgment.
        </span>
        <span className="footer__copy mono">© 2026 Odin</span>
      </div>
    </footer>
  );
}
