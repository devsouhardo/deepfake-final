import { useSound } from '../lib/sound';

/** Visible on/off control for the opt-in sonic layer (off by default). */
export function SoundToggle() {
  const { enabled, toggle } = useSound();
  return (
    <button
      type="button"
      className={`sound-toggle ${enabled ? 'is-on' : ''}`}
      onClick={toggle}
      aria-pressed={enabled}
      aria-label={enabled ? 'Turn sound off' : 'Turn sound on'}
      title={enabled ? 'Sound on' : 'Sound off'}
    >
      <span className="sound-toggle__bars" aria-hidden="true">
        <span />
        <span />
        <span />
        <span />
      </span>
      <span className="sound-toggle__label mono">{enabled ? 'SOUND' : 'MUTED'}</span>
    </button>
  );
}
