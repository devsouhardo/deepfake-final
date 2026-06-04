import { useEffect, useState } from 'react';
import type { ScanHistoryEntry, SupabaseSessionPayload } from '../shared/types';

const ONBOARDING_URL =
  import.meta.env.VITE_ONBOARDING_URL ?? 'http://localhost:3000/onboarding';
const SESSION_STORAGE_KEY = 'veriSupabaseSession';
const SCAN_HISTORY_KEY = 'veriScanHistory';

type Tab = 'scanning' | 'history' | 'account' | 'legend';

function onboardingHref(): string {
  const url = new URL(ONBOARDING_URL);
  url.searchParams.set('source', 'extension');
  return url.toString();
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  const diffMs = now.getTime() - d.getTime();
  const diffDays = Math.floor(diffMs / 86400000);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (diffDays === 0) return `Today ${time}`;
  if (diffDays === 1) return `Yesterday ${time}`;
  return `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${time}`;
}

function truncate(s: string, max: number): string {
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

// ── Icons ────────────────────────────────────────────────────────────────────

function ScanIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 2a10 10 0 0 1 10 10" />
      <path d="M2 12A10 10 0 0 1 12 2" />
      <path d="M12 22a10 10 0 0 1-10-10" />
      <path d="M22 12a10 10 0 0 1-10 10" />
    </svg>
  );
}

function HistoryIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <circle cx="12" cy="12" r="10" />
      <polyline points="12 6 12 12 16 14" />
    </svg>
  );
}

function AccountIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
      <circle cx="12" cy="7" r="4" />
    </svg>
  );
}

function ShieldIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
    </svg>
  );
}

// ── App ──────────────────────────────────────────────────────────────────────

export function App() {
  const [tab, setTab] = useState<Tab>('scanning');
  const [enabled, setEnabled] = useState(true);
  const [saved, setSaved] = useState(false);
  const [email, setEmail] = useState<string | null>(null);
  const [history, setHistory] = useState<ScanHistoryEntry[]>([]);

  useEffect(() => {
    void chrome.storage.sync.get('veriRealEnabled').then((data) => {
      setEnabled(data.veriRealEnabled !== false);
    });
  }, []);

  useEffect(() => {
    const sync = (session: SupabaseSessionPayload | undefined) =>
      setEmail(session?.access_token ? (session.user?.email ?? 'Signed in') : null);

    void chrome.storage.local.get(SESSION_STORAGE_KEY).then((d) =>
      sync(d[SESSION_STORAGE_KEY] as SupabaseSessionPayload | undefined)
    );

    const handler = (
      changes: Record<string, chrome.storage.StorageChange>,
      area: string
    ) => {
      if (area === 'local' && changes[SESSION_STORAGE_KEY]) {
        sync(changes[SESSION_STORAGE_KEY].newValue as SupabaseSessionPayload | undefined);
      }
    };
    chrome.storage.onChanged.addListener(handler);
    return () => chrome.storage.onChanged.removeListener(handler);
  }, []);

  useEffect(() => {
    void chrome.storage.local.get(SCAN_HISTORY_KEY).then((d) =>
      setHistory((d[SCAN_HISTORY_KEY] as ScanHistoryEntry[] | undefined) ?? [])
    );
    const handler = (
      changes: Record<string, chrome.storage.StorageChange>,
      area: string
    ) => {
      if (area === 'local' && changes[SCAN_HISTORY_KEY]) {
        setHistory((changes[SCAN_HISTORY_KEY].newValue as ScanHistoryEntry[] | undefined) ?? []);
      }
    };
    chrome.storage.onChanged.addListener(handler);
    return () => chrome.storage.onChanged.removeListener(handler);
  }, []);

  async function toggle(checked: boolean) {
    setEnabled(checked);
    await chrome.storage.sync.set({ veriRealEnabled: checked });
    setSaved(true);
    setTimeout(() => setSaved(false), 1200);
  }

  async function clearHistory() {
    await chrome.storage.local.remove(SCAN_HISTORY_KEY);
    setHistory([]);
  }

  const tabs: { id: Tab; label: string; icon: React.ReactNode }[] = [
    { id: 'scanning', label: 'Scanning', icon: <ScanIcon /> },
    { id: 'history', label: 'History', icon: <HistoryIcon /> },
    { id: 'account', label: 'Account', icon: <AccountIcon /> },
    { id: 'legend', label: 'Legend', icon: <ShieldIcon /> },
  ];

  return (
    <div className="sidebar">
      <header className="sidebar-header">
        <svg className="logo-seal" viewBox="0 0 64 64" aria-hidden>
          <path
            d="M32 6l8 5 9-1 3 8 8 4-1 9 5 8-6 7 1 9-8 4-3 8-9-1-8 5-8-5-9 1-3-8-8-4 1-9-5-8 6-7-1-9 8-4 3-8 9 1z"
            fill="#07c7aa"
            opacity="0.9"
          />
          <circle cx="32" cy="32" r="13" fill="#0d1520" />
          <path
            d="M25 33l5 5 10-11"
            stroke="#07c7aa"
            strokeWidth="4"
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
          />
        </svg>
        <span className="logo-text">VERI-Real</span>
        <span className="logo-tagline">AI Deepfake Detector</span>
      </header>

      <nav className="tab-bar" role="tablist">
        {tabs.map(({ id, label, icon }) => (
          <button
            key={id}
            role="tab"
            aria-selected={tab === id}
            className={`tab-btn${tab === id ? ' active' : ''}`}
            onClick={() => setTab(id)}
          >
            {icon}
            <span>{label}</span>
          </button>
        ))}
      </nav>

      <div className="tab-content">
        {tab === 'scanning' && (
          <ScanningTab enabled={enabled} saved={saved} onToggle={toggle} />
        )}
        {tab === 'history' && (
          <HistoryTab history={history} onClear={clearHistory} />
        )}
        {tab === 'account' && (
          <AccountTab email={email} setupHref={onboardingHref()} />
        )}
        {tab === 'legend' && <LegendTab />}
      </div>
    </div>
  );
}

