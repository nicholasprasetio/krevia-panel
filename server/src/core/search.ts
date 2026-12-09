/**
 * Global search registry (Ctrl+K command palette). Modules register providers that return
 * results the current user is allowed to see. Wired to GET /api/search?q= by the platform module.
 */
import type { SessionUser } from './types.ts';

export interface SearchItem {
  /** e.g. 'account', 'domain', 'user', 'email', 'database', 'ticket' */
  type: string;
  title: string;
  subtitle?: string;
  /** web UI path, e.g. /admin/accounts/3 or /hosting/3/email */
  url: string;
}

export type SearchProvider = (user: SessionUser, query: string) => SearchItem[] | Promise<SearchItem[]>;
const providers = new Map<string, SearchProvider>();

export function registerSearchProvider(name: string, fn: SearchProvider) {
  providers.set(name, fn);
}

export async function search(user: SessionUser, query: string, limit = 30): Promise<SearchItem[]> {
  const q = query.trim();
  if (q.length < 2) return [];
  const out: SearchItem[] = [];
  for (const [name, fn] of providers) {
    try {
      out.push(...(await fn(user, q)).slice(0, 10));
    } catch (err) {
      console.error(`[search ${name}]`, err);
    }
  }
  return out.slice(0, limit);
}
