export default defineContentScript({
  matches: [
    'https://x.com/*',
    'https://twitter.com/*',
    'https://www.youtube.com/*',
    'https://youtube.com/*',
    'https://m.youtube.com/*',
    'https://www.tiktok.com/*',
    'https://tiktok.com/*',
    'https://m.tiktok.com/*'
  ],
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
