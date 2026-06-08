import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { getUserCheckHistoryAll, type UserCheckHistoryItem } from '../lib/backend-api';
import { isBackendUnreachableError, friendlyHistoryError } from '../lib/onboarding-errors';

export const HISTORY_PAGE_SIZE = 20;
const CHECK_HISTORY_BUMP_KEY = 'veriCheckHistoryBump';
const HISTORY_REFRESH_DEBOUNCE_MS = 400;
const HISTORY_FINAL_REFRESH_DELAY_MS = 2000;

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

  const refetch = useCallback(() => {
    void loadAll(false);
  }, [loadAll]);

  const refetchFresh = useCallback(() => {
    void loadAll(true);
  }, [loadAll]);

  useEffect(() => {
    if (!session?.access_token) {
      return;
    }

    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    let finalRefreshTimer: ReturnType<typeof setTimeout> | null = null;

    const runRefresh = () => {
      setPage(1);
      void loadAll(true);
    };

    const scheduleRefresh = () => {
      if (debounceTimer) {
        clearTimeout(debounceTimer);
      }
      debounceTimer = setTimeout(runRefresh, HISTORY_REFRESH_DEBOUNCE_MS);
    };

    const scheduleFinalRefresh = () => {
      if (finalRefreshTimer) {
        clearTimeout(finalRefreshTimer);
      }
      finalRefreshTimer = setTimeout(runRefresh, HISTORY_FINAL_REFRESH_DELAY_MS);
    };

    const onStorageChanged = (
      changes: Record<string, chrome.storage.StorageChange>,
      area: string
    ) => {
      if (area === 'local' && changes[CHECK_HISTORY_BUMP_KEY]?.newValue != null) {
        scheduleRefresh();
      }
    };

    const onRuntimeMessage = (message: unknown) => {
      if (
        message &&
        typeof message === 'object' &&
        (message as { type?: string }).type === 'CHECK_HISTORY_UPDATED'
      ) {
        scheduleRefresh();
        if ((message as { final?: boolean }).final) {
          scheduleFinalRefresh();
        }
      }
    };

    chrome.storage.onChanged.addListener(onStorageChanged);
    chrome.runtime.onMessage.addListener(onRuntimeMessage);
    return () => {
      if (debounceTimer) {
        clearTimeout(debounceTimer);
      }
      if (finalRefreshTimer) {
        clearTimeout(finalRefreshTimer);
      }
      chrome.storage.onChanged.removeListener(onStorageChanged);
      chrome.runtime.onMessage.removeListener(onRuntimeMessage);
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
    refresh,
    refetch,
    refetchFresh
  };
}
