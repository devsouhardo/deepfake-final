import { defineWebExtConfig } from 'wxt';

export default defineWebExtConfig({
  // Open straight to a supported site so the content script is testable immediately.
  startUrls: ['https://www.youtube.com']
});
