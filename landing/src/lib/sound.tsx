import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

/* Web Audio sonic feedback, synthesized (no asset files). OFF by default and
   persisted; the AudioContext is created lazily on the first gesture so we
   never autoplay. Tones are tuned to the verdicts: a clean rising fifth for
   Real, a low resolved minor for Deepfake, a suspended two-tone for Not Sure. */

export type SoundCue =
  | 'resolveReal'
  | 'resolveFake'
  | 'resolveUnsure'
  | 'scan'
  | 'tick'
  | 'hover'
  | 'toggle';

type SoundApi = {
  enabled: boolean;
  toggle: () => void;
  play: (cue: SoundCue) => void;
};

const SoundContext = createContext<SoundApi | null>(null);
const STORAGE_KEY = 'veri-sound';

export function SoundProvider({ children }: { children: ReactNode }) {
  const [enabled, setEnabled] = useState(false);
  const ctxRef = useRef<AudioContext | null>(null);
  const masterRef = useRef<GainNode | null>(null);

  useEffect(() => {
    try {
      setEnabled(localStorage.getItem(STORAGE_KEY) === 'on');
    } catch {
      /* storage blocked — stay off */
    }
  }, []);

  const ensureCtx = useCallback(() => {
    if (ctxRef.current) return ctxRef.current;
    const Ctor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!Ctor) return null;
    const ctx = new Ctor();
    const master = ctx.createGain();
    master.gain.value = 0.5;
    master.connect(ctx.destination);
    ctxRef.current = ctx;
    masterRef.current = master;
    return ctx;
  }, []);

  const blip = useCallback(
    (
      ctx: AudioContext,
      opts: {
        freq: number;
        type?: OscillatorType;
        start?: number;
        dur?: number;
        gain?: number;
        glideTo?: number;
        cutoff?: number;
      },
    ) => {
      const master = masterRef.current;
      if (!master) return;
      const t0 = ctx.currentTime + (opts.start ?? 0);
      const dur = opts.dur ?? 0.18;
      const osc = ctx.createOscillator();
      osc.type = opts.type ?? 'sine';
      osc.frequency.setValueAtTime(opts.freq, t0);
      if (opts.glideTo) {
        osc.frequency.exponentialRampToValueAtTime(opts.glideTo, t0 + dur * 0.9);
      }
      const g = ctx.createGain();
      const peak = opts.gain ?? 0.08;
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(peak, t0 + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = opts.cutoff ?? 5200;

      osc.connect(filter);
      filter.connect(g);
      g.connect(master);
      osc.start(t0);
      osc.stop(t0 + dur + 0.04);
    },
    [],
  );

  const render = useCallback(
    (ctx: AudioContext, cue: SoundCue) => {
      switch (cue) {
        case 'resolveReal':
          blip(ctx, { freq: 523.25, type: 'sine', gain: 0.07, dur: 0.16 });
          blip(ctx, { freq: 783.99, type: 'sine', gain: 0.06, dur: 0.34, start: 0.08 });
          break;
        case 'resolveFake':
          blip(ctx, { freq: 196, type: 'sawtooth', gain: 0.05, dur: 0.16, cutoff: 900 });
          blip(ctx, { freq: 146.83, type: 'sawtooth', gain: 0.05, dur: 0.4, start: 0.1, cutoff: 700 });
          break;
        case 'resolveUnsure':
          blip(ctx, { freq: 440, type: 'triangle', gain: 0.05, dur: 0.18 });
          blip(ctx, { freq: 415.3, type: 'triangle', gain: 0.05, dur: 0.3, start: 0.12 });
          break;
        case 'scan':
          blip(ctx, { freq: 320, type: 'sine', gain: 0.03, dur: 0.5, glideTo: 880, cutoff: 2200 });
          break;
        case 'tick':
          blip(ctx, { freq: 2100, type: 'sine', gain: 0.025, dur: 0.04 });
          break;
        case 'hover':
          blip(ctx, { freq: 1500, type: 'sine', gain: 0.015, dur: 0.05 });
          break;
        case 'toggle':
          blip(ctx, { freq: 660, type: 'sine', gain: 0.05, dur: 0.1 });
          blip(ctx, { freq: 990, type: 'sine', gain: 0.045, dur: 0.16, start: 0.06 });
          break;
      }
    },
    [blip],
  );

  const play = useCallback(
    (cue: SoundCue) => {
      if (!enabled) return;
      const ctx = ensureCtx();
      if (!ctx) return;
      if (ctx.state === 'suspended') void ctx.resume();
      render(ctx, cue);
    },
    [enabled, ensureCtx, render],
  );

  const toggle = useCallback(() => {
    setEnabled((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(STORAGE_KEY, next ? 'on' : 'off');
      } catch {
        /* ignore */
      }
      if (next) {
        const ctx = ensureCtx();
        if (ctx) {
          if (ctx.state === 'suspended') void ctx.resume();
          render(ctx, 'toggle');
        }
      }
      return next;
    });
  }, [ensureCtx, render]);

  const api = useMemo<SoundApi>(() => ({ enabled, toggle, play }), [enabled, toggle, play]);

  return <SoundContext.Provider value={api}>{children}</SoundContext.Provider>;
}

export function useSound(): SoundApi {
  const ctx = useContext(SoundContext);
  if (!ctx) {
    // Safe no-op outside the provider (keeps components decoupled / testable).
    return { enabled: false, toggle: () => {}, play: () => {} };
  }
  return ctx;
}
