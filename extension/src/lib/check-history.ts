import type { TrustLevel } from '../shared/types';
import { platformLabelFromUuid } from '../shared/platform';
import { trustLevelForVerdict, verdictLabelForFinalStatus } from '../shared/trust';
import type { UserCheckHistoryItem } from './backend-api';

export { platformLabelFromUuid };

/** Synthetic TikTok feed URLs preserve scanning IDs but do not identify a real post. */
export function isSyntheticTikTokUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return (
      (parsed.hostname === 'www.tiktok.com' || parsed.hostname === 'tiktok.com') &&
      /^\/@unknown\/video\/\d+$/i.test(parsed.pathname)
    );
  } catch {
    return false;
  }
}

export function upsertHistoryCheck(
  checks: UserCheckHistoryItem[],
  item: UserCheckHistoryItem
): UserCheckHistoryItem[] {
  const byId = checks.findIndex((entry) => entry.id === item.id);
  if (byId >= 0) {
    const next = [...checks];
    next[byId] = item;
    return next;
  }

  const bySession = checks.findIndex(
    (entry) => entry.video_uuid === item.video_uuid && entry.started_at === item.started_at
  );
  if (bySession >= 0) {
    const next = [...checks];
    next[bySession] = item;
    return next;
  }

  return [item, ...checks];
}

const TERMINAL_CHECK_RESULTS = new Set(['Deepfake', 'Real', 'Not Sure']);

/** Prefer global check_first verdict over stale per-session snapshots. */
export function resolvedCheckResult(item: UserCheckHistoryItem): string | null {
  const final = item.final_status;
  const shown = item.result_shown;
  const coverage = item.coverage_status ?? null;

  if (final === 'Deepfake') {
    return 'Deepfake';
  }

  if (final && TERMINAL_CHECK_RESULTS.has(final)) {
    return final;
  }

  if (coverage === 'full') {
    return 'Real';
  }

  if (shown && (TERMINAL_CHECK_RESULTS.has(shown) || shown === 'Partial Clean')) {
    return shown;
  }

  if (coverage === 'partial') {
    return shown ?? 'Partial Clean';
  }

  return shown ?? final;
}

export function trustLevelForCheck(item: UserCheckHistoryItem): TrustLevel {
  if (item.final_status === 'Deepfake') {
    return 'red';
  }
  if (item.coverage_status === 'full' && item.final_status !== 'Deepfake') {
    return 'green';
  }

  const resolved = resolvedCheckResult(item);
  return trustLevelForVerdict(resolved, {
    analysisStatus: item.analysis_status ?? undefined,
    sessionStatus: item.session_status
  });
}

export function verdictLabelForCheck(item: UserCheckHistoryItem): string {
  if (item.final_status === 'Deepfake') {
    return 'Likely manipulated';
  }
  if (item.coverage_status === 'full' && item.final_status !== 'Deepfake') {
    return 'Looks authentic';
  }

  const resolved = resolvedCheckResult(item);
  if (resolved === 'Partial Clean') {
    return 'Partly checked';
  }
  if (resolved && TERMINAL_CHECK_RESULTS.has(resolved)) {
    if (resolved === 'Real') return 'Looks authentic';
    if (resolved === 'Deepfake') return 'Likely manipulated';
    if (resolved === 'Not Sure') return 'Still checking';
  }
  if (item.coverage_status === 'partial') {
    return 'Partly checked';
  }

  return verdictLabelForFinalStatus(resolved, { sessionStatus: item.session_status });
}

export function scannedAtForCheck(item: UserCheckHistoryItem): string {
  return item.ended_at ?? item.started_at;
}

export type HistoryTimeGroup = {
  key: string;
  label: string;
  items: UserCheckHistoryItem[];
};

function sameCalendarDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

function bucketForTimestamp(
  ts: number,
  nowMs: number
): { key: string; label: string; sortOrder: number } {
  const oneHourAgo = nowMs - 60 * 60 * 1000;
  if (ts >= oneHourAgo) {
    return { key: 'last-hour', label: 'Last hour', sortOrder: 0 };
  }

  const date = new Date(ts);
  const now = new Date(nowMs);
  const yesterday = new Date(nowMs);
  yesterday.setDate(yesterday.getDate() - 1);

  if (sameCalendarDay(date, now)) {
    return { key: 'today', label: 'Today', sortOrder: 1 };
  }
  if (sameCalendarDay(date, yesterday)) {
    return { key: 'yesterday', label: 'Yesterday', sortOrder: 2 };
  }

  const dateKey = date.toISOString().slice(0, 10);
  const label = date.toLocaleDateString(undefined, {
    weekday: 'long',
    month: 'short',
    day: 'numeric'
  });
  return { key: `day-${dateKey}`, label, sortOrder: 3 };
}

export function groupChecksByTime(checks: UserCheckHistoryItem[]): HistoryTimeGroup[] {
  const nowMs = Date.now();
  const groups = new Map<string, HistoryTimeGroup & { sortOrder: number }>();

  for (const check of checks) {
    const at = new Date(scannedAtForCheck(check)).getTime();
    if (Number.isNaN(at)) {
      continue;
    }
    const bucket = bucketForTimestamp(at, nowMs);
    let group = groups.get(bucket.key);
    if (!group) {
      group = { key: bucket.key, label: bucket.label, items: [], sortOrder: bucket.sortOrder };
      groups.set(bucket.key, group);
    }
    group.items.push(check);
  }

  return [...groups.values()]
    .sort((a, b) => {
      if (a.sortOrder !== b.sortOrder) {
        return a.sortOrder - b.sortOrder;
      }
      return b.key.localeCompare(a.key);
    })
    .map(({ key, label, items }) => ({ key, label, items }));
}

export function formatHistoryTime(iso: string, groupKey: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    return '';
  }
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (groupKey === 'last-hour') {
    const mins = Math.max(0, Math.floor((Date.now() - d.getTime()) / 60000));
    if (mins < 1) return 'Just now';
    if (mins === 1) return '1 min ago';
    if (mins < 60) return `${mins} min ago`;
  }
  if (groupKey === 'today' || groupKey === 'yesterday') {
    return time;
  }
  return `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${time}`;
}
