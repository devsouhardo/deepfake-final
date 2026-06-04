import { defineManifest } from '@crxjs/vite-plugin';

export default defineManifest({
  manifest_version: 3,
  name: 'VERI-Real Trust Indicator',
  description:
    'Detect synthetic media and display trust badges backed by AI + blockchain evidence.',
  version: '0.1.0',
  action: {
    default_title: 'VERI-Real',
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
  permissions: ['storage', 'activeTab', 'scripting', 'sidePanel'],
  host_permissions: [
    'http://localhost:3000/*',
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
  externally_connectable: {
    matches: ['http://localhost:3000/*', 'http://127.0.0.1:3000/*']
  },
  web_accessible_resources: [
    {
      resources: ['icons/icon6.png'],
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
