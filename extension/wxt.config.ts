import { readFileSync } from 'node:fs';

import { defineConfig } from 'wxt';

const SRC_DIR = 'src';
const DEV_EXTENSION_KEY = readFileSync(new URL('./dev-extension-key.pub', import.meta.url), 'utf8').trim();

// shared/debug.ts is the helper itself; the two tiktok files gate their own
// console.debug behind a localStorage opt-in flag (unrelated to #79's leak) and
// predate this issue; check-first-sync.ts logs already-safe summaries (no
// tokens/frame data) but sits outside #79's file allowlist, so it's left alone.
const RAW_CONSOLE_LOG_ALLOWLIST = [
  /\/shared\/debug\.ts$/,
  /\/content\/tiktok-api-intercept\.ts$/,
  /\/content\/tiktok-page-hook\.ts$/,
  /\/background\/check-first-sync\.ts$/
];

/** Landing site; also hosts the privacy policy the store listings link to. */
const HOMEPAGE_URL = 'https://odin-landing-484538001043.us-central1.run.app';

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

// The extension only ever talks to the backend (and Supabase). Port 8002 -- the
// agent -- was needed by the agent-only mode removed in #117; the backend reaches
// the agent server-side now.
const DEV_HOST_PERMISSIONS = [
  'http://localhost:8000/*',
  'http://localhost:8003/*',
  'http://127.0.0.1:8003/*'
];

/** Derive origin match patterns from the same VITE_* env the code reads, so the manifest can't drift from config.ts. */
function backendHostPermissions(mode: string): string[] {
  if (mode !== 'production') return DEV_HOST_PERMISSIONS;

  return [process.env.VITE_BACKEND_BASE, process.env.VITE_SUPABASE_URL]
    .map((url) => (url ?? '').trim())
    .filter(Boolean)
    .map((url) => `${new URL(url).origin}/*`);
}

export default defineConfig({
  srcDir: 'src',
  modules: ['@wxt-dev/module-react'],
  hooks: {
    // A production build without the backend URLs would ship pointing at
    // 127.0.0.1 with no backend host permission, so fail loud. Done here, not
    // in the manifest fn: `wxt prepare` (postinstall) also evaluates the
    // manifest in production mode and must keep working without env.
    'build:before': (wxt) => {
      if (wxt.config.mode !== 'production') return;
      const missing = ['VITE_BACKEND_BASE', 'VITE_SUPABASE_URL'].filter((k) => !process.env[k]?.trim());
      if (missing.length) {
        throw new Error(`[ODIN] production build needs ${missing.join(', ')} (see .env.example)`);
      }
    }
  },
  zip: {
    // AMO only needs source files required to reproduce the extension; the
    // repository-level deployment/helpers are not part of that build.
    excludeSources: ['scripts/**']
  },
  // Backstop for #79: fails the build if a raw console.log/console.debug shows up
  // outside debugLog() (shared/debug.ts), so a future leak can't ship unnoticed.
  // (esbuild's `pure`/oxc's `dropConsole` were tried first: WXT's Vite 8 + oxc
  // pipeline ignores esbuild.pure here, and oxc.dropConsole is all-or-nothing —
  // it would also silence console.error/console.warn, which must stay intact.)
  vite: () => ({
    plugins: [
      {
        name: 'odin-no-raw-console-log',
        transform(code: string, id: string) {
          if (id.includes('node_modules') || !id.includes(`${SRC_DIR}/`)) return;
          if (RAW_CONSOLE_LOG_ALLOWLIST.some((re) => re.test(id))) return;
          if (/\bconsole\.(log|debug)\s*\(/.test(code)) {
            throw new Error(
              `[ODIN] Raw console.log/console.debug found in ${id}. Route it through debugLog() from shared/debug.ts (see #79).`
            );
          }
        }
      }
    ]
  }),
  // MV3 everywhere (incl. Firefox 142+) so the code has a single `browser.action` path.
  manifestVersion: 3,
  manifest: ({ browser, mode }) => ({
    name: 'ODIN Trust Indicator',
    // Store listing copy: keep claims to what the code does (no unbacked tech claims),
    // ≤132 chars for the Chrome Web Store.
    description:
      'Checks videos on YouTube, TikTok, and X for deepfakes while they play and shows a plain verdict: Real, Deepfake, or Not Sure.',
    homepage_url: HOMEPAGE_URL,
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
    // activeTab: read the URL of the tab the panel was opened on (App.tsx statusFromTabUrl).
    // identity: launchWebAuthFlow for Google sign-in (lib/auth/google-oauth.ts).
    // Store review flags unused permissions, so add one only with a call site.
    permissions: ['storage', 'activeTab', 'identity'],
    host_permissions: [...backendHostPermissions(mode), ...PLATFORM_MATCHES],
    web_accessible_resources: [
      {
        // Only what content scripts load into the page; sidepanel assets don't need exposing.
        resources: ['icons/odin-icon.png'],
        matches: PLATFORM_MATCHES
      }
    ],
    // sidePanel + setPanelBehavior (114); content_scripts `world: MAIN` (111).
    ...(browser !== 'firefox' && { minimum_chrome_version: '114' }),
    ...(browser !== 'firefox' && mode !== 'production' && { key: DEV_EXTENSION_KEY }),
    ...(browser === 'firefox' && {
      browser_specific_settings: {
        gecko: {
          id: 'odin@ledgercross.com',
          // data_collection_permissions is supported from Firefox 142 on
          // desktop and Android; the MAIN-world content script itself
          // requires Firefox 128+.
          strict_min_version: '142.0',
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
