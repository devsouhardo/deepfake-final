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
    if (trust === 'unknown') {
      await chrome.action.setBadgeText({ tabId, text: '' });
      return;
    }

    await chrome.action.setBadgeText({ tabId, text: '●' });
    await chrome.action.setBadgeBackgroundColor({ tabId, color: badgeColor(trust) });
    await chrome.action.setBadgeTextColor({ tabId, color: '#ffffff' });
    await chrome.action.setTitle({
      tabId,
      title:
        trust === 'green'
          ? 'VERI-Real: Verified Human'
          : trust === 'yellow'
            ? 'VERI-Real: Likely Human'
            : trust === 'gray'
              ? 'VERI-Real: Neutral (Unverified)'
              : 'VERI-Real: Synthetic Suspected'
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

function badgeColor(trust: Exclude<IconTrust, 'unknown'>): string {
  if (trust === 'green') return '#10b981';
  if (trust === 'yellow') return '#f59e0b';
  if (trust === 'gray') return '#64748b';
  return '#ef4444';
}
