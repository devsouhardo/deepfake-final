import { useCallback, useEffect, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import type { ActiveTabStatusResponse } from '../../shared/types';
import { useAuthSession } from '../../hooks/use-auth-session';
import { HISTORY_PAGE_SIZE, useCheckHistory } from '../../hooks/use-check-history';
import { PENDING_ACCOUNT_FOCUS_KEY } from '../../shared/storage-keys';
import { useTheme } from '../../hooks/use-theme';
import {
  formatHistoryTime,
  groupChecksByTime,
  isSyntheticTikTokUrl,
  platformLabelFromUuid,
  scannedAtForCheck,
  trustLevelForCheck,
  verdictLabelForCheck
} from '../../lib/check-history';
import type { UserCheckHistoryItem } from '../../lib/backend-api';
import { AccountTab } from './AccountTab';
import { OdinLogo } from './OdinLogo';
import { ThemeToggle } from './ThemeToggle';

type Tab = 'history' | 'account' | 'scanning';

const PRIVACY_POLICY_URL = 'https://odin-landing-484538001043.us-central1.run.app/privacy.html';

function ConsentScreen({ onAgree }: { onAgree: () => void }) {
  return (
    <main className="sidebar" aria-labelledby="consent-title">
      <header className="sidebar-header">
        <OdinLogo className="logo-mark" />
        <span className="logo-text">ODIN</span>
      </header>
      <section className="tab-panel consent-screen">
        <div className="card">
          <h1 id="consent-title" className="section-heading">Before you use ODIN</h1>
          <p className="info-text">
            While you are signed in, ODIN sends the address and title of videos you open on YouTube, TikTok, and X.
          </p>
          <p className="info-text">
            When you click Check, ODIN uploads video frames and audio for analysis.
          </p>
          <p className="info-text">
            <a href={PRIVACY_POLICY_URL} target="_blank" rel="noreferrer">Read the privacy policy</a>
          </p>
          <button className="primary-btn" type="button" onClick={onAgree}>
            Agree and continue
          </button>
        </div>
      </section>
    </main>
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

function ProtectionStatus({
  enabled,
  saved,
  pageStatus,
  onToggle,
  onDetails,
  onRequestAccess
}: {
  enabled: boolean;
  saved: boolean;
  pageStatus: ActiveTabStatusResponse | null;
  onToggle: (v: boolean) => void;
  onDetails: () => void;
  onRequestAccess: (pattern?: string) => void;
}) {
  const status: ActiveTabStatusResponse | null = enabled
    ? pageStatus
    : {
        state: 'paused',
        label: 'Protection is paused',
        reason: 'Turn it on to check supported videos on this page.'
      };

  return (
    <section className={`protection-status${enabled ? ' is-on' : ' is-off'}`} aria-label="Protection status">
      <div className="protection-copy">
        <div className="protection-kicker">
          <span className="protection-dot" aria-hidden />
          {enabled ? 'Protection on' : 'Protection paused'}
        </div>
        <p className="protection-title">
          {enabled ? 'ODIN is checking supported videos.' : 'Turn on checks before you browse.'}
        </p>
        {status ? (
          <div className={`current-page-status status-${status.state}`}>
            <span className="current-page-label">{status.label}</span>
            {status.reason ? <span className="current-page-reason">{status.reason}</span> : null}
            {status.state === 'no-access' ? (
              <button
                className="secondary-btn"
                type="button"
                onClick={() => onRequestAccess(status.accessPattern)}
              >
                Grant access
              </button>
            ) : null}
          </div>
        ) : (
          <div className="current-page-status status-ready">
            <span className="current-page-label">Checking the active tab</span>
            <span className="current-page-reason">Open a supported video page to see live status.</span>
          </div>
        )}
        <button className="protection-details-btn" type="button" onClick={onDetails}>
          YouTube, TikTok, and X
        </button>
      </div>
      <label className="toggle protection-toggle">
        <input
          type="checkbox"
          checked={enabled}
          onChange={(e) => onToggle(e.target.checked)}
          aria-label={enabled ? 'Pause ODIN protection' : 'Turn on ODIN protection'}
        />
        <span className="toggle-track" />
      </label>
      {saved && <span className="protection-saved" role="status">Saved</span>}
    </section>
  );
}

export function originPatternFor(url: string | undefined): string | null {
  if (!url) {
    return null;
  }
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return `${parsed.origin}/*`;
  } catch {
    return null;
  }
}

export async function getActiveTabStatus(): Promise<ActiveTabStatusResponse> {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) {
    return {
      state: 'unsupported',
      label: 'No active tab found',
      reason: 'Open a supported video page to check it.'
    };
  }

  if (statusFromTabUrl(tab.url).state === 'unsupported') {
    return statusFromTabUrl(tab.url);
  }

  const accessPattern = originPatternFor(tab.url);
  if (accessPattern && !(await browser.permissions.contains({ origins: [accessPattern] }))) {
    return {
      state: 'no-access',
      label: 'ODIN needs access to this site',
      reason: 'Grant access to check supported videos on this page.',
      accessPattern
    };
  }

  try {
    return await browser.tabs.sendMessage(tab.id, { type: 'GET_ACTIVE_TAB_STATUS' });
  } catch {
    return statusFromTabUrl(tab.url);
  }
}

function statusFromTabUrl(url: string | undefined): ActiveTabStatusResponse {
  if (!url) {
    return {
      state: 'unsupported',
      label: 'No page URL available',
      reason: 'Open YouTube, TikTok, or X to check videos.'
    };
  }

  try {
    const host = new URL(url).hostname.replace(/^www\./, '');
    if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'youtu.be') {
      return {
        state: 'ready',
        platform: 'youtube',
        platformName: 'YouTube',
        label: 'YouTube is supported',
        reason: 'Open or play a video to start a check.'
      };
    }
    if (host === 'tiktok.com' || host === 'm.tiktok.com') {
      return {
        state: 'ready',
        platform: 'tiktok',
        platformName: 'TikTok',
        label: 'TikTok is supported',
        reason: 'Open or play a video to start a check.'
      };
    }
    if (host === 'x.com' || host === 'twitter.com') {
      return {
        state: 'ready',
        platform: 'twitter',
        platformName: 'X',
        label: 'X is supported',
        reason: 'Open or play a video to start a check.'
      };
    }
  } catch {
    /* fall through */
  }

  return {
    state: 'unsupported',
    label: 'No supported video site here',
    reason: 'Open YouTube, TikTok, or X to check videos.'
  };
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
  const [pageStatus, setPageStatus] = useState<ActiveTabStatusResponse | null>(null);
  const [consentAcceptedAt, setConsentAcceptedAt] = useState<string | null | undefined>(undefined);
  const { session } = useAuthSession();
  const history = useCheckHistory(consentAcceptedAt ? session : null);
  const { theme, toggleTheme } = useTheme();

  const refreshActiveTabStatus = useCallback(() => {
    void getActiveTabStatus().then(setPageStatus).catch(() => {
      setPageStatus({
        state: 'unsupported',
        label: 'Active tab unavailable',
        reason: 'Open a supported video page to check it.'
      });
    });
  }, []);

  useEffect(() => {
    void browser.storage.sync.get('odinEnabled').then((data) => {
      setEnabled(data.odinEnabled !== false);
    });
  }, []);

  useEffect(() => {
    void browser.storage.sync.get('odinConsentAcceptedAt').then((data) => {
      setConsentAcceptedAt(
        typeof data.odinConsentAcceptedAt === 'string' ? data.odinConsentAcceptedAt : null
      );
    });
  }, []);

  useEffect(() => {
    refreshActiveTabStatus();
    const intervalMs = pageStatus?.state === 'checking' ? 500 : 2000;
    const interval = window.setInterval(refreshActiveTabStatus, intervalMs);
    return () => window.clearInterval(interval);
  }, [refreshActiveTabStatus, pageStatus?.state]);

  useEffect(() => {
    const handler = (
      changes: Record<string, Browser.storage.StorageChange>,
      area: string
    ) => {
      if (area === 'local' && changes[PENDING_ACCOUNT_FOCUS_KEY]?.newValue) {
        setTab('account');
      }
    };
    browser.storage.onChanged.addListener(handler);
    void browser.storage.local.get(PENDING_ACCOUNT_FOCUS_KEY).then((data) => {
      if (data[PENDING_ACCOUNT_FOCUS_KEY]) {
        setTab('account');
      }
    });
    return () => browser.storage.onChanged.removeListener(handler);
  }, []);

  const refreshHistory = history.refresh;
  useEffect(() => {
    if (tab === 'history' && session?.access_token) {
      refreshHistory();
    }
  }, [tab, session?.access_token, refreshHistory]);

  async function toggle(checked: boolean) {
    setEnabled(checked);
    await browser.storage.sync.set({ odinEnabled: checked });
    setSaved(true);
    if (!checked) {
      setPageStatus({
        state: 'paused',
        label: 'Protection is paused',
        reason: 'Turn it on to check supported videos on this page.'
      });
    } else {
      refreshActiveTabStatus();
    }
    setTimeout(() => setSaved(false), 1200);
  }

  async function requestActiveTabAccess(pattern?: string): Promise<void> {
    if (!pattern) {
      return;
    }
    const granted = await browser.permissions.request({ origins: [pattern] });
    if (!granted) {
      return;
    }
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    if (tab?.id !== undefined) {
      await browser.tabs.reload(tab.id);
    }
    refreshActiveTabStatus();
  }

  const tabs: { id: Tab; label: string; icon: React.ReactNode }[] = [
    { id: 'history', label: 'History', icon: <HistoryIcon /> },
    { id: 'account', label: 'Account', icon: <AccountIcon /> },
    { id: 'scanning', label: 'Scanning', icon: <ScanIcon /> }
  ];

  if (consentAcceptedAt === undefined) {
    return <div className="sidebar" aria-busy="true" aria-label="Loading ODIN" />;
  }

  if (!consentAcceptedAt) {
    return (
      <ConsentScreen
        onAgree={() => {
          const acceptedAt = new Date().toISOString();
          void browser.storage.sync.set({ odinConsentAcceptedAt: acceptedAt }).then(() => {
            setConsentAcceptedAt(acceptedAt);
          });
        }}
      />
    );
  }

  return (
    <div className="sidebar">
      <header className="sidebar-header">
        <OdinLogo className="logo-mark" playing={pageStatus?.state === 'checking'} />
        <span className="logo-text">ODIN</span>
        <div className="header-actions">
          <ThemeToggle theme={theme} onToggle={toggleTheme} />
        </div>
      </header>

      <ProtectionStatus
        enabled={enabled}
        saved={saved}
        pageStatus={pageStatus}
        onToggle={toggle}
        onDetails={() => setTab('scanning')}
        onRequestAccess={(pattern) => void requestActiveTabAccess(pattern)}
      />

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
          <ScanningTab enabled={enabled} />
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
        <p className="empty-title">Sign in to save checks</p>
        <p className="empty-sub">Protection can run now. Sign in when you want a saved history.</p>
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
        <p className="empty-title">No saved checks yet</p>
        <p className="empty-sub">Supported videos you check will appear here.</p>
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
  const syntheticTikTokUrl = isSyntheticTikTokUrl(entry.url);
  const displayTitle = syntheticTikTokUrl
    ? 'TikTok feed video'
    : historySourceLabel(entry.url, entry.video_uuid);
  const sourceDetail = syntheticTikTokUrl
    ? 'Feed video URL unavailable'
    : historySourceDetail(entry.url, entry.video_uuid);
  const evidenceNote = historyEvidenceNote(entry);
  const coverageLabel = historyCoverageLabel(entry.coverage_status);
  const analysisLabel = historyAnalysisLabel(entry.analysis_status, entry.session_status);
  const href = syntheticTikTokUrl ? null : entry.url;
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
      </div>
      <div className="h-body">
        <div className="h-result-row">
          <span className={`h-verdict vc-${trustLevel}`}>{verdict}</span>
          <span className="h-time">{formatHistoryTime(scannedAtForCheck(entry), groupKey)}</span>
        </div>
        <div className="h-title" title={displayTitle}>
          {displayTitle}
        </div>
        <div className="h-source" title={sourceDetail}>{sourceDetail}</div>
        <div className="h-evidence-row">
          {entry.confidence_score != null ? (
            <span className="h-confidence">{Math.round(entry.confidence_score)}% confidence</span>
          ) : null}
          <span className="h-platform">{platformName}</span>
        </div>
        <details className="h-details">
          <summary>Evidence</summary>
          <dl className="h-evidence-list">
            <div>
              <dt>Status</dt>
              <dd>{analysisLabel}</dd>
            </div>
            <div>
              <dt>Coverage</dt>
              <dd>{coverageLabel}</dd>
            </div>
            <div>
              <dt>Result</dt>
              <dd>{evidenceNote}</dd>
            </div>
          </dl>
        </details>
        <div className="h-footer">
          {href && (
            <a className="h-link" href={href} target="_blank" rel="noreferrer">
              Open
            </a>
          )}
        </div>
      </div>
    </article>
  );
}

