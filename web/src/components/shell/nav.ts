import type { LucideIcon } from 'lucide-react';
import { useSyncExternalStore } from 'react';
import type { Text } from '@/lib/i18n';

export interface NavItem {
  key: string;
  label: Text;
  icon: LucideIcon;
  to: string;
  /** Match the path exactly (area index links). */
  end?: boolean;
  badge?: Text;
  /** Open in a new browser tab as a full page load (server routes such as signed SSO links). */
  newTab?: boolean;
}

export interface NavSection {
  key: string;
  /** Section heading (omit for the top block, e.g. Dashboard / Beranda). */
  label?: Text;
  icon?: LucideIcon;
  items: NavItem[];
}

// ---- sidebar collapsed state (desktop), persisted per device
const KEY = 'kp-sidebar-collapsed';
let collapsed = (() => {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
})();
const listeners = new Set<() => void>();
export function setSidebarCollapsed(v: boolean) {
  collapsed = v;
  try {
    localStorage.setItem(KEY, v ? '1' : '0');
  } catch {
    /* ignore */
  }
  listeners.forEach((l) => l());
}
export function useSidebarCollapsed() {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => collapsed,
  );
}

// ---- collapsed sections (accordion state), persisted per area
// Every group starts EXPANDED and only the groups the user collapsed are remembered, so a group that
// appears later (new module, new permission, a role that sees more groups) is never hidden behind a
// collapsed heading. (The old "first 3 groups open" default hid e.g. Log & Audit for every role.)
export function readClosedSections(area: string): string[] {
  try {
    const v = localStorage.getItem(`kp-nav-closed-${area}`);
    const list = v ? (JSON.parse(v) as unknown) : [];
    return Array.isArray(list) ? list.filter((k): k is string => typeof k === 'string') : [];
  } catch {
    return [];
  }
}
export function writeClosedSections(area: string, keys: string[]) {
  try {
    localStorage.setItem(`kp-nav-closed-${area}`, JSON.stringify(keys));
    localStorage.removeItem(`kp-nav-open-${area}`); // legacy key (open list)
  } catch {
    /* ignore */
  }
}

// ---- command palette open state
let paletteOpen = false;
const paletteListeners = new Set<() => void>();
export function setPaletteOpen(v: boolean) {
  paletteOpen = v;
  paletteListeners.forEach((l) => l());
}
export function usePaletteOpen() {
  return useSyncExternalStore(
    (cb) => {
      paletteListeners.add(cb);
      return () => paletteListeners.delete(cb);
    },
    () => paletteOpen,
  );
}
