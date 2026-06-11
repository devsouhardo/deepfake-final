import type { SupportedStorage } from '@supabase/supabase-js';

const SUPABASE_AUTH_STORAGE_KEY = 'odinSupabaseAuthStorage';

export function createChromeStorageAdapter(): SupportedStorage {
  return {
    getItem: async (key: string) => {
      const data = await chrome.storage.local.get(SUPABASE_AUTH_STORAGE_KEY);
      const store = (data[SUPABASE_AUTH_STORAGE_KEY] as Record<string, string> | undefined) ?? {};
      return store[key] ?? null;
    },
    setItem: async (key: string, value: string) => {
      const data = await chrome.storage.local.get(SUPABASE_AUTH_STORAGE_KEY);
      const store = (data[SUPABASE_AUTH_STORAGE_KEY] as Record<string, string> | undefined) ?? {};
      store[key] = value;
      await chrome.storage.local.set({ [SUPABASE_AUTH_STORAGE_KEY]: store });
    },
    removeItem: async (key: string) => {
      const data = await chrome.storage.local.get(SUPABASE_AUTH_STORAGE_KEY);
      const store = (data[SUPABASE_AUTH_STORAGE_KEY] as Record<string, string> | undefined) ?? {};
      delete store[key];
      await chrome.storage.local.set({ [SUPABASE_AUTH_STORAGE_KEY]: store });
    }
  };
}
