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
      if (cancelled || reconnectTimer) {
        return;
      }
      const ceiling = Math.min(
        RECONNECT_BASE_MS * 2 ** reconnectAttempt,
        RECONNECT_MAX_MS
      );
      // Jitter across [ceiling/2, ceiling): an instance recycling drops every
      // stream at once, and un-jittered backoff would march them all back in
      // lockstep against a service already at its concurrency ceiling.
      const delay = ceiling / 2 + Math.random() * (ceiling / 2);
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
        closeStream = await connectCheckHistoryEvents(
          session.access_token,
          (item) => {
            onCheckUpdatedRef.current(item);
          },
          // The server bounds every stream, so a clean end is the normal case,
          // not a failure — reconnect on it as well as on an error, or updates
          // stop at the first deadline.
          () => {
            closeStream = null;
            scheduleReconnect();
          }
        );
        // A connection that was established is evidence the backend is healthy,
        // even if it carried no events before the deadline. Reset here rather
        // than on each received item, so an idle-but-working stream does not
        // keep escalating the backoff.
        reconnectAttempt = 0;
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
