# DeepCheck AI Frontend

DeepCheck AI is a frontend prototype for a deepfake video verification website. The user pastes a YouTube video link, starts the analysis, watches a short animated scanning flow, and receives one clear verdict:

- Real
- Deepfake
- Not Sure

The current project is frontend-focused. It includes a mock analysis flow by default, but it is already prepared for a future backend API.

## Project status

This version is ready for frontend review and handoff.

Verified locally in this package:

- Dependencies install successfully with `npm ci`
- ESLint passes with `npm run lint`
- TypeScript check passes with `npm run typecheck`
- Production build passes with `npm run build`

## Tech stack

- Next.js
- React
- TypeScript
- Tailwind CSS
- shadcn-style UI components
- Base UI primitives
- Framer Motion
- lucide-react icons
- React Hook Form
- Zod validation

## Installation

Use npm because this repository already includes `package-lock.json`.

```bash
npm ci
```

Start the local development server:

```bash
npm run dev
```

Open the app in the browser:

```text
http://localhost:3000
```

## Available scripts

```bash
npm run dev
```

Runs the app locally in development mode.

```bash
npm run lint
```

Runs ESLint checks.

```bash
npm run typecheck
```

Runs TypeScript validation without generating files.

```bash
npm run build
```

Creates a production build.

```bash
npm run start
```

Runs the production build after `npm run build`.

## Environment setup

The app works without any environment variables. When no backend API is configured, it uses the built-in mock analysis function.

To connect a backend later, copy `.env.example` to `.env.local`:

```bash
cp .env.example .env.local
```

Then set the backend endpoint:

```env
NEXT_PUBLIC_ANALYSIS_API_URL=https://your-api-domain.com/analyze
```

Expected backend request body:

```json
{
  "url": "https://www.youtube.com/watch?v=example"
}
```

Expected backend response:

```json
{
  "video_uuid": "example-video-id",
  "status": "Real"
}
```

Supported backend status values:

- `Real`
- `Deepfake`
- `Unsure`

The frontend maps these values to internal UI states:

- `Real` becomes `real`
- `Deepfake` becomes `deepfake`
- `Unsure` becomes `unsure`

## Main user flow

1. User opens the website.
2. User pastes a YouTube video link.
3. The frontend validates the link with Zod.
4. User clicks `Analyze Video`.
5. The animated analysis screen appears.
6. The app receives a mock or backend verdict.
7. The final verdict card is displayed.

## Project structure

```text
src/
  app/
    globals.css
    layout.tsx
    page.tsx

  components/
    analysis-progress.tsx
    animated-background.tsx
    feature-cards.tsx
    footer.tsx
    hero-scanner.tsx
    how-it-works.tsx
    trust-section.tsx
    verdict-card.tsx

    ui/
      button.tsx
      card.tsx
      input.tsx

  lib/
    analyze-video.ts
    mock-analysis.ts
    utils.ts
    validations.ts

  types/
    verdict.ts
```

## Important files for engineers

### `src/app/page.tsx`

Controls the main screen state:

- idle
- analyzing
- result
- error

It connects the hero form, analysis animation, final verdict card, and error UI.

### `src/components/hero-scanner.tsx`

Contains the YouTube URL input, form validation, and analyze button.

### `src/components/analysis-progress.tsx`

Shows the animated scanning state and progress messages.

### `src/components/verdict-card.tsx`

Displays the final result for:

- Real
- Deepfake
- Not Sure

### `src/lib/analyze-video.ts`

This is the backend integration point.

If `NEXT_PUBLIC_ANALYSIS_API_URL` is missing, it uses the mock function. If the environment variable is present, it sends a `POST` request to the configured backend URL.

### `src/lib/mock-analysis.ts`

Returns a deterministic mock verdict from the submitted URL. This is useful for frontend testing before the backend is ready.

### `src/lib/validations.ts`

Contains the YouTube URL validation schema.

## Markdown files

Only this file is needed for handoff:

- `README.md`

The previous AI-agent specific markdown files were removed because they are not useful for the main engineer or production repository review.

## Notes for backend integration

The backend only needs to return one final status for the frontend:

- `Real`
- `Deepfake`
- `Unsure`

The frontend intentionally does not show:

- confidence score
- frame count
- database status
- model internals
- raw backend stages

This keeps the product simple for normal users and matches the intended UX.

## Push checklist

Before pushing, run:

```bash
npm ci
npm run lint
npm run typecheck
npm run build
```

Do not commit:

- `node_modules/`
- `.next/`
- `.env.local`
- build output folders

Commit these files:

- source files inside `src/`
- `package.json`
- `package-lock.json`
- config files
- `.env.example`
- `README.md`
