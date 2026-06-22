import { defineManifest } from '@crxjs/vite-plugin';

export default defineManifest({
  manifest_version: 3,
  name: 'ODIN Trust Indicator',
  description:
    'Detect synthetic media and display trust badges backed by AI + blockchain evidence.',
  version: '0.1.0',
  action: {
    default_title: 'ODIN',
    default_icon: {
      '16': 'icons/icon16.png',
      '32': 'icons/icon32.png',
      '48': 'icons/icon48.png',
      '128': 'icons/icon128.png'
    }
  },
  side_panel: {
    default_path: 'src/sidepanel/index.html'
  },
  icons: {
    '16': 'icons/icon16.png',
    '32': 'icons/icon32.png',
    '48': 'icons/icon48.png',
    '128': 'icons/icon128.png'
  },
  permissions: ['storage', 'activeTab', 'scripting', 'sidePanel', 'identity'],
  host_permissions: [
    'http://localhost:8000/*',
    'http://localhost:8002/*',
    'http://localhost:8003/*',
    'http://127.0.0.1:8002/*',
    'http://127.0.0.1:8003/*',
    'https://x.com/*',
    'https://twitter.com/*',
    'https://www.youtube.com/*',
    'https://youtube.com/*',
    'https://m.youtube.com/*',
    'https://www.tiktok.com/*',
    'https://tiktok.com/*',
    'https://m.tiktok.com/*'
  ],
  background: {
    service_worker: 'src/background/service-worker.ts',
    type: 'module'
  },
  content_scripts: [
    {
      matches: [
        'https://www.tiktok.com/*',
        'https://tiktok.com/*',
        'https://m.tiktok.com/*'
      ],
      js: ['src/content/tiktok-page-hook.ts'],
      run_at: 'document_start',
      world: 'MAIN'
    },
    {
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
      js: ['src/content/main.ts'],
      run_at: 'document_idle'
    }
  ],
  web_accessible_resources: [
    {
      resources: ['icons/odin-icon.png', 'icons/odin-ghost.webm'],
      matches: [
        'https://x.com/*',
        'https://twitter.com/*',
        'https://www.youtube.com/*',
        'https://youtube.com/*',
        'https://m.youtube.com/*',
        'https://www.tiktok.com/*',
        'https://tiktok.com/*',
        'https://m.tiktok.com/*'
      ]
    }
  ]
});
