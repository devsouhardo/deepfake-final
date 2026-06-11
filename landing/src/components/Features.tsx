import { Reveal } from './Reveal';
import { ResolveText } from './ResolveText';
import { useInView } from '../lib/useInView';

/* The product surface, on a pearl panel so the page breathes. Varied bento
   tiles (not an identical-card grid) showing what you actually get. */
export function Features() {
  const [titleRef, titleIn] = useInView<HTMLHeadingElement>();

  return (
    <section className="section section--light features" id="features">
      <div className="shell">
        <header className="features__head">
          <span className="kicker">In the extension</span>
          <h2 className="features__title" ref={titleRef}>
            <ResolveText text="One side panel." active={titleIn} />{' '}
            <ResolveText text="Every check in one place." active={titleIn} />
          </h2>
        </header>

        <div className="bento">
          {/* seekbar markers — the headline feature */}
          <Reveal as="article" className="bento__tile bento__tile--wide">
            <div className="tile__text">
              <h3 className="tile__title">Marked on the seekbar</h3>
              <p className="tile__body">
                The verdict is not buried in a menu. Suspect stretches are painted
                straight onto the timeline, so you see which seconds to distrust.
              </p>
            </div>
            <div className="seekmock" aria-hidden="true">
              <div className="seekmock__track">
                {['real','real','real','fake','fake','real','real','unsure','real','real','real','real','fake','real','real','real'].map((v, i) => (
                  <span key={i} className={`seekmock__seg seekmock__seg--${v}`} />
                ))}
                <span className="seekmock__head" />
              </div>
              <div className="seekmock__legend mono">0:00 · 6 s flagged · 4:12</div>
            </div>
          </Reveal>

          {/* side panel mock — tall */}
          <Reveal as="article" className="bento__tile bento__tile--tall" delay={0.05}>
            <div className="panelmock" aria-hidden="true">
              <div className="panelmock__top">
                <span className="panelmock__title mono">Odin</span>
                <span className="panelmock__switch"><span /></span>
              </div>
              <div className="panelmock__row">
                <span className="verdict verdict--fake"><span className="verdict__icon">✕</span>Deepfake</span>
                <span className="panelmock__meta mono">0:42</span>
              </div>
              <div className="panelmock__row">
                <span className="verdict verdict--real"><span className="verdict__icon">✓</span>Real</span>
                <span className="panelmock__meta mono">2:18</span>
              </div>
              <div className="panelmock__row">
                <span className="verdict verdict--unsure"><span className="verdict__icon">?</span>Not Sure</span>
                <span className="panelmock__meta mono">1:05</span>
              </div>
            </div>
            <div className="tile__text">
              <h3 className="tile__title">Scanning, history, account</h3>
              <p className="tile__body">Toggle scanning, scroll past checks, manage your plan, all in the panel.</p>
            </div>
          </Reveal>

          {/* check-first */}
          <Reveal as="article" className="bento__tile" delay={0.08}>
            <span className="tile__stat mono">&lt; 1s</span>
            <h3 className="tile__title">Known clips, instantly</h3>
            <p className="tile__body">If a video was checked before, anywhere, the verdict is already waiting.</p>
          </Reveal>

          {/* live status */}
          <Reveal as="article" className="bento__tile" delay={0.11}>
            <div className="tile__live" aria-hidden="true">
              <span className="tile__live-dot" />
              <span className="mono">Scanning · 48/80</span>
            </div>
            <h3 className="tile__title">Live, as it plays</h3>
            <p className="tile__body">No upload, no waiting room. The status pill ticks while the video runs.</p>
          </Reveal>
        </div>
      </div>
    </section>
  );
}
