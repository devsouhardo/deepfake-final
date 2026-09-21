import { useState } from 'react';
import { Ghost } from './Ghost';
import { Logo } from './Logo';
import { Reveal } from './Reveal';
import { LoopClip } from './LoopClip';
import { ChromeMark, CheckMark, CrossMark, QueryMark, YouTubeMark, TikTokMark, XMark } from './Marks';

/* ---------------------------------------------------------------- *
   The problem — type-led, factual, no fear-mongering. Asymmetric so
   it doesn't read as another centred SaaS statement.
 * ---------------------------------------------------------------- */
export function Problem() {
  return (
    <section className="section">
      <div className="shell">
        <Reveal className="slab slab--matte problem">
          <h2 className="problem__head">
            Anyone can <span className="marked">fake a face</span> now.
          </h2>
          <p className="body problem__body">
            The tools are free and the results are convincing. By the time a clip gets checked, it
            has usually already been believed.
          </p>
        </Reveal>
      </div>
    </section>
  );
}

/* ---------------------------------------------------------------- *
   How it works — a sequence, not three identical cards. Each step
   carries a small figure of the thing it actually does.
 * ---------------------------------------------------------------- */
const STEPS = [
  {
    n: '01',
    title: 'It watches with you',
    body: 'Frames leave the tab at 4 per second, in batches of twenty, while the video plays.',
    fig: (
      <div className="fig fig--frames">
        {Array.from({ length: 20 }, (_, i) => (
          <i key={i} style={{ animationDelay: `${i * 0.09}s` }} />
        ))}
      </div>
    ),
  },
  {
    n: '02',
    title: 'It checks what is already known',
    body: 'A shared record answers clips that have been seen before in under a second.',
    fig: (
      <div className="fig fig--db">
        <span />
        <span />
        <span />
        <b />
      </div>
    ),
  },
  {
    n: '03',
    title: 'It marks the exact seconds',
    body: 'Suspect stretches get written into the seekbar, so you can see what it means.',
    fig: (
      <div className="fig fig--seek">
        <i className="fig__mark" />
        <i className="fig__mark" />
      </div>
    ),
  },
];

export function HowItWorks() {
  return (
    <section className="section" id="how">
      <div className="shell">
        <Reveal>
          <h2 className="how__head">No upload. No waiting. No report to read.</h2>
        </Reveal>
        <ol className="how__steps">
          {STEPS.map((s, i) => (
            <Reveal as="li" className="step" key={s.n} delay={i * 0.08}>
              {s.fig}
              <span className="step__n meta tnum">{s.n}</span>
              <h3 className="step__title">{s.title}</h3>
              <p className="body step__body">{s.body}</p>
            </Reveal>
          ))}
        </ol>
      </div>
    </section>
  );
}

/* ---------------------------------------------------------------- *
   Three verdicts — the trust argument, on the dark slab where the
   product's own colours live. "Not Sure" gets equal weight because
   it is the reason to believe the other two.
 * ---------------------------------------------------------------- */
const VERDICTS = [
  {
    key: 'real',
    word: 'Real',
    icon: <CheckMark className="vcard__icon" />,
    body: 'Nothing across the sampled frames came back as generated.',
  },
  {
    key: 'fake',
    word: 'Deepfake',
    icon: <CrossMark className="vcard__icon" />,
    body: 'At least one batch of frames came back as generated — and it says which.',
  },
  {
    key: 'unsure',
    word: 'Not Sure',
    icon: <QueryMark className="vcard__icon" />,
    body: 'Not enough signal to call it. Odin says so out loud instead of guessing.',
  },
] as const;

