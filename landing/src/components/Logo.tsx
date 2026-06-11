/** Placeholder mark — the real logo isn't final. Built to be swapped: a single
 *  inline SVG in the brand aqua (#3DF7FF). Reads as a lens reticle that has
 *  locked focus and confirmed — "look through it, see the truth." */
export function Logo({ compact = false }: { compact?: boolean }) {
  return (
    <span className="logo" aria-label="Odin">
      <svg className="logo__mark" width="30" height="30" viewBox="0 0 32 32" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id="logoSpectral" x1="5" y1="4" x2="27" y2="28">
            <stop offset="0" stopColor="#3DF7FF" />
            <stop offset="0.55" stopColor="#7FE9D4" />
            <stop offset="1" stopColor="#9C8CFF" />
          </linearGradient>
        </defs>
        {/* lens ring */}
        <circle cx="16" cy="16" r="12.5" stroke="url(#logoSpectral)" strokeWidth="1.8" />
        {/* focus ticks */}
        <path d="M16 1.5v3.4M16 27.1v3.4M30.5 16h-3.4M4.9 16H1.5" stroke="#3DF7FF" strokeWidth="1.7" strokeLinecap="round" opacity="0.85" />
        {/* confirmed */}
        <path d="M10.6 16.3l3.5 3.5 7-7.4" stroke="url(#logoSpectral)" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      {!compact && (
        <span className="logo__word">
          <span className="logo__word-accent">O</span>din
        </span>
      )}
    </span>
  );
}
