import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { useReducedMotion } from '../lib/useReducedMotion';
import { useInView } from '../lib/useInView';
import { useSound } from '../lib/sound';

/* The Scan Viewport — the product's act made visible.
   An abstract subject (no real likeness) sits under chromatic-aberration and
   displacement while a scan line reads it top-to-bottom; as the read completes
   the aberration RESOLVES to clarity and a verdict springs in. Seekbar markers
   light up behind the line. Doubles as the interactive "scan it yourself"
   surface when `interactive` is set. */

type Verdict = 'real' | 'fake' | 'unsure';
type Seg = Verdict;

type Scenario = {
  id: Verdict;
  label: string;
  confidence: number | null;
  segments: Seg[];
  source: string;
  reason: string;
};

const SEG = 20;
const TOTAL_FRAMES = 80;
const SCAN_MS = 3600;
const HOLD_MS = 3000;

const SCENARIOS: Scenario[] = [
  {
    id: 'real',
    label: 'Real',
    confidence: 98,
    segments: Array.from({ length: SEG }, () => 'real'),
    source: 'live scan + global match',
    reason: 'No synthesis artifacts across 80 frames.',
  },
  {
    id: 'fake',
    label: 'Deepfake',
    confidence: 96,
    segments: Array.from({ length: SEG }, (_, i) => (i >= 8 && i <= 13 ? 'fake' : 'real')),
    source: 'face-swap detected',
    reason: 'Synthetic face-swap on a 6-second stretch.',
  },
  {
    id: 'unsure',
    label: 'Not Sure',
    confidence: null,
    segments: Array.from({ length: SEG }, (_, i) => (i % 5 === 0 ? 'unsure' : i % 8 === 0 ? 'fake' : 'real')),
    source: 'low confidence',
    reason: 'Heavy compression, not enough signal to call it.',
  },
];

// abstract jittered head-mesh, deterministic (no real likeness)
type Pt = { x: number; y: number };
function buildMesh() {
  const cols = 6;
  const rows = 8;
  const pts: Pt[] = [];
  let seed = 7;
  const rand = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  for (let r = 0; r <= rows; r++) {
    for (let c = 0; c <= cols; c++) {
      const nx = c / cols;
      const ny = r / rows;
      const headW = Math.sin(ny * Math.PI * 0.92 + 0.18) * 0.5 + 0.12;
      const x = 100 + (nx - 0.5) * (60 + headW * 150);
      const y = 16 + ny * 236;
      pts.push({ x: x + (rand() - 0.5) * 9, y: y + (rand() - 0.5) * 9 });
    }
  }
  const idx = (r: number, c: number) => r * (cols + 1) + c;
  const tris: [Pt, Pt, Pt][] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const a = pts[idx(r, c)];
      const b = pts[idx(r, c + 1)];
      const d = pts[idx(r + 1, c)];
      const e = pts[idx(r + 1, c + 1)];
      tris.push([a, b, d]);
      tris.push([b, e, d]);
    }
  }
  // outer boundary (head + shoulders) traced down the right edge, up the left
  const outline: Pt[] = [];
  for (let r = 0; r <= rows; r++) outline.push(pts[idx(r, cols)]);
  for (let r = rows; r >= 0; r--) outline.push(pts[idx(r, 0)]);
  const silhouette = `M${outline.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join('L')}Z`;
  return { pts, tris, silhouette };
}

function SubjectArt({ mesh }: { mesh: ReturnType<typeof buildMesh> }) {
  return (
    <svg className="sv__chan-art" viewBox="0 0 200 268" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      {/* faint form so the wireframe drapes a subject, not a flat net */}
      <path d={mesh.silhouette} fill="currentColor" fillOpacity="0.1" stroke="currentColor" strokeOpacity="0.4" strokeWidth="0.7" />
      <g className="sv__mesh">
        {mesh.tris.map((tri, i) => (
          <polygon key={i} points={tri.map((p) => `${p.x},${p.y}`).join(' ')} fill="none" stroke="currentColor" strokeWidth="0.5" strokeOpacity="0.7" />
        ))}
      </g>
      <g>
        {mesh.pts.map((p, i) => (
          <circle key={i} cx={p.x} cy={p.y} r="1.1" fill="currentColor" />
        ))}
      </g>
    </svg>
  );
}

