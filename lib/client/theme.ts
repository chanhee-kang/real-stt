'use client';

import { useSyncExternalStore } from 'react';

const KEY = 'lt.theme';
const EVENT = 'lt-theme';

export type ThemeName = 'light' | 'dark';

function subscribe(onStoreChange: () => void): () => void {
  window.addEventListener('storage', onStoreChange);
  window.addEventListener(EVENT, onStoreChange);
  return () => {
    window.removeEventListener('storage', onStoreChange);
    window.removeEventListener(EVENT, onStoreChange);
  };
}

function readTheme(): ThemeName {
  const stored = localStorage.getItem(KEY);
  if (stored === 'dark') return 'dark';
  // Default: light-professional desk. Dark is opt-in.
  return 'light';
}

export function applyTheme(theme: ThemeName): void {
  document.documentElement.dataset.theme = theme;
}

export function useTheme(): [ThemeName, (next: ThemeName) => void] {
  const theme = useSyncExternalStore(subscribe, readTheme, (): ThemeName => 'light');
  const setTheme = (next: ThemeName) => {
    localStorage.setItem(KEY, next);
    applyTheme(next);
    window.dispatchEvent(new Event(EVENT));
  };
  return [theme, setTheme];
}
