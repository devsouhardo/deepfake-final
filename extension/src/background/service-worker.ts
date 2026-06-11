import { registerMessageHandlers } from './message-handlers';
import {
  BACKEND_USER_ID_KEY,
  CHECK_HISTORY_BUMP_KEY,
  PENDING_ACCOUNT_FOCUS_KEY,
  SUPABASE_SESSION_STORAGE_KEY
} from '../shared/storage-keys';

registerMessageHandlers();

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
  area: chrome.storage.StorageArea,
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
  await migrateStorageArea(chrome.storage.sync, LEGACY_SYNC_KEYS);

  const data = await chrome.storage.sync.get('odinEnabled');
  if (typeof data.odinEnabled !== 'boolean') {
    await chrome.storage.sync.set({ odinEnabled: true });
  }

  await migrateStorageArea(chrome.storage.local, LEGACY_LOCAL_KEYS);
}

chrome.runtime.onInstalled.addListener(async () => {
  await migrateLegacyStorageKeys();
  await chrome.action.setBadgeText({ text: '' });
  await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
});