export function Verdicts() {
  return (
    <section className="slab-dark on-dark" id="verdicts">
      <div className="shell verdicts">
        <Reveal className="verdicts__intro">
          <h2>Three answers. One of them is “Not Sure”.</h2>
          <p className="lead">
            An instrument that never hesitates is not being careful with you. The third answer is
            what makes the other two worth something.
          </p>
        </Reveal>
        <ul className="verdicts__grid">
          {VERDICTS.map((v, i) => (
            <Reveal as="li" key={v.key} className={`vcard vcard--${v.key}`} delay={i * 0.08}>
              {/* SVG rather than the mascot artwork: here the lens has to carry
                  the verdict colour, and only the drawing can be re-tinted. */}
              <Ghost size={62} verdict={v.key} className="vcard__ghost" />
              <p className="vcard__word">
                {v.icon}
                {v.word}
              </p>
              <p className="body vcard__body">{v.body}</p>
            </Reveal>
          ))}
        </ul>
        <Reveal className="verdicts__note meta">
          94.2% agreement with ground truth on our controlled test set. Every verdict pairs a colour
          with a mark and a word.
        </Reveal>
      </div>
    </section>
  );
}

/* ---------------------------------------------------------------- *
   Proof — the same behaviour on three different sites, as recorded.
   Vertical and horizontal captures cannot share one aspect box, so they
   don't: each card declares its own, and the grid's column fractions
   are set to those same ratios so all three still line up.
 * ---------------------------------------------------------------- */
const PROOF = [
  {
    key: 'shorts',
    site: 'YouTube Shorts',
    mark: <YouTubeMark className="pcard__yt" />,
    caption: 'One scroll, two verdicts.',
    ratio: '720 / 792',
    alt: 'Odin marking two clips in a YouTube Shorts feed — one flagged as fake, one as original',
  },
  {
    key: 'tiktok',
    site: 'TikTok',
    mark: <TikTokMark className="pcard__i" />,
    caption: 'Called at 95% confidence.',
    ratio: '640 / 790',
    alt: 'Odin flagging an AI-generated TikTok video as a deepfake at 95% confidence',
  },
  {
    // The mark carries the name here: X's logo *is* the letter X, so setting
    // the two side by side reads as a stutter. The other two keep their names
    // because their marks are glyphs, not words.
    key: 'x',
    site: <span className="sr">X</span>,
    mark: <XMark className="pcard__x" />,
    caption: 'Caught while the thread scrolls.',
    ratio: '880 / 550',
    alt: 'Odin catching a deepfake in a video posted to X',
  },
] as const;

export function Proof({ still }: { still: boolean }) {
  return (
    <section className="section" id="proof">
      <div className="shell">
        <Reveal className="proof__intro">
          <h2>Same answer, wherever you’re scrolling.</h2>
          <p className="lead">
            Shorts, TikTok, X. One extension, and the verdict shows up in the feed you were already
            in.
          </p>
        </Reveal>
        <ul className="proof__grid">
          {PROOF.map((p, i) => (
            <Reveal as="li" key={p.key} className={`pcard pcard--${p.key}`} delay={i * 0.06}>
              <LoopClip
                frameClassName="pcard__frame"
                style={{ aspectRatio: p.ratio }}
                className="pcard__clip"
                name={`proof-${p.key}`}
                alt={p.alt}
                still={still}
              />
              <p className="pcard__meta">
                <span className="pcard__site">
                  {p.mark}
                  {p.site}
                </span>
                <span className="meta">{p.caption}</span>
              </p>
            </Reveal>
          ))}
        </ul>
      </div>
    </section>
  );
}

/* ---------------------------------------------------------------- *
   Provenance — the re-checkability claim, stated plainly. No crypto
   vocabulary, no hexagons, no gold.
 * ---------------------------------------------------------------- */
export function Provenance() {
  return (
    <section className="section" id="provenance">
      <div className="shell prov">
        <Reveal className="prov__text">
          <h2>A verdict you can go back and check.</h2>
          <p className="body">
            Every result is signed and written to a shared record the moment it lands. The same clip
            can be re-checked later — by you, or by somebody who has no reason to take our word for
            it.
          </p>
          <p className="body">
            Nothing about your account, your history, or the page you were on goes into that record.
          </p>
          <p className="body">
            None of it is training data either. What you check is never used to train a model, and
            never sold or passed on to anyone else.
          </p>
        </Reveal>
        <Reveal className="slab slab--matte prov__card" delay={0.1}>
          <div className="record">
            <div className="record__row">
              <span className="meta">Clip</span>
              <span className="tnum">xnY-j43lh_0</span>
            </div>
            <div className="record__row">
              <span className="meta">Checked</span>
              <span className="tnum">2026-07-27 14:02 UTC</span>
            </div>
            <div className="record__row">
              <span className="meta">Signature</span>
              <span className="tnum record__hash">8f3c…d41a</span>
            </div>
            <div className="record__row record__row--verdict">
              <span className="meta">Verdict</span>
              <span className="chip chip--fake">
                <CrossMark className="chip__icon" />
                Deepfake · 95%
              </span>
            </div>
          </div>
        </Reveal>
      </div>
    </section>
  );
}

