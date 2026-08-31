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

const DEV_HOST_PERMISSIONS = [
  'http://localhost:8000/*',
  'http://localhost:8002/*',
  'http://localhost:8003/*',
  'http://127.0.0.1:8002/*',
  'http://127.0.0.1:8003/*'
];

/** Derive origin match patterns from the same VITE_* env the code reads, so the manifest can't drift from config.ts. */
function backendHostPermissions(mode: string): string[] {
  if (mode !== 'production') return DEV_HOST_PERMISSIONS;

  return [process.env.VITE_BACKEND_BASE, process.env.VITE_AGENT_BASE, process.env.VITE_SUPABASE_URL]
    .map((url) => (url ?? '').trim())
    .filter(Boolean)
    .map((url) => `${new URL(url).origin}/*`);
}

export default defineConfig({
  srcDir: 'src',
  modules: ['@wxt-dev/module-react'],
  // MV3 everywhere (incl. Firefox 109+) so the code has a single `browser.action` path.
  manifestVersion: 3,
  manifest: ({ browser, mode }) => ({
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
    host_permissions: [...backendHostPermissions(mode), ...PLATFORM_MATCHES],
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
          strict_min_version: '121.0',
          // Required for new AMO listings since 2025-11-03. Each entry is a
          // thing the code actually sends off-device — under-declaring is a
          // policy violation, over-declaring costs installs at the consent
          // prompt, so keep this welded to the network calls:
          //   websiteContent  — frames and audio pulled off the page and posted
          //                     to the agent (background/agent-client.ts).
          //   websiteActivity — the video and page URL recorded per check
          //                     (background/backend-client.ts).
          //   personallyIdentifyingInfo — account email (sidepanel/AccountTab).
          //   authenticationInfo        — password and Google OAuth token
          //                               (lib/auth/).
          data_collection_permissions: {
            required: [
              'websiteContent',
              'websiteActivity',
              'personallyIdentifyingInfo',
              'authenticationInfo'
            ]
          }
        }
      }
    })
  })
});
