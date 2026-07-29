import type { CSSProperties, ReactNode } from 'react';

type Tag = 'div' | 'li' | 'p' | 'section' | 'article' | 'figure' | 'header';

/** Rise-and-fade on entry.
 *
 *  The hidden state lives behind `html.reveals-on`, which only JS adds — so if
 *  the bundle dies, a crawler doesn't run scripts, or the reader asked for
 *  reduced motion, the page ships complete and readable instead of blank. The
 *  animation is an enhancement, never a gate. See `useReveals`.
 */
export function Reveal({
  children,
  as: Tag = 'div',
  delay = 0,
  className = '',
  style,
}: {
  children: ReactNode;
  as?: Tag;
  /** seconds */
  delay?: number;
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <Tag
      className={`reveal ${className}`}
      style={delay ? ({ ...style, '--rd': `${delay}s` } as CSSProperties) : style}
    >
      {children}
    </Tag>
  );
}
