# Chrome Web Store / AMO / Edge listing content

Draft copy for the Developer Dashboard's Store Listing and Privacy Practices tabs. Fields
marked TODO need an owner decision (real email, real domain) before submission — do not
invent values for these.

## Category

Productivity → Tools (alternative: Social & Communication).

## Language

English.

## Short description (≤132 characters, Chrome Web Store limit)

Checks videos on YouTube, TikTok, and X for deepfakes while they play and shows a plain
verdict: Real, Deepfake, or Not Sure.

(This is the manifest `description` in `extension/wxt.config.ts` — kept identical on purpose
so the store listing and the installed extension never say different things.)

## Detailed description

ODIN checks videos for signs of AI manipulation while you watch — no separate upload step,
no separate app.

**What it does**
- Works on YouTube (including Shorts), TikTok, and X.
- Click the ODIN button on a video to check it. Frames and audio are analysed and a verdict
  appears directly on the page: Real, Deepfake, or Not Sure.
- Seekbar markers show which parts of a long video were flagged.
- Your check history is available in the side panel.

**What it needs a plan for**
ODIN requires a paid plan to run checks. A free preview is not currently offered.

**What data it uses**
- While you're signed in, ODIN sends the address and title of videos you open on YouTube,
  TikTok, and X to check whether they've already been analysed.
- When you click Check, the video's frames and audio are uploaded for analysis. Nothing is
  uploaded before that click.
- Your account email and authentication token are used to identify your account and plan.

See the full privacy policy at TODO-PRIVACY-URL for exactly what is collected and why.

## Single purpose statement

Detects synthetic media (deepfakes) in videos on YouTube, TikTok, and X and shows a verdict.

## Permission justifications

(Copied from `extension/README.md` → Publishing, kept in sync with that file.)

- **storage** — persists settings, session state, and per-tab scan state (via
  `browser.storage.session`) across service-worker restarts.
- **activeTab** — reads the current tab's URL so the side panel can report whether the site
  is supported.
- **identity** — Google sign-in via `launchWebAuthFlow` (Supabase Auth).
- **sidePanel** — the extension's entire UI (history, account, settings) lives in the side
  panel, not a popup.
- **host permissions** (`youtube.com`, `tiktok.com`, `x.com`/`twitter.com`, plus the backend
  and Supabase origins) — the three platforms ODIN checks videos on, and the two backend
  services it talks to. No other origins are requested.

## Data collection / privacy practices tab

Declare all four of the following (must match `data_collection_permissions` in
`extension/wxt.config.ts` and the privacy policy page — reviewers cross-check these):

- **Website content** — video frames and audio pulled from the page, sent for analysis only
  after the user clicks Check.
- **Web history** — the URL and title of checked videos.
- **Authentication information** — the sign-in token used to identify the account.
- **Personally identifiable information** — the account email.

Certify: not sold, not used for purposes unrelated to the extension's function, not used for
creditworthiness or lending decisions.

## Assets checklist

Commit alongside this file once produced:

- [ ] `screenshot-1.png` through `screenshot-N.png` — 1280×800 PNG, no transparency. Recommended
      set: a YouTube video with the ODIN badge, the seekbar markers, the side panel history,
      the consent screen (see REVIEWER_NOTES.md — some of these need a signed-in account with
      real check history to look right, which this repo checkout does not have).
- [ ] Small promo tile — 440×280 PNG.
- [ ] Marquee tile (optional) — 1400×560 PNG.
- [ ] Icon — already `extension/public/icons/icon128.png`; confirmed no platform logos
      (YouTube/TikTok/X marks) appear in it or in any tile — those are trademarked and get
      icons rejected.

## Contact fields (TODO — owner must supply)

- Support email: TODO (do not use a personal Gmail; create a role address like
  `support@<your-domain>`).
- Developer/publisher name: TODO (register under a Workspace or shared org account, not a
  personal one — see "Developer account" below).
- Homepage URL: TODO (needs the stable domain from the "Stable URLs" section of issue #133;
  currently a Cloud Run auto-URL, which must not be used for a store submission).
- Privacy policy URL: TODO (same stable-domain dependency; source file is
  `landing/public/privacy.html`).

## Developer account (owner action, not code)

- Chrome Web Store: register under the LedgerCross Google Workspace or a shared org account,
  not a personal Gmail. One-time developer fee, 2-step verification, verified contact email,
  add a second owner.
- Firefox AMO: free, register the same way.
- Edge Partner Center: free, register the same way.

None of this can be done from a coding-agent session — it needs a human to pay, verify
identity, and click through Google/Mozilla/Microsoft's own onboarding.