export function ScanViewport({ interactive = false }: { interactive?: boolean }) {
  const reduced = useReducedMotion();
  const { play } = useSound();
  const mesh = useMemo(buildMesh, []);
  const [rootRef, inView] = useInView<HTMLDivElement>({ once: false, threshold: 0.12 });
  const raf = useRef<number>();
  const startTs = useRef<number | null>(null);
  const playedResolve = useRef(false);

  const [idx, setIdx] = useState(0);
  const [progress, setProgress] = useState(reduced ? 1 : 0);
  const [phase, setPhase] = useState<'scanning' | 'resolved'>(reduced ? 'resolved' : 'scanning');
  const [auto, setAuto] = useState(!interactive);

  const scenario = SCENARIOS[idx];

  // drive the scan cycle, but only while the viewport is actually on screen
  useEffect(() => {
    if (reduced || !inView) return;
    const loop = (now: number) => {
      if (startTs.current === null) startTs.current = now;
      const el = now - startTs.current;
      if (el < SCAN_MS) {
        const p = el / SCAN_MS;
        setProgress(p);
        setPhase('scanning');
        playedResolve.current = false;
      } else {
        setProgress(1);
        if (phase !== 'resolved') setPhase('resolved');
        if (!playedResolve.current) {
          playedResolve.current = true;
          play(scenario.id === 'real' ? 'resolveReal' : scenario.id === 'fake' ? 'resolveFake' : 'resolveUnsure');
        }
        if (auto && el > SCAN_MS + HOLD_MS) {
          startTs.current = now;
          setIdx((i) => (i + 1) % SCENARIOS.length);
        }
      }
      raf.current = requestAnimationFrame(loop);
    };
    raf.current = requestAnimationFrame(loop);
    return () => {
      if (raf.current) cancelAnimationFrame(raf.current);
    };
  }, [reduced, inView, auto, scenario.id, phase, play]);

  // aberration amount (px) driven onto the DOM each render via CSS var
  useEffect(() => {
    const node = rootRef.current;
    if (!node) return;
    const ab = phase === 'resolved' ? 0 : 1.5 + (1 - progress) * 7;
    node.style.setProperty('--ab', `${ab.toFixed(2)}px`);
    node.style.setProperty('--abv', `${(ab * 0.4).toFixed(2)}px`);
  }, [progress, phase]);

  // if reduced motion is switched on at runtime, settle to the resolved state
  useEffect(() => {
    if (reduced) {
      setProgress(1);
      setPhase('resolved');
    }
  }, [reduced]);

  const runScan = (i: number) => {
    if (reduced) {
      setIdx(i);
      setProgress(1);
      setPhase('resolved');
      return;
    }
    setAuto(false);
    setIdx(i);
    setProgress(0);
    setPhase('scanning');
    startTs.current = null;
    playedResolve.current = false;
    play('scan');
  };

  const scanY = 16 + progress * 236;
  const frame = Math.round(progress * TOTAL_FRAMES);
  const batch = Math.min(4, Math.max(1, Math.ceil(frame / 20)));
  const scanning = phase === 'scanning';
  const revealed = (i: number) => reduced || progress >= (i + 0.5) / SEG;
  const icon = scenario.id === 'real' ? '✓' : scenario.id === 'fake' ? '✕' : '?';

  return (
    <div ref={rootRef} className={`sv sv--${scenario.id} ${scanning ? 'is-scanning' : 'is-resolved'}`}>
      <div className="sv__frame">
        <div className="sv__chrome">
          <span className="sv__dot" />
          <span className="sv__dot" />
          <span className="sv__dot" />
          <span className="sv__url mono">youtube.com/watch</span>
          <span className="sv__brand">
            <span className="sv__brand-dot" /> Odin
          </span>
        </div>

        <div className="sv__stage">
          <div className="sv__bg" />

          {/* chromatic-split subject: three channel copies recombine when resolved */}
          <div className="sv__subject">
            <span className="sv__chan sv__chan--r">
              <SubjectArt mesh={mesh} />
            </span>
            <span className="sv__chan sv__chan--g">
              <SubjectArt mesh={mesh} />
            </span>
            <span className="sv__chan sv__chan--b">
              <SubjectArt mesh={mesh} />
            </span>
          </div>

          {/* analyzed vertices light up behind the scan line */}
          <svg className="sv__lit" viewBox="0 0 200 268" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
            {mesh.pts.map((p, i) => {
              const passed = p.y <= scanY;
              return (
                <circle
                  key={i}
                  cx={p.x}
                  cy={p.y}
                  r={passed && scanning ? 1.8 : 1.15}
                  className={passed ? 'is-lit' : ''}
                />
              );
            })}
          </svg>

          {/* scan line + sweep */}
          {scanning && !reduced && (
            <div className="sv__scan" style={{ top: `${(scanY / 268) * 100}%` }}>
              <span className="sv__scan-line" />
            </div>
          )}

          {/* status pill */}
          <div className="sv__pill">
            {scanning && !reduced ? (
              <>
                <span className="sv__spinner" aria-hidden="true" />
                <span>Scanning</span>
                <span className="mono sv__frames">
                  {String(frame).padStart(2, '0')}
                  <span className="sv__frames-sep">/</span>
                  {TOTAL_FRAMES}
                </span>
              </>
            ) : (
              <AnimatePresence mode="wait">
                <motion.span
                  key={scenario.id}
                  className={`verdict verdict--${scenario.id}`}
                  initial={reduced ? false : { opacity: 0, y: 8, scale: 0.95 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{ type: 'spring', stiffness: 420, damping: 26 }}
                >
                  <span className="verdict__icon" aria-hidden="true">{icon}</span>
                  <span>{scenario.label}</span>
                  {scenario.confidence !== null && <ConfReadout value={scenario.confidence} />}
                </motion.span>
              </AnimatePresence>
            )}
          </div>

          <div className="sv__telemetry mono" aria-hidden="true">
            <span>4&nbsp;fps</span>
            <span className="sv__telemetry-sep">·</span>
            <span>batch {batch}/4</span>
          </div>
        </div>

        {/* seekbar with verdict markers */}
        <div className="sv__seek" role="img" aria-label={`Timeline: ${scenario.label}`}>
          <div className="sv__seek-track">
            {scenario.segments.map((v, i) => (
              <span
                key={i}
                className={`sv__seg sv__seg--${v} ${revealed(i) ? 'is-on' : ''}`}
                style={{ transitionDelay: `${(i % 3) * 18}ms` }}
              />
            ))}
            <span className="sv__playhead" style={{ left: `${progress * 100}%` }} />
          </div>
          <div className="sv__caption mono">
            {phase === 'resolved' ? scenario.reason : scenario.source}
          </div>
        </div>
      </div>

      {interactive && (
        <div className="sv__controls" role="group" aria-label="Try a scan">
          <span className="sv__controls-label mono">Try a scan</span>
          <div className="sv__controls-btns">
            {SCENARIOS.map((s, i) => (
              <button
                key={s.id}
                type="button"
                className={`sv__try sv__try--${s.id} ${i === idx ? 'is-active' : ''}`}
                onClick={() => runScan(i)}
                data-cursor-label="Scan"
              >
                <span className="sv__try-icon" aria-hidden="true">
                  {s.id === 'real' ? '✓' : s.id === 'fake' ? '✕' : '?'}
                </span>
                {s.label}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function ConfReadout({ value }: { value: number }) {
  const [n, setN] = useState(0);
  useEffect(() => {
    let id: number;
    const t0 = performance.now();
    const dur = 720;
    const tick = (now: number) => {
      const p = Math.min((now - t0) / dur, 1);
      setN(Math.round((1 - Math.pow(1 - p, 3)) * value));
      if (p < 1) id = requestAnimationFrame(tick);
    };
    id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
  }, [value]);
  return <span className="verdict__conf mono">{n}%</span>;
}
