import type { Session } from '@supabase/supabase-js';
import type { SupabaseSessionPayload } from '../../shared/types';

export function sessionToPayload(session: Session): SupabaseSessionPayload {
  return {
    access_token: session.access_token,
    refresh_token: session.refresh_token,
    expires_at: session.expires_at ?? undefined,
    expires_in: session.expires_in,
    token_type: session.token_type,
    user: session.user
      ? {
          id: session.user.id,
          email: session.user.email ?? undefined,
          phone: session.user.phone ?? undefined
        }
      : undefined
  };
}
