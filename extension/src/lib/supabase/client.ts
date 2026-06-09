import { createClient as createSupabaseClient, type SupabaseClient } from '@supabase/supabase-js';
import { createChromeStorageAdapter } from './storage';

let client: SupabaseClient | null = null;

function requireSupabaseConfig(): { url: string; anonKey: string } {
  const url = import.meta.env.VITE_SUPABASE_URL?.trim() ?? '';
  const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY?.trim() ?? '';
  if (!url || !anonKey) {
    throw new Error('Missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY');
  }
  return { url, anonKey };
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

export function getSupabaseConfig(): { url: string; anonKey: string } | null {
  const url = import.meta.env.VITE_SUPABASE_URL?.trim() ?? '';
  const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY?.trim() ?? '';
  if (!url || !anonKey) {
    return null;
  }
  return { url, anonKey };
}
