'use client';

import { useCallback } from 'react';

export type Theme = 'light' | 'dark';

const STORAGE_KEY = 'oddoreve-theme';

/**
 * Light/dark theme. The current theme lives on <html class="dark"> (set before first paint by
 * the script in layout.tsx), so it is read from there instead of being copied into React state.
 */
export function useTheme() {
  const setTheme = useCallback((newTheme: Theme) => {
    try {
      localStorage.setItem(STORAGE_KEY, newTheme);
    } catch {}
    document.documentElement.classList.toggle('dark', newTheme === 'dark');
  }, []);

  const toggleTheme = useCallback(() => {
    setTheme(document.documentElement.classList.contains('dark') ? 'light' : 'dark');
  }, [setTheme]);

  return { setTheme, toggleTheme };
}
