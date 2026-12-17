'use client';

import { useEffect, useState } from 'react';

export type ThemePreference = 'system' | 'light' | 'dark';

export const THEME_STORAGE_KEY = 'morrow_theme';
const THEME_EVENT = 'morrow-theme-change';
const LIGHT_COLOR = '#f6f1ea';
const DARK_COLOR = '#151311';

export function readThemePreference(): ThemePreference {
  if (typeof window === 'undefined') return 'system';
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (raw === 'light' || raw === 'dark' || raw === 'system') return raw;
  } catch {
    // Ignore storage read errors in restricted WebViews.
  }
  return 'system';
}

export function resolveDarkMode(pref: ThemePreference): boolean {
  if (pref === 'dark') return true;
  if (pref === 'light') return false;
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

export function applyThemePreference(pref: ThemePreference): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (pref === 'light' || pref === 'dark') {
    root.dataset.theme = pref;
  } else {
    delete root.dataset.theme;
  }

  try {
    if (pref === 'system') window.localStorage.removeItem(THEME_STORAGE_KEY);
    else window.localStorage.setItem(THEME_STORAGE_KEY, pref);
  } catch {
    // Ignore storage write errors.
  }

  const isDark = resolveDarkMode(pref);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', isDark ? DARK_COLOR : LIGHT_COLOR);

  window.dispatchEvent(new CustomEvent(THEME_EVENT, { detail: pref }));
}

export function useTheme() {
  const [pref, setPref] = useState<ThemePreference>('system');
  const [isDark, setIsDark] = useState(false);

  useEffect(() => {
    const sync = () => {
      const current = readThemePreference();
      setPref(current);
      setIsDark(resolveDarkMode(current));
    };
    sync();

    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onSystemChange = () => {
      const current = readThemePreference();
      if (current === 'system') applyThemePreference('system');
      setIsDark(resolveDarkMode(current));
    };

    mq.addEventListener('change', onSystemChange);
    window.addEventListener(THEME_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      mq.removeEventListener('change', onSystemChange);
      window.removeEventListener(THEME_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  return {
    theme: pref,
    isDark,
    setTheme: (next: ThemePreference) => applyThemePreference(next),
  };
}
