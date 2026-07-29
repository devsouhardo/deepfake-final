export default defineContentScript({
  matches: ['https://www.tiktok.com/*', 'https://tiktok.com/*', 'https://m.tiktok.com/*'],
  runAt: 'document_start',
  world: 'MAIN',
  async main() {
    // Side-effect import: the module patches fetch/XHR on evaluation, which has
    // to happen before TikTok's own scripts run. Dynamic, matching content.ts,
    // so it isn't evaluated during WXT's build-time entrypoint load.
    await import('../content/tiktok-page-hook');
  }
});
