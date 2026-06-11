import { createClient as createSupabaseClient, type SupabaseClient } from '@supabase/supabase-js';
import { SUPABASE_ANON_KEY, SUPABASE_URL } from '../../shared/config';
import { createChromeStorageAdapter } from './storage';

let client: SupabaseClient | null = null;

function requireSupabaseConfig(): { url: string; anonKey: string } {
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
    throw new Error('Missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY');
  }
  return { url: SUPABASE_URL, anonKey: SUPABASE_ANON_KEY };
}

export function createClient(): SupabaseClient {
  if (client) {
    return client;
  }
  const { url, anonKey } = requireSupabaseConfig();
  client = createSupabaseClient(url, anonKey, {
    auth: {
      storage: createChromeStorageAdapter(),
      autoRefreshToken: true,
      persistSession: true,
      detectSessionInUrl: false
    }
  });
  return client;
}
