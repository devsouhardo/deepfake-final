import { useEffect, useRef, useState } from 'react';
import { YouTubeMark, CheckMark, CrossMark } from './Marks';
import { Ghost } from './Ghost';
import { sources } from '../lib/videoSources';
import { asset, lqipStyle } from '../lib/media';

/**
 *  The hero: two real recordings of the extension working, in a browser frame.
 *
 *  Both clips are the whole demonstration — YouTube playing, the ODIN panel
 *  reviewing frames, the voice pill, the seekbar markers, and the verdict
 *  landing at the end. Only the macOS titlebar, tab strip and URL bar were
 *  cropped away, because the frame around them is rebuilt here as live DOM: the
 *  tab title, the URL and the toolbar badge are real text that stays sharp and
 *  changes with the clip.
 *
 *  The clips are sequenced in JS rather than by a CSS timeline. Each one plays
 *  start to finish and then hands over, so a viewer always joins a
 *  demonstration at its beginning, and the caption's verdict is welded to the
 *  frames that earned it instead of drifting off them.
 */

const CLIPS = [
  {
    key: 'real',
    name: 'demo-real',
    title: 'Me at the zoo',
    url: 'youtube.com/watch?v=jNQXAC9IVRw',
    /** seconds into the clip when the panel returns its verdict */
    verdictAt: 9.35,
    verdict: 'real',
    word: 'Real',
    confidence: '85% confidence',
    label: 'Odin checking a genuine YouTube upload, which comes back Authentic',
  },
  {
    key: 'fake',
    name: 'demo-fake',
    title: 'Will Smith eating Spaghetti 2026 AI',
    url: 'youtube.com/watch?v=xnY-j43lh_0',
    verdictAt: 7.8,
    verdict: 'fake',
    word: 'Deepfake',
    confidence: '95% confidence',
    label: 'Odin catching an AI-generated YouTube video while it plays',
  },
] as const;

export function BrowserScene({ still = false }: { still?: boolean }) {
  const root = useRef<HTMLDivElement>(null);
  const vids = useRef<(HTMLVideoElement | null)[]>([null, null]);
  // Under reduced motion the scene rests on the caught fake — a finished state,
  // not a paused one.
  const [active, setActive] = useState(still ? 1 : 0);
  const [landed, setLanded] = useState(still);
  // The second clip's poster is withheld too — a `poster` attribute is fetched
  // eagerly, and 62kB of a frame nobody can see yet is 62kB the first clip wants.
  const [warm, setWarm] = useState(still);
  const clip = CLIPS[active];

  useEffect(() => {
    if (still) return;
    const v = vids.current[active];
    const el = root.current;
    if (!v || !el) return;

    const other = vids.current[1 - active];
    other?.pause();
    v.currentTime = 0;
    setLanded(false);

    const at = CLIPS[active].verdictAt;
    let warmed = false;
    const onTime = () => {
      const done = v.currentTime >= at;
      setLanded((prev) => (prev === done ? prev : done));

      // First paint pays for one clip, not two: the other sits at
      // `preload="none"` until this one is half over, which is minutes of
      // warning before it is needed.
      if (!warmed && other && v.duration && v.currentTime > v.duration * 0.5) {
        warmed = true;
        setWarm(true);
        other.load();
      }
    };
    const onEnd = () => setActive((a) => 1 - a);
    v.addEventListener('timeupdate', onTime);
    v.addEventListener('ended', onEnd);

    // Nobody looking? Stop decoding. Fires immediately, which is what starts it.
    const io = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) void v.play().catch(() => {});
        else v.pause();
      },
      { threshold: 0.01 },
    );
    io.observe(el);

    return () => {
      v.removeEventListener('timeupdate', onTime);
      v.removeEventListener('ended', onEnd);
      io.disconnect();
    };
  }, [active, still]);

  return (
    <div className="scene" ref={root} data-state={landed ? clip.verdict : 'checking'}>
      <div className="browser">
        {/* ---- browser chrome, rebuilt so its text stays sharp ---- */}
        <div className="browser__bar">
          <span className="lights" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          <div className="tab" aria-hidden="true">
            <YouTubeMark className="tab__fav" />
            <span className="tab__title">{clip.title}</span>
            <span className="tab__x">
              <svg viewBox="0 0 10 10">
                <path d="M2 2l6 6M8 2l-6 6" fill="none" stroke="currentColor" strokeWidth="1.4" />
              </svg>
            </span>
          </div>
          <div className="omni" aria-hidden="true">
            <svg className="omni__lock" viewBox="0 0 12 14">
              <path
                d="M3 6V4.2a3 3 0 0 1 6 0V6"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.3"
              />
              <rect x="1.6" y="6" width="8.8" height="7" rx="1.6" fill="currentColor" />
            </svg>
            <span className="omni__url">{clip.url}</span>
          </div>
          <span className="extbtn" aria-hidden="true">
            <Ghost size={19} className="extbtn__ghost" />
            <i className="extbtn__badge" />
          </span>
        </div>

        {/* ---- the recording ---- */}
        <div className="stage" style={lqipStyle(CLIPS[active].name)}>
          {CLIPS.map((c, i) =>
            still ? (
              // the landed verdict, not the opening frame — a finished state
              <img
                key={c.key}
                className={`shot ${i === active ? 'is-on' : ''}`}
                src={asset(`${c.name}-still.webp`)}
                alt={c.label}
                width={1400}
                height={788}
                decoding="async"
              />
            ) : (
              <video
                key={c.key}
                ref={(el) => {
                  vids.current[i] = el;
                }}
                className={`shot ${i === active ? 'is-on' : ''}`}
                /* the trim's first frame, so starting playback is not a jump */
                poster={i === 0 || warm ? asset(`${c.name}-poster.webp`) : undefined}
                width={1400}
                height={788}
                aria-label={c.label}
                muted
                playsInline
                /* even the first clip: `auto` makes it race the CSS, font and
                   bundle for the critical path, and the poster is already
                   holding the frame. The observer starts it the moment React
                   hydrates, which is imperceptibly later and a much faster FCP. */
                preload="none"
                disablePictureInPicture
              >
                {sources(c.name).map((s) => (
                  <source key={s.src} src={s.src} type={s.type} />
                ))}
              </video>
            ),
          )}
        </div>
      </div>

      {/* The panel in the recording says all of this in 9px type. This is the
          same answer, legible from across the room. */}
      <p className="callout" aria-hidden="true">
        {landed ? (
          <>
            <span className="callout__mark">
              {clip.verdict === 'real' ? (
                <CheckMark className="callout__icon" />
              ) : (
                <CrossMark className="callout__icon" />
              )}
            </span>
            <b>{clip.word}</b>
            <span className="callout__conf tnum">{clip.confidence}</span>
          </>
        ) : (
          <>
            <span className="callout__mark">
              <i className="callout__dot" />
            </span>
            <b>Checking this video</b>
            <span className="callout__conf tnum">4 fps</span>
          </>
        )}
      </p>
    </div>
  );
}
