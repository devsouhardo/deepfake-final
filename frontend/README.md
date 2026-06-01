# DeepCheck AI — Frontend

Next.js 16 + React 19 + Tailwind v4. Marketing site, YouTube link scanner, and user onboarding flow.

## Stack

- Next.js 16, React 19, TypeScript
- Tailwind CSS v4
- Supabase (auth + Postgres)
- Framer Motion, Zod, React Hook Form

## Run

```bash
pnpm install
cp .env.example .env.local
pnpm dev    # http://localhost:3000
```

## Environment

Required:

```env
NEXT_PUBLIC_SUPABASE_URL=https://<ref>.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=<anon-key>
NEXT_PUBLIC_BACKEND_BASE=http://localhost:8003
```

Optional:

```env
NEXT_PUBLIC_PHONE_VERIFICATION_REQUIRED=false   # gates phone step in onboarding
```

## Scripts

```bash
pnpm dev          # dev server on :3000
pnpm build        # production build
pnpm lint         # ESLint
pnpm typecheck    # tsc --noEmit
pnpm start        # serve production build
```

## App structure

```
src/app/
  page.tsx                — marketing page + YouTube link scanner
  onboarding/
    page.tsx              — auth step
    phone/page.tsx        — phone verification step (optional)
    billing/page.tsx      — billing/plan selection step
    done/page.tsx         — onboarding completion
  account/page.tsx        — account management panel

src/hooks/
  use-onboarding-guard.ts   — redirect guard used by every onboarding page
  use-onboarding-session.ts — session + account state; handles ?source=extension flow

src/lib/
  backend-api.ts          — typed fetch wrappers for backend routes
  analyze-video.ts        — homepage link scan logic
  extension-handoff.ts    — sends session token to Chrome extension on auth completion
```

## User flows

**Web user:** paste YouTube link → scanner calls backend → verdict (Real / Deepfake / Not Sure)

**Extension user:** extension opens `/onboarding?source=extension` → auth → phone (optional) → billing → done → session token sent to extension via `chrome.runtime.sendMessage`

## Onboarding step order

`auth` → `phone` (if `NEXT_PUBLIC_PHONE_VERIFICATION_REQUIRED=true`) → `billing` → `done`

`onboarding_status` on the user account drives which step the guard redirects to. `?source=extension` propagates through every redirect.

## Verdicts

- `Real`
- `Deepfake`
- `Not Sure`
