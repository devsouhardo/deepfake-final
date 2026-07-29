/** The mark is the mascot reduced to a silhouette: ghost sheet, one lens, a
 *  play triangle inside it. Same idea as the extension's toolbar icon, drawn to
 *  survive 24px. */
export function Logo({ tone = 'light' }: { tone?: 'light' | 'dark' }) {
  const fill = tone === 'dark' ? 'var(--blue-on-dark)' : 'var(--blue)';
  const hole = tone === 'dark' ? 'var(--slab-darker)' : 'var(--paper)';
  return (
    <span className="logo" aria-label="Odin">
      <svg className="logo__mark" width="26" height="29" viewBox="0 0 68 76" aria-hidden="true">
        <path
          d="M34 3C19 3 9 14.8 9 30.8v33.4c0 3.2 3.6 5 6.1 3l3.5-2.6c1.6-1.3 4-1.2 5.5.2l3 2.7c1.6 1.4 4 1.4 5.5 0l3-2.7c1.6-1.4 3.9-1.5 5.5-.2l3.5 2.6c2.5 2 6.1.2 6.1-3V30.8C51 14.8 49 3 34 3Z"
          fill={fill}
        />
        <circle cx="38" cy="30" r="12.5" fill={hole} />
        <path d="M34 23.6 45.6 30 34 36.4z" fill={fill} />
        <ellipse cx="19" cy="31" rx="5" ry="6" fill={hole} opacity="0.55" />
      </svg>
      <span className="logo__word">Odin</span>
    </span>
  );
}
