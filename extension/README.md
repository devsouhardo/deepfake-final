# VERI-Real Browser Extension

Manifest V3 Chrome extension — TypeScript + Vite + @crxjs. The extension is the sole user-facing product surface: auth, billing, and video scanning all live in the side panel.

## Features

- YouTube/TikTok/X deepfake detection: captures frames at constant 4 fps, 20-frame batches
- Real-time seekbar markers and analysis status pill
- Side panel: scanning toggle, scan history, account management, badge legend
- In-extension auth (email/password + Google OAuth via Supabase)
- Stripe trial checkout and subscription management (opens Stripe in new tab; extension polls account status)
- On/off toggle persisted in `chrome.storage.sync` (`veriRealEnabled`)

## Run (development)

```bash
pnpm install
cp .env.example .env
pnpm dev    # Vite HMR build into dist/
```

Load unpacked: Chrome → `chrome://extensions` → Developer Mode → Load unpacked → select `dist/`.

## Build (production)

```bash
pnpm build
```

## Environment

| Variable | Required | Description |
|----------|----------|-------------|
| `VITE_SUPABASE_URL` | Yes (backend mode) | Supabase project URL for auth |
| `VITE_SUPABASE_ANON_KEY` | Yes (backend mode) | Supabase anon key |
| `VITE_BACKEND_BASE` | One required | Backend API — enables account gates, S3 + Redis + check_first |
| `VITE_AGENT_BASE` | One required | Agent direct URL — skips backend, no auth gates |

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
