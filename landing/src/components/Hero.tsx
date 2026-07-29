import { BrowserScene } from './BrowserScene';
import { ChromeMark, YouTubeMark, TikTokMark, XMark } from './Marks';

export function Hero({ still }: { still: boolean }) {
  return (
    <>
      <section className="hero" id="top">
        <div className="hero__inner shell">
          <h1 className="display hero__title">Trust your eyes again.</h1>
          <p className="lead hero__lead">
            Odin watches the video while it plays and tells you plainly: Real, Deepfake, or Not Sure.
          </p>
          <div className="hero__actions">
            <a className="btn btn--on-blue" href="#install">
              <ChromeMark className="btn__icon" />
              Add to Chrome
            </a>
            <a className="btn btn--ghost-on-blue" href="#how">
              See how it works
            </a>
          </div>
          <p className="small hero__terms">Start free. Long videos and unlimited checks are paid.</p>

          <BrowserScene still={still} />
        </div>
      </section>

      {/* Carries the last of the hero gradient down to the page ground. */}
      <div className="strip-band">
        <div className="strip shell">
          <span className="strip__label small">Works where you already watch</span>
          <ul className="strip__marks">
            <li>
              <YouTubeMark className="strip__yt" />
              YouTube
            </li>
            <li>
              <TikTokMark className="strip__i" />
              TikTok
            </li>
            <li>
              <XMark className="strip__i" />X
            </li>
          </ul>
        </div>
      </div>
    </>
  );
}
