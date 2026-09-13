# Notes for reviewers (Chrome Web Store / AMO / Edge)

Paste this (or a summary of it) into the Developer Dashboard's "Notes for reviewers" field,
after filling in the TODOs.

## Test account

- Email: TODO (create a dedicated reviewer account, e.g. `cws-reviewer@<your-domain>` — do
  not reuse a real user's account)
- Password: TODO (store the actual password in the dashboard field itself, not in this
  committed file)
- Plan: TODO — give this account a non-expiring paid plan on the **production** backend so a
  reviewer can complete a real check without hitting a billing wall. (Frame/audio uploads
  cost real backend resources per check — see `backend/src/deepfake_backend/account_gates.py`
  for the plan-gating logic this account needs to bypass.)

## How to test

1. Install the extension from the uploaded zip (not a dev build).
2. Open the side panel. You'll see a one-time consent screen (added for #132) before sign-in:
   it explains that ODIN sends the URL/title of videos you open while signed in, and uploads
   frames/audio only when you click Check. Click "Agree and continue".
3. Sign in with the test account above (Google or email/password, both work).
4. Open a video on YouTube, YouTube Shorts, TikTok, or X (any public video works).
5. Click the ODIN button that appears on the video. A verdict (Real / Deepfake / Not Sure)
   appears on the page within a few seconds, with seekbar markers showing which segments were
   flagged.
6. Open the side panel's history tab to see the check you just ran.

## Important behavior to know before reviewing

- **Frame/audio upload is click-gated.** ODIN never uploads video frames or audio until the
  user explicitly clicks the Check button. Before that click, at most a small bounded number
  of frames are held in memory locally (never sent) so the first batch after a click is fast.
- **URL checks happen automatically while signed in** (after the consent screen is accepted).
  This is what looks up whether a video was already analysed, and is the "website content" /
  "web history" data-collection declaration on the Privacy Practices tab.
- **A paid plan is required to run checks.** There is currently no free tier. The reviewer
  account above must have an active plan so the review isn't blocked on a billing screen.
- Supported sites: youtube.com (incl. Shorts), tiktok.com, x.com/twitter.com. Any other page
  shows "not supported here" and does nothing.

## Permissions (why each one is requested)

See `extension/store/LISTING.md` → "Permission justifications" — kept in one place so this
file and the dashboard form can't drift from each other.
