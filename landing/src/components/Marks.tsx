type P = { className?: string };

/** Chrome, drawn to the real geometry — three 120° segments with seams at 90°,
 *  210°, 330° and a 10r hole for the blue lens. It sits inside a button, so it
 *  keeps its own colours; everything else here takes currentColor. */
export function ChromeMark({ className }: P) {
  return (
    <svg className={className} viewBox="0 0 48 48" aria-hidden="true">
      <path d="M6.68 14A20 20 0 0 1 41.32 14L32.66 19A10 10 0 0 0 15.34 19Z" fill="#EA4335" />
      <path d="M41.32 14A20 20 0 0 1 24 44L24 34A10 10 0 0 0 32.66 19Z" fill="#34A853" />
      <path d="M24 44A20 20 0 0 1 6.68 14L15.34 19A10 10 0 0 0 24 34Z" fill="#FBBC05" />
      <circle cx="24" cy="24" r="10.6" fill="#fff" />
      <circle cx="24" cy="24" r="8.6" fill="#4285F4" />
    </svg>
  );
}

export function YouTubeMark({ className }: P) {
  return (
    <svg className={className} viewBox="0 0 28 20" aria-hidden="true">
      <rect width="28" height="20" rx="5.4" fill="currentColor" />
      <path d="M11 5.6 19 10l-8 4.4z" fill="var(--yt-glyph, #fff)" />
    </svg>
  );
}

export function TikTokMark({ className }: P) {
  return (
    <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M16.65 2h-3.2v13.2a2.42 2.42 0 1 1-1.73-2.32V9.5a5.77 5.77 0 1 0 4.93 5.7V8.3a6.9 6.9 0 0 0 4.05 1.3V6.34a3.9 3.9 0 0 1-2.9-1.2A4.02 4.02 0 0 1 16.65 2Z"
        fill="currentColor"
      />
    </svg>
  );
}

export function XMark({ className }: P) {
  return (
    <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M18.9 2H22l-7.1 8.1L22.6 22h-6.3l-4.6-6.2L6.3 22H3.2l7.4-8.5L3 2h6.4l4.3 5.8L18.9 2Zm-1.1 18.1h1.7L7.3 3.8H5.5l12.3 16.3Z"
        fill="currentColor"
      />
    </svg>
  );
}

/** Verdict glyphs. Colour alone never carries a verdict — every one of these
 *  ships beside its word. */
export function CheckMark({ className }: P) {
  return (
    <svg className={className} viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="m3.5 8.4 3 3 6-6.8"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function CrossMark({ className }: P) {
  return (
    <svg className={className} viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M4 4l8 8M12 4l-8 8"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function QueryMark({ className }: P) {
  return (
    <svg className={className} viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M5.4 5.6a2.7 2.7 0 1 1 3.9 2.4c-.8.5-1.3 1-1.3 1.9"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <circle cx="8" cy="12.6" r="1.1" fill="currentColor" />
    </svg>
  );
}
