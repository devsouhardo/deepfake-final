/**
 * MAIN-world entry: patches fetch/XHR before TikTok's scripts run.
 * Communicates with the isolated content script via postMessage.
 */
(() => {
  const win = window as Window & { __odinTikTokInterceptInstalled?: boolean };
  if (win.__odinTikTokInterceptInstalled) return;
  win.__odinTikTokInterceptInstalled = true;

  const SOURCE = 'odin-tiktok-intercept';
  const MESSAGE_TYPE = 'ODIN_TIKTOK_ITEMS';
  const NONCE_EVENT = 'odin-tiktok-bridge-nonce';
  const NONCE_REQUEST_EVENT = 'odin-tiktok-bridge-nonce-request';
  const PATTERNS = [
    '/api/recommend/item_list/',
    '/api/post/item_list/',
    '/api/explore/item_list/'
  ];

  function tiktokDebugEnabled(): boolean {
    try {
      return localStorage.getItem('odin_tiktok_debug') === '1';
    } catch {
      return false;
    }
  }

  function debugLog(...args: unknown[]): void {
    if (tiktokDebugEnabled()) {
      console.debug('[ODIN][tiktok][hook]', ...args);
    }
  }

  let bridgeNonce: string | null = null;
  window.addEventListener(NONCE_EVENT, (event: Event) => {
    const nonce = (event as CustomEvent<unknown>).detail;
    if (typeof nonce === 'string' && nonce.length > 0) {
      bridgeNonce = nonce;
    }
  });
  // Ask the isolated world for its nonce in case it initialized before this
  // MAIN-world hook. The isolated side also announces once on initialization
  // for the opposite ordering.
  window.dispatchEvent(new CustomEvent(NONCE_REQUEST_EVENT));

  function shouldIntercept(url: string): boolean {
    const value = String(url || '');
    return PATTERNS.some((pattern) => value.includes(pattern));
  }

  function emitPayload(payload: unknown): void {
    if (!bridgeNonce) {
      debugLog('dropping intercepted payload before nonce handshake');
      return;
    }
    window.postMessage({ source: SOURCE, type: MESSAGE_TYPE, nonce: bridgeNonce, payload }, '*');
  }

  function parseJson(text: string): unknown | null {
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  }

  const originalFetch = window.fetch;
  window.fetch = async function patchedFetch(...args: Parameters<typeof fetch>) {
    const response = await originalFetch.apply(this, args);
    try {
      const request = args[0];
      const url =
        typeof request === 'string'
          ? request
          : request instanceof Request
            ? request.url
            : request && typeof request === 'object' && 'url' in request
              ? String((request as { url: string }).url)
              : '';
      if (shouldIntercept(url)) {
        response
          .clone()
          .text()
          .then((text) => {
            const payload = parseJson(text);
            if (payload) {
              debugLog('fetch intercepted', url.slice(0, 80));
              emitPayload(payload);
            }
          })
          .catch(() => {});
      }
    } catch {
      /* noop */
    }
    return response;
  };

  const originalOpen = XMLHttpRequest.prototype.open;
  const originalSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function patchedOpen(
    method: string,
    url: string | URL,
    async?: boolean,
    username?: string | null,
    password?: string | null
  ) {
    (this as XMLHttpRequest & { __odinTikTokUrl?: string }).__odinTikTokUrl = String(url || '');
    return originalOpen.call(this, method, url, async ?? true, username, password);
  };

  XMLHttpRequest.prototype.send = function patchedSend(...args: Parameters<XMLHttpRequest['send']>) {
    this.addEventListener('load', function onLoad(this: XMLHttpRequest) {
      try {
        const url = (this as XMLHttpRequest & { __odinTikTokUrl?: string }).__odinTikTokUrl || '';
        if (!shouldIntercept(url)) return;
        const payload = parseJson(this.responseText || '');
        if (payload) {
          debugLog('xhr intercepted', url.slice(0, 80));
          emitPayload(payload);
        }
      } catch {
        /* noop */
      }
    });
    return originalSend.apply(this, args);
  };

  debugLog('hook installed (MAIN world)');
})();

export {};
