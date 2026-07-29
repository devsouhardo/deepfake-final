import { defineConfig } from 'wxt';

const PLATFORM_MATCHES = [
  'https://x.com/*',
  'https://twitter.com/*',
  'https://www.youtube.com/*',
  'https://youtube.com/*',
  'https://m.youtube.com/*',
  'https://www.tiktok.com/*',
  'https://tiktok.com/*',
  'https://m.tiktok.com/*'
];

export default defineConfig({
  srcDir: 'src',
  modules: ['@wxt-dev/module-react'],
  // MV3 everywhere (incl. Firefox 109+) so the code has a single `browser.action` path.
  manifestVersion: 3,
  manifest: ({ browser }) => ({
    name: 'ODIN Trust Indicator',
    description:
      'Detect synthetic media and display trust badges backed by AI + blockchain evidence.',
    action: {
      default_title: 'ODIN',
      default_icon: {
        '16': 'icons/icon16.png',
        '32': 'icons/icon32.png',
        '48': 'icons/icon48.png',
        '128': 'icons/icon128.png'
      }
    },
    icons: {
      '16': 'icons/icon16.png',
      '32': 'icons/icon32.png',
      '48': 'icons/icon48.png',
      '128': 'icons/icon128.png'
    },
    // `sidePanel` permission is added automatically by WXT on Chrome (sidepanel entrypoint).
    permissions: ['storage', 'activeTab', 'scripting', 'identity'],
    host_permissions: [
      'http://localhost:8000/*',
      'http://localhost:8002/*',
      'http://localhost:8003/*',
      'http://127.0.0.1:8002/*',
      'http://127.0.0.1:8003/*',
      ...PLATFORM_MATCHES
    ],
    web_accessible_resources: [
      {
        resources: ['icons/icon6.png', 'icons/odin-icon.png', 'icons/odin-ghost.webm'],
        matches: PLATFORM_MATCHES
      }
    ],
    ...(browser === 'firefox' && {
      browser_specific_settings: {
        gecko: {
          id: 'odin@ledgercross.com',
          strict_min_version: '121.0'
        }
      }
    })
  })
});
