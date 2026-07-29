/** Odin's mascot, authored inline so every part can be a class swap.
 *
 *  The lens is the verdict: blue at rest, verdict colour only while the ghost is
 *  actually reporting a result. That makes the character an instrument readout
 *  rather than a sticker — it appears only where it is *doing* something.
 *
 *  Colour and motion live in the stylesheets, keyed off `.ghost__ring`,
 *  `.ghost__play` and the two mouths, so a reduced-motion render is a colour
 *  rather than a paused animation.
 */
export function Ghost({
  className = '',
  size = 72,
  verdict,
}: {
  className?: string;
  size?: number;
  /** Static lens tint. Omit to let the scene timeline drive it. */
  verdict?: 'real' | 'fake' | 'unsure';
}) {
  return (
    <svg
      className={`ghost ${verdict ? `ghost--${verdict}` : ''} ${className}`}
      width={size}
      height={(size * 76) / 68}
      viewBox="0 0 68 76"
      fill="none"
      aria-hidden="true"
    >
      {/* sheet */}
      <path
        d="M34 4.5C20 4.5 10.5 15.5 10.5 30.5v32.2c0 2.9 3.3 4.6 5.6 2.8l3.2-2.4c1.5-1.2 3.7-1.1 5.1.2l2.8 2.5c1.4 1.3 3.6 1.3 5 0l2.8-2.5c1.4-1.3 3.6-1.4 5.1-.2l3.2 2.4c2.3 1.8 5.6.1 5.6-2.8V30.5C57.5 15.5 48 4.5 34 4.5Z"
        className="ghost__sheet"
        strokeWidth="3.4"
      />
      {/* eyepatch — Odin traded an eye for knowledge; so did the ghost */}
      <ellipse cx="23" cy="31" rx="7.6" ry="8.6" className="ghost__ink" />
      <path d="M12.5 24.5 44 11.5" className="ghost__stroke" strokeWidth="3.2" />
      {/* mouth — smiles on a clean verdict, flattens on a fake */}
      <path
        d="M20.5 45.5c3.4 4.6 9.6 4.6 13 0"
        className="ghost__stroke ghost__mouth ghost__mouth--smile"
        strokeWidth="3.2"
      />
      <path
        d="M21 48h12"
        className="ghost__stroke ghost__mouth ghost__mouth--flat"
        strokeWidth="3.2"
      />
      {/* the magnifier: held up, sweeps while scanning */}
      <g className="ghost__glass">
        <path d="M50 41.5 56.5 51" className="ghost__stroke" strokeWidth="4.4" />
        <circle cx="45.5" cy="30" r="11" className="ghost__sheet ghost__ring" strokeWidth="4" />
        <circle cx="45.5" cy="30" r="7.4" className="ghost__sheet ghost__stroke" strokeWidth="2.4" />
        <path d="M43 26.6 49.4 30l-6.4 3.4z" className="ghost__play" />
      </g>
      {/* hand on the handle */}
      <path
        d="M51.5 52c2.6-1.6 6-.8 7.4 1.8 1.4 2.6.4 5.8-2.2 7.2-2.6 1.4-5.8.4-7.2-2.2"
        className="ghost__sheet ghost__stroke"
        strokeWidth="3"
      />
    </svg>
  );
}
