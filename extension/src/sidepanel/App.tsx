import { useEffect, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { useAuthSession } from '../hooks/use-auth-session';
import { HISTORY_PAGE_SIZE, useCheckHistory } from '../hooks/use-check-history';
import { useTheme } from '../hooks/use-theme';
import {
  formatHistoryTime,
  groupChecksByTime,
  platformLabelFromUuid,
  scannedAtForCheck,
  trustLevelForCheck,
  verdictLabelForCheck
} from '../lib/check-history';
import type { UserCheckHistoryItem } from '../lib/backend-api';
import { AccountTab } from './AccountTab';
import { ThemeToggle } from './ThemeToggle';

const PENDING_ACCOUNT_FOCUS_KEY = 'veriPendingAccountFocus';

type Tab = 'history' | 'account' | 'scanning';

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

function HistorySkeleton() {
  return (
    <div className="tab-panel" aria-busy="true" aria-label="Loading history">
      <div className="history-grid">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="skeleton-history-item">
            <div className="skeleton-block skeleton-thumb" />
            <div className="skeleton-lines">
              <div className="skeleton-block skeleton-line-title" />
              <div className="skeleton-block skeleton-line-footer" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function App() {
  const [tab, setTab] = useState<Tab>('history');
  const [enabled, setEnabled] = useState(true);
  const [saved, setSaved] = useState(false);
  const { session } = useAuthSession();
  const history = useCheckHistory(session);
  const { theme, toggleTheme } = useTheme();

  useEffect(() => {
    void chrome.storage.sync.get('veriRealEnabled').then((data) => {
      setEnabled(data.veriRealEnabled !== false);
    });
  }, []);

  useEffect(() => {
    const handler = (
      changes: Record<string, chrome.storage.StorageChange>,
      area: string
    ) => {
      if (area === 'local' && changes[PENDING_ACCOUNT_FOCUS_KEY]?.newValue) {
        setTab('account');
      }
    };
    chrome.storage.onChanged.addListener(handler);
    void chrome.storage.local.get(PENDING_ACCOUNT_FOCUS_KEY).then((data) => {
      if (data[PENDING_ACCOUNT_FOCUS_KEY]) {
        setTab('account');
      }
    });
    return () => chrome.storage.onChanged.removeListener(handler);
  }, []);

  useEffect(() => {
    if (tab === 'history' && session?.access_token) {
      void history.refetchFresh();
    }
  }, [tab, session?.access_token, history.refetchFresh]);

  async function toggle(checked: boolean) {
    setEnabled(checked);
    await chrome.storage.sync.set({ veriRealEnabled: checked });
    setSaved(true);
    setTimeout(() => setSaved(false), 1200);
  }

  const tabs: { id: Tab; label: string; icon: React.ReactNode }[] = [
    { id: 'history', label: 'History', icon: <HistoryIcon /> },
    { id: 'account', label: 'Account', icon: <AccountIcon /> },
    { id: 'scanning', label: 'Scanning', icon: <ScanIcon /> }
  ];

  return (
    <div className="sidebar">
      <header className="sidebar-header">
        <svg className="logo-seal" viewBox="0 0 64 64" aria-hidden>
          <path
            className="logo-seal-star"
            d="M32 6l8 5 9-1 3 8 8 4-1 9 5 8-6 7 1 9-8 4-3 8-9-1-8 5-8-5-9 1-3-8-8-4 1-9-5-8 6-7-1-9 8-4 3-8 9 1z"
          />
          <circle className="logo-seal-inner" cx="32" cy="32" r="13" />
          <path
            className="logo-seal-check"
            d="M25 33l5 5 10-11"
            strokeWidth="4"
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
          />
        </svg>
        <span className="logo-text">VERI-Real</span>
        <div className="header-actions">
          <ThemeToggle theme={theme} onToggle={toggleTheme} />
        </div>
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
        {tab === 'history' && (
          <HistoryTab
            session={session}
            checks={history.checks}
            total={history.total}
            page={history.page}
            totalPages={history.totalPages}
            loading={history.loading}
            error={history.error}
            isBackendUnreachable={history.isBackendUnreachable}
            onRefresh={() => void history.refresh()}
            onPageChange={history.goToPage}
            onSignIn={() => setTab('account')}
          />
        )}
        {tab === 'account' && <AccountTab session={session} />}
        {tab === 'scanning' && (
          <ScanningTab enabled={enabled} saved={saved} onToggle={toggle} />
        )}
      </div>
    </div>
  );
}

function HistoryTab({
  session,
  checks,
  total,
  page,
  totalPages,
  loading,
  error,
  isBackendUnreachable,
  onRefresh,
  onPageChange,
  onSignIn
}: {
  session: Session | null;
  checks: UserCheckHistoryItem[];
  total: number;
  page: number;
  totalPages: number;
  loading: boolean;
  error: string | null;
  isBackendUnreachable: boolean;
  onRefresh: () => void;
  onPageChange: (page: number) => void;
  onSignIn: () => void;
}) {
  if (!session) {
    return (
      <div className="tab-panel empty-state">
        <div className="empty-icon">
          <HistoryIcon size={36} />
        </div>
        <p className="empty-title">Sign in to view history</p>
        <p className="empty-sub">Your video checks are saved to your account.</p>
        <button className="secondary-btn history-sign-in-btn" type="button" onClick={onSignIn}>
          Go to Account
        </button>
      </div>
    );
  }

  if (loading && checks.length === 0) {
    return <HistorySkeleton />;
  }

  if (error && isBackendUnreachable) {
    return (
      <div className="tab-panel">
        <div className="card">
          <p className="form-error" role="alert">{error}</p>
          <button className="secondary-btn" type="button" onClick={onRefresh}>
            Retry
          </button>
        </div>
      </div>
    );
  }

  if (error && checks.length === 0) {
    return (
      <div className="tab-panel">
        <div className="card">
          <p className="section-heading">Could not load history</p>
          <p className="form-error" role="alert">{error}</p>
          <button className="secondary-btn" type="button" onClick={onRefresh}>
            Retry
          </button>
        </div>
      </div>
    );
  }

  if (!loading && total === 0 && !error) {
    return (
      <div className="tab-panel empty-state">
        <div className="empty-icon">
          <HistoryIcon size={36} />
        </div>
        <p className="empty-title">No scans yet</p>
        <p className="empty-sub">Videos you analyze will appear here.</p>
        <button className="secondary-btn history-sign-in-btn" type="button" onClick={onRefresh}>
          Refresh
        </button>
      </div>
    );
  }

  const groups = groupChecksByTime(checks);
  const rangeStart = total === 0 ? 0 : (page - 1) * HISTORY_PAGE_SIZE + 1;
  const rangeEnd = Math.min(page * HISTORY_PAGE_SIZE, total);

  return (
    <div className="tab-panel">
      <div className="history-toolbar">
        <span className="history-count">
          {total === 0
            ? 'No scans'
            : `${rangeStart}–${rangeEnd} of ${total}`}
        </span>
        <button className="text-btn" type="button" onClick={onRefresh} disabled={loading}>
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>
      {error && !isBackendUnreachable ? (
        <p className="form-error" role="alert">{error}</p>
      ) : null}
      <div className="history-groups" aria-busy={loading}>
        {groups.map((group) => (
          <section key={group.key} className="history-group">
            <h3 className="history-group-label">{group.label}</h3>
            <div className="history-grid">
              {group.items.map((entry) => (
                <HistoryItem key={entry.id} entry={entry} groupKey={group.key} />
              ))}
            </div>
          </section>
        ))}
      </div>
      {totalPages > 1 ? (
        <HistoryPagination
          page={page}
          totalPages={totalPages}
          onPageChange={onPageChange}
        />
      ) : null}
    </div>
  );
}

function HistoryPagination({
  page,
  totalPages,
  onPageChange
}: {
  page: number;
  totalPages: number;
  onPageChange: (page: number) => void;
}) {
  const pages = buildPageList(page, totalPages);

  return (
    <nav className="history-pagination" aria-label="History pages">
      <button
        type="button"
        className="pagination-btn pagination-nav"
        disabled={page <= 1}
        onClick={() => onPageChange(page - 1)}
        aria-label="Previous page"
      >
        Prev
      </button>
      <div className="pagination-pages" role="group" aria-label="Select page">
        {pages.map((item) => (
          <button
            key={item}
            type="button"
            className={`pagination-page${item === page ? ' active' : ''}`}
            aria-label={`Page ${item}`}
            aria-current={item === page ? 'page' : undefined}
            onClick={() => onPageChange(item)}
          >
            {item}
          </button>
        ))}
      </div>
      <button
        type="button"
        className="pagination-btn pagination-nav"
        disabled={page >= totalPages}
        onClick={() => onPageChange(page + 1)}
        aria-label="Next page"
      >
        Next
      </button>
    </nav>
  );
}

function buildPageList(current: number, total: number, windowSize = 5): number[] {
  if (total <= windowSize) {
    return Array.from({ length: total }, (_, i) => i + 1);
  }

  let start = current - Math.floor(windowSize / 2);
  if (start < 1) {
    start = 1;
  }
  let end = start + windowSize - 1;
  if (end > total) {
    end = total;
    start = end - windowSize + 1;
  }
  return Array.from({ length: end - start + 1 }, (_, i) => start + i);
}

function HistoryItem({
  entry,
  groupKey
}: {
  entry: UserCheckHistoryItem;
  groupKey: string;
}) {
  const [thumbFailed, setThumbFailed] = useState(false);
  const platformName = platformLabelFromUuid(entry.video_uuid, entry.platform_name);
  const trustLevel = trustLevelForCheck(entry);
  const verdict = verdictLabelForCheck(entry);
  const displayTitle = entry.url ?? entry.video_uuid;
  const href = entry.url ?? '#';
  const showThumb = Boolean(entry.thumbnail_url) && !thumbFailed;

  return (
    <article className="history-card">
      <div className="h-thumb-wrap">
        {showThumb ? (
          <img
            className="h-thumb"
            src={entry.thumbnail_url!}
            alt=""
            loading="lazy"
            onError={() => setThumbFailed(true)}
          />
        ) : (
          <div className="h-thumb h-thumb-placeholder" aria-hidden />
        )}
        <span className={`h-verdict vc-${trustLevel}`}>{verdict}</span>
      </div>
      <div className="h-body">
        <div className="h-title" title={displayTitle}>
          {displayTitle}
        </div>
        <div className="h-meta">
          <span className="h-platform">{platformName}</span>
          <span className="h-time">{formatHistoryTime(scannedAtForCheck(entry), groupKey)}</span>
        </div>
        <div className="h-footer">
          {entry.confidence_score != null ? (
            <span className="h-confidence">{Math.round(entry.confidence_score)}%</span>
          ) : null}
          {href !== '#' && (
            <a className="h-link" href={href} target="_blank" rel="noreferrer">
              Open
            </a>
          )}
        </div>
      </div>
    </article>
  );
}

const LEGEND_ITEMS = [
  {
    trust: 'green',
    label: 'Authentic',
    desc: 'Video verified as authentic. No synthetic manipulation detected across all analyzed frames.'
  },
  {
    trust: 'yellow',
    label: 'Checking',
    desc: 'Analysis in progress or only partially complete. Verdict may update as more frames are scanned.'
  },
  {
    trust: 'gray',
    label: 'Unverified',
    desc: 'No verdict available. Scan not started, source unavailable, or analysis was skipped.'
  },
  {
    trust: 'red',
    label: 'Deepfake',
    desc: 'AI detected synthetic manipulation in one or more frame batches.'
  }
] as const;

function ScanningTab({
  enabled,
  saved,
  onToggle
}: {
  enabled: boolean;
  saved: boolean;
  onToggle: (v: boolean) => void;
}) {
  const platforms = [
    { name: 'YouTube', colorClass: 'dot-yt' },
    { name: 'Twitter / X', colorClass: 'dot-tw' },
    { name: 'TikTok', colorClass: 'dot-tk' }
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
          VERI-Real scans video frames in real-time and overlays a verdict badge on each video.
          Frames are analyzed using AI and compared against a global deepfake database.
        </p>
      </div>

      <div className="card scanning-legend-card">
        <h3 className="legend-heading">Badge legend</h3>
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
