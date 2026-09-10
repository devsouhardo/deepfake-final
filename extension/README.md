# ODIN Browser Extension

Manifest V3 browser extension (Chrome + Firefox) — TypeScript + [WXT](https://wxt.dev). The extension is the sole user-facing product surface: auth, billing, and video scanning all live in the side panel (Chrome) / sidebar (Firefox).

All extension APIs go through WXT's unified `browser` global (Chrome's `chrome` / Firefox's `browser`), so the same code runs on both. Chrome-only APIs (`browser.sidePanel`) are feature-guarded.

## Browser support

| Browser | Target | Notes |
|---------|--------|-------|
| Chrome | `chrome-mv3` (default) | Side panel |
| Edge | `edge-mv3` (`pnpm build:edge`) | Same build as Chrome; separate zip for the Edge Add-ons store |
| Brave / Opera / Vivaldi / Arc | use the Chrome zip | Chromium — no separate build needed |
| Firefox | `firefox-mv3` (`pnpm build:firefox`) | Sidebar instead of side panel; data collection permissions require Firefox 142+ |
| Safari | not supported | Requires macOS/Xcode app wrapper and has no side panel API — the UI would need a popup/tab redesign |

## Layout

- `wxt.config.ts` — manifest (permissions, hosts, icons) + WXT config
- `src/entrypoints/` — WXT entrypoints: `background.ts`, `content.ts`, `sidepanel/`
- `src/background/`, `src/content/`, `src/lib/`, `src/hooks/`, `src/shared/` — implementation modules

## Features

- YouTube/TikTok/X deepfake detection: captures frames at constant 4 fps, 20-frame batches
- Real-time seekbar markers and analysis status pill
- Side panel: scanning toggle, scan history, account management, badge legend
- In-extension auth (email/password + Google OAuth via Supabase)
- Stripe trial checkout and subscription management (opens Stripe in new tab; extension polls account status)
- On/off toggle persisted in `chrome.storage.sync` (`odinEnabled`)

## Run (development)

```bash
pnpm install
cp .env.example .env
pnpm dev            # Chrome — builds into .output/chrome-mv3/ with HMR and auto-reload
pnpm dev:firefox    # Firefox — builds into .output/firefox-mv3/
```

`pnpm dev` opens a browser window with the extension pre-loaded. To load manually instead: Chrome → `chrome://extensions` → Developer Mode → Load unpacked → select `.output/chrome-mv3/` (Firefox: `about:debugging` → Load Temporary Add-on → any file in `.output/firefox-mv3/`).

## Build (production)

```bash
pnpm build            # typecheck + build into .output/chrome-mv3/
pnpm build:firefox    # typecheck + build into .output/firefox-mv3/
pnpm zip              # store-ready zip into .output/
pnpm zip:firefox      # AMO zip + sources zip into .output/
pnpm compile          # typecheck only
```

### Build for AMO reviewers

From the `extension/` directory, use the following reproducible source build. Replace each quoted value with the corresponding value from the listing's reviewer notes:

```bash
corepack enable && pnpm install --frozen-lockfile && VITE_BACKEND_BASE="<listing reviewer-notes value>" VITE_SUPABASE_URL="<listing reviewer-notes value>" VITE_SUPABASE_ANON_KEY="<listing reviewer-notes value>" pnpm build:firefox
```

The generated Firefox build can be loaded from `.output/firefox-mv3/`; `pnpm zip:firefox` also creates the AMO source archive.

## Environment

| Variable | Required | Description |
|----------|----------|-------------|
| `VITE_SUPABASE_URL` | Yes | Supabase project URL for auth |
| `VITE_SUPABASE_ANON_KEY` | Yes | Supabase anon key |
| `VITE_BACKEND_BASE` | Yes | Backend API — account gates, GCS + Redis + check_first, and all frame/audio analysis. The extension throws at load if it is unset. |

The extension never contacts the agent directly; the backend does that server-side. The
agent-only mode `VITE_AGENT_BASE` selected was removed in #117.

## Supabase setup (Google OAuth)

1. Enable Email and Google providers in Supabase Auth.
2. Add every extension redirect URL below to Supabase Auth → URL Configuration → Redirect URLs:
   - Development Chrome/Edge (non-production builds use the committed key and therefore share this stable ID): `https://ppkhbhanehkiabgikcaflflikccjlifc.chromiumapp.org/` (the ID is derived from the SHA-256 digest of the decoded DER public key in `extension/dev-extension-key.pub`).
   - Published Chrome: `https://<TODO-published-chrome-extension-id>.chromiumapp.org/` (TODO: replace after the first Chrome Web Store upload).
   - Published Edge: `https://<TODO-published-edge-extension-id>.chromiumapp.org/` (TODO: replace after the first Edge Add-ons upload).
   - Firefox (`browser_specific_settings.gecko.id = odin@ledgercross.com`): `https://0a5e2b28565ac5881da7ff1658fe359c6d9869a4.extensions.allizom.org/`.

The Firefox URL is the value returned by `browser.identity.getRedirectURL()` for this fixed ID. If Firefox changes its redirect behavior, build with `pnpm build:firefox`, load `.output/firefox-mv3/` in `about:debugging`, and run `browser.identity.getRedirectURL()` from the extension's background/service-worker console to confirm it.

## Stripe return URLs

Backend Stripe return URLs default to `127.0.0.1` for local dev; `scripts/gcp-deploy.sh` points them at the backend Cloud Run URL in production. Local values:

- `STRIPE_CHECKOUT_SUCCESS_URL=http://127.0.0.1:8003/billing/return/success`
- `STRIPE_CHECKOUT_CANCEL_URL=http://127.0.0.1:8003/billing/return/cancel`
- `STRIPE_PORTAL_RETURN_URL=http://127.0.0.1:8003/billing/return/portal`

After Stripe checkout, close the tab and return to the extension side panel — it polls until `onboarding_status=ready`.

## Publishing

A production build (`pnpm build` / `pnpm zip`) refuses to run unless `VITE_BACKEND_BASE` and `VITE_SUPABASE_URL` are set: the manifest `host_permissions` are derived from them, so a build without them would ship pointing at localhost.

```bash
pnpm zip              # .output/odin-extension-<version>-chrome.zip (also Edge/Brave/Opera)
pnpm zip:firefox      # -firefox.zip + -sources.zip (AMO needs both; .env is excluded)
pnpm audit            # Firefox build + addons-linter (catches manifest/CSP/unsafe-DOM issues for both stores)
pnpm submit:init      # one-time: writes .env.submit with store API credentials (gitignored)
pnpm submit:dry       # validate credentials + zips without uploading
pnpm submit           # upload to Chrome Web Store + AMO
```

Or run the **Release extension** workflow in GitHub Actions (`workflow_dispatch`); it builds the zips from the repo `vars` and submits with the repo `secrets` (same names as `.env.submit`).

Bump `version` in `package.json` before every upload; stores reject a re-used version.

Chrome Web Store checklist (Developer Dashboard, first submission):

- Privacy policy URL: `https://odin-landing-484538001043.us-central1.run.app/privacy.html` (source: `landing/public/privacy.html`).
- Privacy practices tab: declare *website content*, *web history* (checked video URLs), *authentication information*, *personally identifiable information* (email). Must match `data_collection_permissions` in `wxt.config.ts` and the policy page.
- Permission justifications: `storage` (settings + session), `activeTab` (read the current tab URL for the panel status), `identity` (Google sign-in via `launchWebAuthFlow`), `sidePanel` (the UI), host permissions (three video sites + backend/Supabase origins).
- Single purpose: synthetic-media detection on YouTube, TikTok, and X.
- Google OAuth: the published extension ID differs from the unpacked one. Add `https://<published-id>.chromiumapp.org/` to Supabase's redirect allowlist before submitting.