/* ---------------------------------------------------------------- *
   Pricing.

   Team's figure is not settled yet, and a made-up threshold on a page
   whose whole argument is honesty would be the worst possible place to
   guess — so it still carries `price: null` and renders its
   placeholder. Free and Pro are real: Free is a flat 10 scans to try
   the service, and Pro is one plan, billed monthly or yearly, so its
   price is computed from PRO_PRICE below rather than hardcoded
   per-tier — nothing else on the page has to move.

   Free and Pro are the model the brief records: a limited number of
   free checks, then paid for long videos and the full experience. Team
   is a placeholder shape and still needs confirming.
 * ---------------------------------------------------------------- */
type BillingPeriod = 'monthly' | 'yearly';

const PRO_PRICE: Record<BillingPeriod, { price: string; per: string }> = {
  monthly: { price: '$49', per: '/mo' },
  yearly: { price: '$439', per: '/yr' },
};

// $49 x 12 = $588; $588 - $439 = $149 saved by paying yearly. Computed, not
// guessed — same honesty rule as the rest of this section.
const PRO_YEARLY_SAVINGS = '$149';

function buildTiers(period: BillingPeriod) {
  return [
    {
      key: 'free',
      name: 'Free',
      price: null as string | null,
      per: '',
      placeholder: 'Free to start',
      blurb: '10 free video scans to start and check the service out.',
      features: [
        'Live checks while the video plays',
        'Real, Deepfake, or Not Sure',
        'Suspect seconds marked in the seekbar',
        'YouTube, TikTok, and X',
      ],
      cta: { label: 'Add to Chrome', href: '#install', kind: 'secondary' },
    },
    {
      key: 'pro',
      name: 'Pro',
      price: PRO_PRICE[period].price as string | null,
      per: PRO_PRICE[period].per,
      savings: period === 'yearly' ? PRO_YEARLY_SAVINGS : null,
      placeholder: '',
      blurb: 'For the clips that actually matter.',
      featured: true,
      features: [
        'Everything in Free',
        'Long videos, start to finish',
        'Unlimited checks',
        'Signed records you can re-check',
        'Fresh clips answered first',
      ],
      cta: { label: 'Add to Chrome', href: '#install', kind: 'primary' },
    },
    {
      key: 'team',
      name: 'Team',
      price: null as string | null,
      per: '',
      placeholder: 'Talk to us',
      blurb: 'For newsrooms, moderators, and researchers.',
      features: [
        'Everything in Pro',
        'Shared verdict history',
        'Priority checks',
        'Volume pricing',
      ],
      cta: { label: 'Get in touch', href: 'mailto:hello@odin.app', kind: 'secondary' },
    },
  ] as const;
}

