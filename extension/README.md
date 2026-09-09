# ODIN Browser Extension

Manifest V3 browser extension (Chrome + Firefox) — TypeScript + [WXT](https://wxt.dev). The extension is the sole user-facing product surface: auth, billing, and video scanning all live in the side panel (Chrome) / sidebar (Firefox).

All extension APIs go through WXT's unified `browser` global (Chrome's `chrome` / Firefox's `browser`), so the same code runs on both. Chrome-only APIs (`browser.sidePanel`) are feature-guarded.

## Browser support

| Browser | Target | Notes |
|---------|--------|-------|
| Chrome | `chrome-mv3` (default) | Side panel |
| Edge | `edge-mv3` (`pnpm build:edge`) | Same build as Chrome; separate zip for the Edge Add-ons store |
| Brave / Opera / Vivaldi / Arc | use the Chrome zip | Chromium — no separate build needed |
| Firefox | `firefox-mv3` (`pnpm build:firefox`) | Sidebar instead of side panel; MV3 needs Firefox 121+ |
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
2. Add redirect URL from the extension: open the side panel devtools or log `chrome.identity.getRedirectURL()` — typically `https://<extension-id>.chromiumapp.org/`.
3. Unpacked and published extensions have different IDs; add both redirect URLs if needed.

## Stripe return URLs

When `USER_DB_ENABLED=true`, configure backend Stripe env vars to point at backend HTML return pages:

- `STRIPE_CHECKOUT_SUCCESS_URL=http://127.0.0.1:8003/billing/return/success`
- `STRIPE_CHECKOUT_CANCEL_URL=http://127.0.0.1:8003/billing/return/cancel`
- `STRIPE_PORTAL_RETURN_URL=http://127.0.0.1:8003/billing/return/portal`

After Stripe checkout, close the tab and return to the extension side panel — it polls until `onboarding_status=ready`.
