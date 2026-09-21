import { PLATFORM_MATCHES } from '../shared/platform';

export default defineContentScript({
  matches: PLATFORM_MATCHES,
  runAt: 'document_idle',
  async main() {
    // Dynamic import so the content modules (which touch the DOM at module
    // scope) are never evaluated during WXT's build-time entrypoint load.
    const { bootstrap } = await import('../content/bootstrap');
    await bootstrap().catch((err) => {
      console.warn('[ODIN] bootstrap failed:', err);
    });
  }
});
