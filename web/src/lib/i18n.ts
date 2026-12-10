/**
 * Bilingual UI text. Indonesian is the default language.
 *
 *   t('Simpan', 'Save')                       // inline text
 *   const MSG = { id: 'Akun email', en: 'Email accounts' } satisfies Msg;   // module-level constants
 *   tm(MSG)                                   // render a Msg (or a plain string) in the current locale
 *
 * Call t()/tm() during render (not at module top level) so a language switch updates the text.
 */
import { createContext, createElement, Fragment, useContext, useEffect, useSyncExternalStore, type ReactNode } from 'react';

export type Locale = 'id' | 'en';
export type Msg = { id: string; en: string };
/** Anything a component accepts as text: a Msg, a plain string, or nothing. */
export type Text = Msg | string | null | undefined;

const STORAGE_KEY = 'kp-locale';
let current: Locale = readStored() ?? 'id';
const listeners = new Set<() => void>();

function readStored(): Locale | null {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    return v === 'id' || v === 'en' ? v : null;
  } catch {
    return null;
  }
}

export function getLocale(): Locale {
  return current;
}

/** True when the user picked a language explicitly on this device. */
export function hasStoredLocale(): boolean {
  return readStored() !== null;
}

/**
 * Change the UI language. `persist` stores it on this device and (best-effort) in the user's profile.
 */
export function setLocale(locale: Locale, opts: { persist?: boolean; remote?: boolean } = {}) {
  const { persist = true, remote = persist } = opts;
  if (persist) {
    try {
      localStorage.setItem(STORAGE_KEY, locale);
    } catch {
      /* ignore */
    }
  }
  if (remote) {
    fetch('/api/me/preferences', {
      method: 'PATCH',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', 'x-kp-client': 'web' },
      body: JSON.stringify({ locale }),
    }).catch(() => {});
  }
  if (locale === current) return;
  current = locale;
  document.documentElement.lang = locale;
  listeners.forEach((l) => l());
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** Inline bilingual text: `t('Simpan', 'Save')`. */
export function t(id: string, en: string): string {
  return current === 'en' ? en : id;
}

/** Render a Msg or plain string in the current locale. */
export function tm(msg: Text): string {
  if (msg == null) return '';
  if (typeof msg === 'string') return msg;
  return current === 'en' ? msg.en : msg.id;
}

/** Make a Msg (handy for constants): `msg('Domain', 'Domains')`. */
export function msg(id: string, en: string): Msg {
  return { id, en };
}

/** Subscribe a component to language changes. Returns the current locale. */
export function useLocale(): Locale {
  return useSyncExternalStore(subscribe, getLocale, getLocale);
}

const LocaleCtx = createContext<Locale>('id');

/**
 * Re-renders the whole UI on a language change and keeps <html lang> in sync. Most components call t()/tm() without
 * subscribing, and React skips a provider's unchanged `children`, so the subtree is keyed by locale: a switch remounts
 * it (the query cache and the router live outside, so data and the current page are kept).
 */
export function LocaleProvider({ children }: { children: ReactNode }) {
  const locale = useLocale();
  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);
  return createElement(LocaleCtx.Provider, { value: locale }, createElement(Fragment, { key: locale }, children));
}

export function useLocaleContext() {
  return useContext(LocaleCtx);
}

/** Intl locale tag for the current UI language. */
export function intlLocale(locale: Locale = current): string {
  return locale === 'en' ? 'en-US' : 'id-ID';
}