// ── Scanning tab ─────────────────────────────────────────────────────────────

function ScanningTab({
  enabled,
  saved,
  onToggle,
}: {
  enabled: boolean;
  saved: boolean;
  onToggle: (v: boolean) => void;
}) {
  const platforms = [
    { name: 'YouTube', colorClass: 'dot-yt' },
    { name: 'Twitter / X', colorClass: 'dot-tw' },
    { name: 'TikTok', colorClass: 'dot-tk' },
  ];

  return (
    <div className="tab-panel">
      <div className="card">
        <div className="card-row">
          <div>
            <div className="card-label">Live Scanning</div>
            <div className="card-sublabel">
              {enabled ? 'Trust badges are active.' : 'Trust badges are paused.'}
            </div>
          </div>
          <label className="toggle">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => onToggle(e.target.checked)}
            />
            <span className="toggle-track" />
          </label>
        </div>
        {saved && <div className="saved-notice">Saved</div>}
      </div>

      <div className="section-label">Supported platforms</div>

      <div className="platform-list">
        {platforms.map(({ name, colorClass }) => (
          <div key={name} className="platform-row">
            <span className={`platform-dot ${colorClass}`} />
            <span className="platform-name">{name}</span>
            <span className={`platform-status ${enabled ? 'status-active' : 'status-paused'}`}>
              {enabled ? 'Active' : 'Paused'}
            </span>
          </div>
        ))}
      </div>

      <div className="card info-card">
        <p className="info-text">
          VERI-Real scans video frames in real-time and overlays a verdict badge on each video. Frames are analyzed using AI and compared against a global deepfake database.
        </p>
      </div>
    </div>
  );
}

// ── History tab ──────────────────────────────────────────────────────────────

