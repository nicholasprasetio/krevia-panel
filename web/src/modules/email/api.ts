import { useApi } from '@/lib/query';
import { useAccountId } from '@/lib/modules';
import { t } from '@/lib/i18n';
import { api, ApiError } from '@/lib/api';

export interface Mailbox {
  id: number; address: string; local: string; domain: string; domain_id: number;
  quota_mb: number; usage_mb: number; usage_percent: number; message_count: number;
  login_enabled: boolean; incoming_enabled: boolean; outgoing_enabled: boolean;
  has_autoresponder: boolean; filters_count: number; usage_updated_at?: string | null; created_at?: string;
}
export interface AdminMailbox extends Mailbox { account_id: number; account_username: string; account_domain: string }
export interface Forwarder {
  id: number; type: 'address' | 'domain'; source: string; domain: string; local: string;
  destinations: string[]; target_domain: string | null; created_at?: string;
}
export interface DefaultAddress {
  domain_id: number; domain: string; action: 'reject' | 'forward' | 'discard';
  target: string | null; message: string | null; domain_forwarder: boolean;
}
export type RoutingMode = 'auto' | 'local' | 'remote' | 'backup';
export interface Routing {
  domain_id: number; domain: string; routing: RoutingMode; detected: 'local' | 'remote' | 'backup';
  detected_at?: string | null; effective: 'local' | 'remote' | 'backup'; mailboxes: number;
}
export interface RoutingDetect extends Routing { mx: { host: string; priority: number; ip: string | null; local: boolean }[]; source: 'zone' | 'dns' | 'default' }
export interface Autoresponder {
  id: number; mailbox_id: number; address: string; enabled: boolean; status: 'active' | 'scheduled' | 'expired' | 'disabled';
  subject: string; body: string; interval_days: number; start_at: string | null; end_at: string | null;
}
export interface Condition { field: string; header?: string; op: string; value: string }
export interface FilterAction { type: string; value?: string; copy?: boolean }
export interface MailFilter {
  id: number; mailbox_id: number; name: string; position: number; enabled: boolean;
  match_mode: 'all' | 'any'; conditions: Condition[]; actions: FilterAction[];
}
export interface MailingList {
  id: number; address: string; local: string; domain: string; domain_id: number; title: string; description: string;
  owner_email: string; post_policy: 'members' | 'anyone' | 'owner'; reply_to: 'list' | 'sender';
  subject_prefix: string; enabled: boolean; members_count: number; created_at?: string;
}
export interface ListMember { id: number; list_id: number; email: string; name: string; created_at?: string }
export interface Overview {
  mailboxes: { used: number; limit: number }; forwarders: { used: number; limit: number }; lists: { used: number; limit: number };
  autoresponders: number; filters: number; quota_per_mailbox_max_mb: number; default_quota_mb: number;
  disk_used_mb: number; disk_allocated_mb: number;
  domains: { domain_id: number; domain: string; type: string; routing: string; effective_routing: string; mailboxes: number; forwarders: number; lists: number }[];
  features: Record<string, boolean>; webmail_url: string; mail_host: string;
}
export interface UsageRow { id: number; address: string; usage_mb: number; quota_mb: number; usage_percent: number; message_count: number; updated_at?: string | null }
export interface UsageResponse { items: UsageRow[]; total_mb: number; quota_total_mb: number }
export interface ClientConfig {
  address: string; username: string; domain: string; hostname: string; alternative_hostname?: string;
  imap: ServerInfo; pop3: ServerInfo; smtp: ServerInfo; authentication?: string; note?: { id: string; en: string };
  downloads: { kind: string; url: string }[];
}
export interface ServerInfo { host: string; port: number; security: string; starttls_port: number }

export function useEmailBase() {
  const accountId = useAccountId();
  return { accountId, base: `/api/accounts/${accountId}/email` };
}

export function useOverview() {
  const { base } = useEmailBase();
  return useApi<Overview>(`${base}/overview`);
}

export function useAllMailboxes() {
  const { base } = useEmailBase();
  return useApi<{ items: Mailbox[] }>(`${base}/mailboxes`, { params: { perPage: 200, sort: 'address', order: 'asc' } });
}

/** Opens the webmail of a mailbox in a new tab (URL comes from the API). */
export async function openWebmail(base: string, id: number) {
  const w = window.open('', '_blank');
  try {
    const res = await api<{ url: string }>(`${base}/mailboxes/${id}/webmail`);
    if (w) { w.opener = null; w.location.href = res.url; } else window.open(res.url, '_blank');
  } catch (e) {
    w?.close();
    throw e;
  }
}

/**
 * Show a non-field API error (409 duplicate address, 400 forwarding loop, ...) under the field it is about
 * instead of only in a toast. Returns true when it was handled.
 */
export function apiErrorToField(e: unknown, statuses: number[], set: (msg: string) => void): boolean {
  if (e instanceof ApiError && statuses.includes(e.status) && !Object.keys(e.fields).length) { set(e.message); return true; }
  return false;
}

export const EMAIL_RE = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;

/** Split free text (commas, semicolons, new lines) into trimmed non-empty items. */
export function splitList(s: string): string[] {
  return s.split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean);
}

export const routingLabel = (r: string) =>
  r === 'local' ? t('Server ini', 'This server') : r === 'remote' ? t('Server lain', 'Another server') : r === 'backup' ? t('Cadangan (backup MX)', 'Backup MX') : t('Otomatis', 'Automatic');

/** Parse "email" or "email, Name" lines into API members, dropping duplicates. */
export function parseMembers(s: string): { email: string; name?: string }[] {
  const seen = new Set<string>();
  const out: { email: string; name?: string }[] = [];
  for (const line of s.split(/[\n;]+/)) {
    const raw = line.trim();
    if (!raw) continue;
    const m = raw.match(/^(.*?)\s*<([^>]+)>$/);
    const [email, name] = m ? [m[2].trim(), m[1].trim()] : raw.includes(',') ? [raw.split(',')[0].trim(), raw.split(',').slice(1).join(',').trim()] : [raw, ''];
    const key = email.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name ? { email, name } : { email });
  }
  return out;
}
