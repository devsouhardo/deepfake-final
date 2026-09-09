import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    // Pinned so the suite does not depend on a local `.env`. `shared/config.ts`
    // throws at load when VITE_BACKEND_BASE is unset (#117), which made these
    // tests pass on a developer machine and fail in CI, where there is no
    // `.env` -- the same local-env-masks-CI trap as the backend's.
    env: {
      VITE_BACKEND_BASE: 'http://127.0.0.1:8003'
    }
  }
});
