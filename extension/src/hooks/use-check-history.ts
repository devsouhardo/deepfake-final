import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { getUserCheckHistoryAll, type UserCheckHistoryItem } from '../lib/backend-api';
import { isBackendUnreachableError, friendlyHistoryError } from '../lib/onboarding-errors';
import { CHECK_HISTORY_BUMP_KEY } from '../shared/storage-keys';

export const HISTORY_PAGE_SIZE = 20;
const HISTORY_REFRESH_DEBOUNCE_MS = 400;

export function useCheckHistory(session: Session | null) {
  const [allChecks, setAllChecks] = useState<UserCheckHistoryItem[]>([]);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const loadSeqRef = useRef(0);

  const total = allChecks.length;
  const totalPages = Math.max(1, Math.ceil(total / HISTORY_PAGE_SIZE));

  const checks = useMemo(() => {
    const start = (page - 1) * HISTORY_PAGE_SIZE;
    return allChecks.slice(start, start + HISTORY_PAGE_SIZE);
  }, [allChecks, page]);

  const loadAll = useCallback(
    async (bustCache: boolean) => {
      if (!session?.access_token) {
        setAllChecks([]);
        setError(null);
        return;
      }
      const seq = ++loadSeqRef.current;
      setLoading(true);
      setError(null);
      try {
        const result = await getUserCheckHistoryAll(session.access_token, bustCache);
        if (seq !== loadSeqRef.current) {
          return;
        }
        setAllChecks(result.checks);
        const maxPage = Math.max(1, Math.ceil(result.checks.length / HISTORY_PAGE_SIZE));
        setPage((current) => Math.min(current, maxPage));
      } catch (err) {
        if (seq !== loadSeqRef.current) {
          return;
        }
        const message = err instanceof Error ? err.message : 'Failed to load history';
        setError(friendlyHistoryError(message));
        setAllChecks([]);
      } finally {
        if (seq === loadSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [session?.access_token]
  );

  useEffect(() => {
    if (!session?.access_token) {
      setAllChecks([]);
      setPage(1);
      setError(null);
      return;
    }
    void loadAll(false);
  }, [loadAll, session?.access_token]);

  const goToPage = useCallback((nextPage: number) => {
    setPage((current) => {
      const max = Math.max(1, Math.ceil(allChecks.length / HISTORY_PAGE_SIZE));
      const clamped = Math.min(Math.max(1, nextPage), max);
      return clamped === current ? current : clamped;
    });
  }, [allChecks.length]);

  const refresh = useCallback(() => {
    setPage(1);
    void loadAll(true);
  }, [loadAll]);

  useEffect(() => {
    if (!session?.access_token) {
      return;
    }

    let debounceTimer: ReturnType<typeof setTimeout> | null = null;

    const scheduleRefresh = () => {
      if (debounceTimer) {
        clearTimeout(debounceTimer);
      }
      debounceTimer = setTimeout(() => {
        setPage(1);
        void loadAll(true);
      }, HISTORY_REFRESH_DEBOUNCE_MS);
    };

    const onStorageChanged = (
      changes: Record<string, chrome.storage.StorageChange>,
      area: string
    ) => {
      if (area === 'local' && changes[CHECK_HISTORY_BUMP_KEY]?.newValue != null) {
        scheduleRefresh();
      }
    };

    chrome.storage.onChanged.addListener(onStorageChanged);
    return () => {
      if (debounceTimer) {
        clearTimeout(debounceTimer);
      }
      chrome.storage.onChanged.removeListener(onStorageChanged);
    };
  }, [session?.access_token, loadAll]);

  return {
    checks,
    total,
    page,
    totalPages,
    pageSize: HISTORY_PAGE_SIZE,
    loading,
    error,
    isBackendUnreachable: error ? isBackendUnreachableError(error) : false,
    goToPage,
    refresh
  };
}
