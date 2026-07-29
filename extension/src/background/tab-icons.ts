export type IconTrust = 'green' | 'yellow' | 'red' | 'gray' | 'unknown';

const tabTrust = new Map<number, IconTrust>();

export async function updateTabIcon(tabId: number | undefined, trust: IconTrust): Promise<void> {
  if (typeof tabId !== 'number') {
    return;
  }

  const prev = tabTrust.get(tabId) ?? 'unknown';
  const next = mergeTrust(prev, trust);
  await setTabIconTrust(tabId, next);
}

export async function setTabIconTrust(tabId: number | undefined, trust: IconTrust): Promise<void> {
  if (typeof tabId !== 'number') {
    return;
  }

  tabTrust.set(tabId, trust);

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
      tabTrust.delete(tabId);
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