function historySourceLabel(url: string | null | undefined, fallback: string): string {
  if (!url) return fallback;
  try {
    const parsed = new URL(url);
    return parsed.hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

function historyEvidenceNote(entry: UserCheckHistoryItem): string {
  if (entry.final_status === 'Deepfake') {
    return 'A previous check found signs of manipulation.';
  }
  if (entry.coverage_status === 'full' && entry.final_status !== 'Deepfake') {
    return 'A full check did not find signs of manipulation.';
  }
  if (entry.coverage_status === 'partial') {
    return 'Only part of this video has been checked.';
  }
  if (entry.analysis_status === 'processing' || entry.session_status === 'processing') {
    return 'The check is still running.';
  }
  if (entry.analysis_status === 'failed' || entry.session_status === 'failed') {
    return 'The previous check did not finish.';
  }
  return 'Saved check details from ODIN.';
}

function historyCoverageLabel(coverage: string | null | undefined): string {
  if (coverage === 'full') return 'Full video';
  if (coverage === 'partial') return 'Partial video';
  if (coverage === 'none') return 'Not checked';
  return 'Unknown';
}

function historyAnalysisLabel(
  analysis: string | null | undefined,
  sessionStatus: string | null | undefined
): string {
  const status = analysis ?? sessionStatus;
  if (status === 'completed') return 'Completed';
  if (status === 'processing' || status === 'pending') return 'Checking';
  if (status === 'paused') return 'Paused';
  if (status === 'failed') return 'Failed';
  if (status === 'interrupted') return 'Stopped';
  return 'Saved';
}

function historySourceDetail(url: string | null | undefined, fallback: string): string {
  if (!url) return fallback;
  try {
    const parsed = new URL(url);
    const path = `${parsed.pathname}${parsed.search}`;
    return path === '/' ? parsed.href : path;
  } catch {
    return url;
  }
}

const LEGEND_ITEMS = [
  {
    trust: 'green',
    label: 'Looks authentic',
    desc: 'No signs of synthetic manipulation were found in the checked video.'
  },
  {
    trust: 'yellow',
    label: 'Still checking',
    desc: 'The check is still running or only part of the video has been reviewed.'
  },
  {
    trust: 'gray',
    label: 'Not checked',
    desc: 'ODIN has not checked this video yet, or the check could not finish.'
  },
  {
    trust: 'red',
    label: 'Likely manipulated',
    desc: 'The check found signs that the video may contain synthetic manipulation.'
  }
] as const;

function ScanningTab({
  enabled
}: {
  enabled: boolean;
}) {
  const platforms = [
    { name: 'YouTube', colorClass: 'dot-yt' },
    { name: 'Twitter / X', colorClass: 'dot-tw' },
    { name: 'TikTok', colorClass: 'dot-tk' }
  ];

  return (
    <div className="tab-panel">
      <div className="scan-summary">
        <h3 className="section-heading">Where checks run</h3>
        <p className="info-text">
          {enabled
            ? 'ODIN checks supported video pages while you browse.'
            : 'Protection is paused. Turn it on from the status bar above.'}
        </p>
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
          ODIN checks video frames and shows a badge when a result is ready.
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
