import { toast } from 'sonner';
import { confirm } from '@/components/ui';
import { ApiError, errorMessage } from '@/lib/api';
import { t, tm, type Msg } from '@/lib/i18n';
import { hasPage } from '@/lib/modules';

export type { Msg };

export const txt = (v: Msg | string | null | undefined): string => (v == null ? '' : tm(v));

/** Run an action and show errors as a toast (for buttons outside forms). */
export async function safe<T>(fn: () => Promise<T>): Promise<T | undefined> {
  try {
    return await fn();
  } catch (e) {
    if (!(e as { __toasted?: boolean }).__toasted) toast.error(errorMessage(e));
    return undefined;
  }
}

/**
 * Some endpoints answer 409 "resend with force/confirm" when an action could lock the admin out.
 * Ask the human, then resend with the flag. Returns undefined when the user backs out.
 */
export async function withForce<T>(
  run: (force: boolean) => Promise<T>,
  opts: { title: Msg | string; confirmLabel: Msg | string },
): Promise<T | undefined> {
  try {
    return await run(false);
  } catch (e) {
    if (e instanceof ApiError && e.status === 409 && /\b(force|confirm)\b/i.test(e.message)) {
      let msg = e.message.replace(/[,;]?\s*(atau |or )?(Kirim ulang|Resend)[^.]*\.?\s*$/i, '').trim();
      if (msg && !/[.!?]$/.test(msg)) msg += '.';
      const ok = await confirm({ title: opts.title, description: msg, danger: true, confirmLabel: opts.confirmLabel });
      if (!ok) return undefined;
      return run(true);
    }
    throw e;
  }
}

/** Server check links are absolute panel paths; some point to other modules or old spellings. */
export function resolveLink(link: string | null | undefined): string | null {
  if (!link) return null;
  let l = link;
  if (l.startsWith('/me/')) l = '/account/' + l.slice(4);
  const m = /^\/(admin|account)\/(.*)$/.exec(l);
  if (m) return hasPage(m[1] as 'admin' | 'account', m[2]) ? l : null;
  const h = /^\/hosting\/\d+\/(.*)$/.exec(l);
  if (h) return hasPage('hosting', h[1]) ? l : null;
  return l;
}

export interface Check {
  key: string;
  status: 'ok' | 'warn' | 'fail' | 'info';
  title: Msg;
  detail: Msg;
  link: string | null;
  severity?: 'critical' | 'high' | 'medium' | 'low' | 'info';
  weight?: number;
  fix?: { key: string; label: Msg } | null;
}

export interface Scan {
  id: number;
  scope: 'account' | 'all';
  account_id: number | null;
  account: string | null;
  trigger: 'manual' | 'schedule';
  status: string;
  job_id: number | null;
  accounts_scanned: number;
  files_scanned: number;
  infected: number;
  error: string | null;
  started_at: string | null;
  finished_at: string | null;
  created_at: string;
}

export interface Threat {
  id: number;
  account: { id: number; username: string } | null;
  path: string;
  relative_path: string;
  signature: string;
  size: number;
  status: 'found' | 'quarantined' | 'deleted' | 'ignored' | 'restored' | string;
  found_at: string;
  handled_at: string | null;
  scan_id: number | null;
}

export const SEC_PURPOSE: Record<string, Msg> = {
  training: { id: 'Pelatihan AI', en: 'AI training' },
  assistant: { id: 'Asisten AI', en: 'AI assistant' },
  search: { id: 'Pencarian AI', en: 'AI search' },
};

export const DOMAIN_TYPE: Record<string, Msg> = {
  primary: { id: 'Utama', en: 'Primary' },
  addon: { id: 'Addon', en: 'Addon' },
  subdomain: { id: 'Subdomain', en: 'Subdomain' },
  alias: { id: 'Alias', en: 'Alias' },
  parked: { id: 'Parkir', en: 'Parked' },
};
export const domainType = (v: string) => (DOMAIN_TYPE[v] ? tm(DOMAIN_TYPE[v]) : v);

export const dash = (v: unknown) => (v === null || v === undefined || v === '' ? '-' : String(v));
export const tt = t;