function HistoryTab({
  history,
  onClear,
}: {
  history: ScanHistoryEntry[];
  onClear: () => void;
}) {
  if (history.length === 0) {
    return (
      <div className="tab-panel empty-state">
        <div className="empty-icon">
          <HistoryIcon size={36} />
        </div>
        <p className="empty-title">No scans yet</p>
        <p className="empty-sub">Videos you analyze will appear here.</p>
      </div>
    );
  }

  return (
    <div className="tab-panel">
      <div className="history-toolbar">
        <span className="history-count">
          {history.length} scan{history.length !== 1 ? 's' : ''}
        </span>
        <button className="clear-btn" onClick={onClear}>
          Clear all
        </button>
      </div>
      <ul className="history-list">
        {history.map((entry) => (
          <HistoryItem key={entry.id} entry={entry} />
        ))}
      </ul>
    </div>
  );
}

function HistoryItem({ entry }: { entry: ScanHistoryEntry }) {
  const displayTitle =
    entry.title ?? entry.channelName ?? truncate(entry.url || entry.pageUrl, 55);

  const href = entry.pageUrl || entry.url || '#';

  return (
    <li className="history-item">
      <div className={`h-verdict-bar vc-${entry.trustLevel}`} />
      <div className="h-body">
        <div className="h-title" title={displayTitle}>
          {truncate(displayTitle, 60)}
        </div>
        <div className="h-meta">
          <span className="h-platform">{entry.platformName}</span>
          {entry.channelName && entry.title && (
            <span className="h-channel">{truncate(entry.channelName, 28)}</span>
          )}
          <span className="h-time">{formatDate(entry.scannedAt)}</span>
        </div>
        <div className="h-footer">
          <span className={`h-verdict vc-${entry.trustLevel}`}>{entry.verdict}</span>
          {entry.confidence != null && (
            <span className="h-confidence">{Math.round(entry.confidence)}% conf.</span>
          )}
          {href !== '#' && (
            <a className="h-link" href={href} target="_blank" rel="noreferrer">
              Open ↗
            </a>
          )}
        </div>
      </div>
    </li>
  );
}

// ── Account tab ──────────────────────────────────────────────────────────────

function AccountTab({ email, setupHref }: { email: string | null; setupHref: string }) {
  return (
    <div className="tab-panel">
      <div className="card account-card">
        <div className="account-avatar">
          <AccountIcon size={20} />
        </div>
        <div className="account-info">
          {email ? (
            <>
              <div className="account-status-label">Signed in</div>
              <div className="account-email">{email}</div>
            </>
          ) : (
            <>
              <div className="account-status-label">Not signed in</div>
              <div className="account-email-muted">
                Sign in to sync your history across devices.
              </div>
            </>
          )}
        </div>
      </div>
      <a className="setup-btn" href={setupHref} target="_blank" rel="noreferrer">
        {email ? 'Manage account ↗' : 'Sign in / Complete setup ↗'}
      </a>
    </div>
  );
}

// ── Legend tab ───────────────────────────────────────────────────────────────

const LEGEND_ITEMS = [
  {
    trust: 'green',
    label: 'Authentic',
    desc: 'Video verified as authentic. No synthetic manipulation detected across all analyzed frames.',
  },
  {
    trust: 'yellow',
    label: 'Checking',
    desc: 'Analysis in progress or only partially complete. Verdict may update as more frames are scanned.',
  },
  {
    trust: 'gray',
    label: 'Unverified',
    desc: 'No verdict available. Scan not started, source unavailable, or analysis was skipped.',
  },
  {
    trust: 'red',
    label: 'Deepfake',
    desc: 'AI detected synthetic manipulation in one or more frame batches.',
  },
] as const;

function LegendTab() {
  return (
    <div className="tab-panel">
      <div className="card">
        <h3 className="legend-heading">Badge Legend</h3>
        <ul className="legend-list">
          {LEGEND_ITEMS.map(({ trust, label, desc }) => (
            <li key={trust} className="legend-item">
              <div className={`legend-dot vc-${trust}`} />
              <div>
                <div className="legend-label">{label}</div>
                <div className="legend-desc">{desc}</div>
              </div>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
