import { useCallback, useEffect, useState } from 'react';

export type Theme = 'light' | 'dark';

const STORAGE_KEY = 'veriTheme';
const MIRROR_KEY = 'veriTheme';

function systemTheme(): Theme {
  if (typeof window === 'undefined') {
    return 'dark';
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function readStoredTheme(): Theme {
  try {
    const mirrored = localStorage.getItem(MIRROR_KEY);
    if (mirrored === 'light' || mirrored === 'dark') {
      return mirrored;
    }
  } catch {
    /* ignore */
  }
  return systemTheme();
}

export function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem(MIRROR_KEY, theme);
  } catch {
    /* ignore */
  }
}

export function useTheme() {
  const [theme, setThemeState] = useState<Theme>(() => readStoredTheme());

  useEffect(() => {
    applyTheme(theme);
    void chrome.storage.local.set({ [STORAGE_KEY]: theme });
  }, [theme]);

  useEffect(() => {
    void chrome.storage.local.get(STORAGE_KEY).then((data) => {
      const stored = data[STORAGE_KEY];
      if (stored === 'light' || stored === 'dark') {
        setThemeState(stored);
        applyTheme(stored);
      }
    });
  }, []);

  const toggleTheme = useCallback(() => {
    setThemeState((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  return { theme, toggleTheme, setTheme: setThemeState };
}
