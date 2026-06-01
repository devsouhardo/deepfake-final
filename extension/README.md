# VERI-Real Browser Extension

Manifest V3 Chrome extension — TypeScript + Vite + @crxjs.

## Features

- YouTube deepfake detection: captures frames from regular videos and YouTube Shorts at constant 4 fps
- 20-frame batches sent to backend or directly to agent
- Real-time seekbar markers on suspicious frames
- Analysis status pill showing current scan progress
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
| `VITE_BACKEND_BASE` | One required | Backend API base URL — enables backend-orchestrated mode (S3 + Redis + check_first) |
| `VITE_AGENT_BASE` | One required | Agent direct URL — skips backend, no S3/Redis/check_first |
| `VITE_ONBOARDING_URL` | Optional | Onboarding page URL opened when user not authenticated (default: `http://localhost:3000/onboarding`) |
