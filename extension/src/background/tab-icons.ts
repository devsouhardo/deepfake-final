export type IconTrust = 'green' | 'yellow' | 'red' | 'gray' | 'unknown';

const TAB_TRUST_STORAGE_KEY = 'odinTabTrust';

type StoredTabTrust = Record<string, IconTrust>;

async function readTabTrust(): Promise<StoredTabTrust> {
  const data = await browser.storage.session.get(TAB_TRUST_STORAGE_KEY);
  const stored = data[TAB_TRUST_STORAGE_KEY];
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) {
    return {};
  }

  return Object.fromEntries(
    Object.entries(stored).filter(([, trust]) =>
      trust === 'green' || trust === 'yellow' || trust === 'red' || trust === 'gray' || trust === 'unknown'
    )
  ) as StoredTabTrust;
}

async function writeTabTrust(tabId: number, trust: IconTrust): Promise<void> {
  const stored = await readTabTrust();
  stored[String(tabId)] = trust;
  await browser.storage.session.set({ [TAB_TRUST_STORAGE_KEY]: stored });
}

async function deleteTabTrust(tabId: number): Promise<void> {
  const stored = await readTabTrust();
  delete stored[String(tabId)];
  await browser.storage.session.set({ [TAB_TRUST_STORAGE_KEY]: stored });
}

if (typeof browser !== 'undefined' && browser.tabs?.onRemoved) {
  browser.tabs.onRemoved.addListener((tabId) => {
    void deleteTabTrust(tabId).catch(() => {});
  });
}

export async function updateTabIcon(tabId: number | undefined, trust: IconTrust): Promise<void> {
  if (typeof tabId !== 'number') {
    return;
  }

  const stored = await readTabTrust();
  const prev = stored[String(tabId)] ?? 'unknown';
  const next = mergeTrust(prev, trust);
  await setTabIconTrust(tabId, next);
}

export async function setTabIconTrust(tabId: number | undefined, trust: IconTrust): Promise<void> {
  if (typeof tabId !== 'number') {
    return;
  }

  await writeTabTrust(tabId, trust);

  try {
    await browser.action.setBadgeText({ tabId, text: '' });
    if (trust === 'unknown') {
      return;
    }

    await browser.action.setTitle({
      tabId,
      title:
        trust === 'green'
          ? 'ODIN: Verified Human'
          : trust === 'yellow'
            ? 'ODIN: Likely Human'
            : trust === 'gray'
              ? 'ODIN: Neutral (Unverified)'
              : 'ODIN: Synthetic Suspected'
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message.includes('No tab with id')) {
      await deleteTabTrust(tabId);
      return;
    }
    throw err;
  }
}

function mergeTrust(prev: IconTrust, next: IconTrust): IconTrust {
  const score = (value: IconTrust): number => {
    if (value === 'red') return 3;
    if (value === 'yellow') return 2;
    if (value === 'green') return 1;
    if (value === 'gray') return 0.5;
    return 0;
  };

  return score(next) >= score(prev) ? next : prev;
}
