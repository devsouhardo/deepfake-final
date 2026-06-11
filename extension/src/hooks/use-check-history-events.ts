import { useEffect, useRef } from 'react';
import type { Session } from '@supabase/supabase-js';
import { connectCheckHistoryEvents } from '../lib/backend-api';
import type { UserCheckHistoryItem } from '../lib/backend-api';

const RECONNECT_BASE_MS = 1000;
const RECONNECT_MAX_MS = 30000;

export function useCheckHistoryEvents(
  session: Session | null,
  onCheckUpdated: (item: UserCheckHistoryItem) => void
): void {
  const onCheckUpdatedRef = useRef(onCheckUpdated);
  onCheckUpdatedRef.current = onCheckUpdated;

  useEffect(() => {
    if (!session?.access_token) {
      return;
    }

    let cancelled = false;
    let reconnectAttempt = 0;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let closeStream: (() => void) | null = null;

    const scheduleReconnect = () => {
      if (cancelled) {
        return;
      }
      const delay = Math.min(
        RECONNECT_BASE_MS * 2 ** reconnectAttempt,
        RECONNECT_MAX_MS
      );
      reconnectAttempt += 1;
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        void start();
      }, delay);
    };

    const start = async () => {
      if (cancelled) {
        return;
      }
      try {
        closeStream = await connectCheckHistoryEvents(session.access_token, (item) => {
          reconnectAttempt = 0;
          onCheckUpdatedRef.current(item);
        });
      } catch {
        scheduleReconnect();
      }
    };

    void start();

    return () => {
      cancelled = true;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
      }
      closeStream?.();
    };
  }, [session?.access_token]);
}