export function Pricing() {
  const [period, setPeriod] = useState<BillingPeriod>('monthly');
  const tiers = buildTiers(period);

  return (
    <section className="band-matte" id="pricing">
      <div className="shell section pricing">
        <Reveal className="pricing__intro">
          <h2>Start free. Pay when it matters.</h2>
          <p className="lead">
            Short clips are free to check. Long videos and unlimited checks are where it costs
            something.
          </p>
        </Reveal>

        <div className="pricing__toggle" role="tablist" aria-label="Billing period">
          <button
            type="button"
            role="tab"
            aria-selected={period === 'monthly'}
            className={`pricing__toggle-opt ${period === 'monthly' ? 'is-active' : ''}`}
            onClick={() => setPeriod('monthly')}
          >
            Monthly
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={period === 'yearly'}
            className={`pricing__toggle-opt ${period === 'yearly' ? 'is-active' : ''}`}
            onClick={() => setPeriod('yearly')}
          >
            Yearly
            <span className="pricing__save">save {PRO_YEARLY_SAVINGS}</span>
          </button>
        </div>

        <ul className="pricing__grid">
          {tiers.map((t, i) => (
            <Reveal
              as="li"
              key={t.key}
              className={`tier ${'featured' in t && t.featured ? 'tier--featured' : ''}`}
              delay={i * 0.07}
            >
              <h3 className="tier__name">{t.name}</h3>
              <p className="tier__price">
                {t.price ? (
                  <>
                    <b className="tnum">{t.price}</b>
                    {t.per && <span className="tier__per meta">{t.per}</span>}
                    {'savings' in t && t.savings && (
                      <span className="pricing__save tier__save">save {t.savings}</span>
                    )}
                  </>
                ) : (
                  <span className="tier__placeholder">{t.placeholder}</span>
                )}
              </p>
              <p className="body tier__blurb">{t.blurb}</p>
              <ul className="tier__list">
                {t.features.map((f) => (
                  <li key={f}>
                    <CheckMark className="tier__tick" />
                    {f}
                  </li>
                ))}
              </ul>
              <a
                className={`btn btn--${t.cta.kind} tier__cta`}
                href={t.cta.href}
                {...(t.cta.href.startsWith('#') ? {} : { rel: 'noreferrer' })}
              >
                {t.cta.kind === 'primary' && <ChromeMark className="btn__icon" />}
                {t.cta.label}
              </a>
            </Reveal>
          ))}
        </ul>
        <Reveal className="pricing__note meta">
          Team figures land at launch. Whatever the pricing turns out to be, it will be printed
          here in plain words rather than buried in a footnote.
        </Reveal>
      </div>
    </section>
  );
}

/* ---------------------------------------------------------------- *
   The one drenched moment on the page. The mascot's own artwork gets
   its single outing here — animated, transparent, and the same ghost
   that ships in the extension.
 * ---------------------------------------------------------------- */
export function CallToAction({ still }: { still: boolean }) {
  return (
    <section className="slab-blue" id="install">
      <div className="shell cta">
        <LoopClip className="cta__ghost" name="odin-ghost" alt="" alpha still={still} />
        <h2 className="cta__head">Install it. Watch it work.</h2>
        <a className="btn btn--on-blue cta__btn" href="#install">
          <ChromeMark className="btn__icon" />
          Add to Chrome
        </a>
        <p className="small cta__terms">
          Start free. Long videos and unlimited checks are paid. Chrome and Firefox.
        </p>
      </div>
    </section>
  );
}

export function Footer() {
  return (
    <footer className="footer on-dark">
      <div className="shell footer__inner">
        <div className="footer__brand">
          <Logo />
          <p className="meta footer__line">Know what’s real before you share it.</p>
        </div>
        <nav className="footer__links" aria-label="Footer">
          <a className="tlink" href="#how">
            How it works
          </a>
          <a className="tlink" href="#verdicts">
            Verdicts
          </a>
          <a className="tlink" href="#pricing">
            Pricing
          </a>
          <a className="tlink" href="#provenance">
            Provenance
          </a>
          <a className="tlink" href="#install">
            Install
          </a>
        </nav>
        <ul className="footer__marks" aria-label="Supported sites">
          <li>
            <YouTubeMark className="footer__yt" />
            <span className="sr">YouTube</span>
          </li>
          <li>
            <TikTokMark className="footer__i" />
            <span className="sr">TikTok</span>
          </li>
          <li>
            <XMark className="footer__i" />
            <span className="sr">X</span>
          </li>
        </ul>
      </div>
      <div className="shell footer__base meta">
        <span>© 2026 Odin</span>
        <a href="/privacy.html">Privacy</a>
        <a href="/terms.html">Terms</a>
        <a
          className="footer__by"
          href="https://www.ledgercross.com/"
          target="_blank"
          rel="noreferrer"
        >
          A product of LedgerCross
        </a>
      </div>
    </footer>
  );
}
