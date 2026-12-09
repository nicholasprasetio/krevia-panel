/**
 * Light / dark / system theme. Persisted on this device and (best-effort) in the user's profile.
 *   const { theme, resolved, setTheme, toggle } = useTheme();
 */
import { useSyncExternalStore } from 'react';

export type ThemePref = 'light' | 'dark' | 'system';
const KEY = 'kp-theme';
const listeners = new Set<() => void>();
const mq = typeof window !== 'undefined' ? window.matchMedia('(prefers-color-scheme: dark)') : null;

function read(): ThemePref {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'light' || v === 'dark' || v === 'system' ? v : 'system';
  } catch {
    return 'system';
  }
}

let pref: ThemePref = read();

function resolve(p: ThemePref): 'light' | 'dark' {
  return p === 'system' ? (mq?.matches ? 'dark' : 'light') : p;
}

let resolved = resolve(pref);

function apply() {
  resolved = resolve(pref);
  document.documentElement.classList.toggle('dark', resolved === 'dark');
  listeners.forEach((l) => l());
}

mq?.addEventListener('change', () => {
  if (pref === 'system') apply();
});

export function getTheme(): ThemePref {
  return pref;
}

export function getResolvedTheme(): 'light' | 'dark' {
  return resolved;
}

export function setTheme(next: ThemePref, opts: { remote?: boolean } = {}) {
  pref = next;
  try {
    localStorage.setItem(KEY, next);
  } catch {
    /* ignore */
  }
  apply();
  if (opts.remote !== false) {
    fetch('/api/me/preferences', {
      method: 'PATCH',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', 'x-kp-client': 'web' },
      body: JSON.stringify({ theme: next }),
    }).catch(() => {});
  }
}

/** Use the theme stored in the user's profile when this device has no explicit choice. */
export function adoptProfileTheme(theme: string | null | undefined) {
  try {
    if (localStorage.getItem(KEY)) return;
  } catch {
    return;
  }
  if (theme === 'light' || theme === 'dark' || theme === 'system') {
    pref = theme;
    apply();
  }
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function useTheme() {
  const theme = useSyncExternalStore(subscribe, getTheme, getTheme);
  const res = useSyncExternalStore(subscribe, getResolvedTheme, getResolvedTheme);
  return {
    theme,
    resolved: res,
    setTheme,
    toggle: () => setTheme(res === 'dark' ? 'light' : 'dark'),
  };
}

apply();
