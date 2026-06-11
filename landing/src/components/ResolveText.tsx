import type { ElementType } from 'react';
import { useReducedMotion } from '../lib/useReducedMotion';

/* The signature motif as type. Two chromatic ghosts (mint / periwinkle) sit
   behind the text and pull apart by `--ab`; when `active` flips on, they slide
   back to zero and fade — text resolving from a deepfake artifact into clarity.
   Pure CSS transition, so it costs nothing. Under reduced motion it is always
   resolved (no glitch shown to someone who opted out). */
export function ResolveText({
  text,
  active,
  as: Tag = 'span',
  className = '',
}: {
  text: string;
  active: boolean;
  as?: ElementType;
  className?: string;
}) {
  const reduced = useReducedMotion();
  const resolved = active || reduced;
  return (
    <Tag className={`resolve ${resolved ? 'is-resolved' : ''} ${className}`} data-text={text}>
      <span className="resolve__face">{text}</span>
    </Tag>
  );
}
