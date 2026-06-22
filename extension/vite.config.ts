import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { crx } from '@crxjs/vite-plugin';
import manifest from './manifest.config';

export default defineConfig({
  plugins: [react(), crx({ manifest })],
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts']
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    cors: true
  },
  build: {
    outDir: 'dist'
  }
});