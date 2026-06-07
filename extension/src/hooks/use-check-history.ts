import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { getUserCheckHistoryAll, type UserCheckHistoryItem } from '../lib/backend-api';
import { isBackendUnreachableError, friendlyHistoryError } from '../lib/onboarding-errors';

export const HISTORY_PAGE_SIZE = 20;

export function useCheckHistory(session: Session | null) {
  const [allChecks, setAllChecks] = useState<UserCheckHistoryItem[]>([]);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
      setLoading(true);
      setError(null);
      try {
        const result = await getUserCheckHistoryAll(session.access_token, bustCache);
        setAllChecks(result.checks);
        const maxPage = Math.max(1, Math.ceil(result.checks.length / HISTORY_PAGE_SIZE));
        setPage((current) => Math.min(current, maxPage));
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Failed to load history';
        setError(friendlyHistoryError(message));
        setAllChecks([]);
      } finally {
        setLoading(false);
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
    refetch
  };
}
