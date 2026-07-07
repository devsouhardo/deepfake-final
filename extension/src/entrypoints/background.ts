import { registerMessageHandlers } from '../background/message-handlers';
import {
  BACKEND_USER_ID_KEY,
  CHECK_HISTORY_BUMP_KEY,
  PENDING_ACCOUNT_FOCUS_KEY,
  SUPABASE_SESSION_STORAGE_KEY
} from '../shared/storage-keys';

const LEGACY_SYNC_KEYS: Record<string, string> = {
  veriRealEnabled: 'odinEnabled'
};

const LEGACY_LOCAL_KEYS: Record<string, string> = {
  veriSupabaseSession: SUPABASE_SESSION_STORAGE_KEY,
  veriSupabaseAuthStorage: 'odinSupabaseAuthStorage',
  veriPendingAccountFocus: PENDING_ACCOUNT_FOCUS_KEY,
  veriCheckHistoryBump: CHECK_HISTORY_BUMP_KEY,
  veriBackendUserId: BACKEND_USER_ID_KEY,
  veriTheme: 'odinTheme'
};

async function migrateStorageArea(
  area: Browser.storage.StorageArea,
  migrations: Record<string, string>
): Promise<void> {
  const newKeys = Object.values(migrations);
  const oldKeys = Object.keys(migrations);
  const data = await area.get([...newKeys, ...oldKeys]);

  const toSet: Record<string, unknown> = {};
  const toRemove: string[] = [];

  for (const [oldKey, newKey] of Object.entries(migrations)) {
    if (data[newKey] === undefined && data[oldKey] !== undefined) {
      toSet[newKey] = data[oldKey];
    }
    if (data[oldKey] !== undefined) {
      toRemove.push(oldKey);
    }
  }

  if (Object.keys(toSet).length > 0) {
    await area.set(toSet);
  }
  if (toRemove.length > 0) {
    await area.remove(toRemove);
  }
}

async function migrateLegacyStorageKeys(): Promise<void> {
  await migrateStorageArea(browser.storage.sync, LEGACY_SYNC_KEYS);

  const data = await browser.storage.sync.get('odinEnabled');
  if (typeof data.odinEnabled !== 'boolean') {
    await browser.storage.sync.set({ odinEnabled: true });
  }

  await migrateStorageArea(browser.storage.local, LEGACY_LOCAL_KEYS);
}

export default defineBackground(() => {
  registerMessageHandlers();

  browser.runtime.onInstalled.addListener(async () => {
    await migrateLegacyStorageKeys();
    await browser.action.setBadgeText({ text: '' });
    // Chrome-only; Firefox uses sidebar_action (opened from the sidebar UI).
    await browser.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true });
  });
});
