import type { Msg } from '@/lib/i18n';
import { t } from '@/lib/i18n';

export type Health = 'ok' | 'warning' | 'error' | 'missing' | 'external';

export interface Issue { level: 'error' | 'warning' | 'info'; message: Msg | string }
export interface DnsRecord { purpose: 'dkim' | 'spf' | 'dmarc'; host: string; type: string; value: string }
export interface DkimKey { selector: string; status: 'active' | 'retired' | 'pending'; bits: number; created_at: string; retire_after: string | null }
export interface SpfConfig { a: boolean; mx: boolean; include_server_ip: boolean; includes: string[]; ip4: string[]; ip6: string[]; policy: 'fail' | 'softfail' | 'neutral' }
export interface DmarcConfig { policy: 'none' | 'quarantine' | 'reject'; subdomain_policy: 'none' | 'quarantine' | 'reject' | null; pct: number; rua: string[]; ruf: string[]; adkim: 'r' | 's'; aspf: 'r' | 's' }
export interface DeliverabilityReport {
  domain_id: number;
  domain: string;
  account_id: number;
  zone: { name: string; local: boolean } | null;
  live: boolean;
  mail_server: { hostname: string; ip: string };
  dkim: { status: Health; issues: Issue[]; current: string[]; selector: string | null; bits: number | null; published: boolean; host: string | null; value: string | null; keys: DkimKey[] };
  spf: { status: Health; issues: Issue[]; current: string[]; config: SpfConfig; expected: string };
  dmarc: { status: Health; issues: Issue[]; current: string[]; config: DmarcConfig; expected: string };
  overall: Health;
  records: DnsRecord[];
}
export interface RepairResult { fixed: { item: 'dkim' | 'spf' | 'dmarc'; action: Msg }[]; note: Msg | null; report: DeliverabilityReport }

export interface Delivery {
  id: number;
  queue_id: string;
  message_id: string | null;
  time: string;
  direction: 'inbound' | 'outbound' | 'local' | string;
  from: string | null;
  to: string | null;
  orig_to: string | null;
  status: 'sent' | 'deferred' | 'bounced' | 'rejected' | 'expired' | string;
  relay: string | null;
  delay: number | null;
  dsn: string | null;
  reason: string | null;
  hint: Msg | null;
  size: number | null;
  attempts: number;
  sender_account_id: number | null;
  recipient_account_id: number | null;
  related?: Delivery[];
}
export interface DeliverySummary { sent: number; deferred: number; bounced: number; rejected: number; expired: number }

export const DELIVERY_STATUSES = ['sent', 'deferred', 'bounced', 'rejected', 'expired'] as const;

export function healthLabel(s: string): string {
  switch (s) {
    case 'ok': return t('Sehat', 'Healthy');
    case 'warning': return t('Perlu perhatian', 'Needs attention');
    case 'error': return t('Bermasalah', 'Problem');
    case 'missing': return t('Belum diatur', 'Not set up');
    case 'external': return t('DNS di luar panel', 'External DNS');
    default: return s;
  }
}
export function healthTone(s: string): 'success' | 'warning' | 'danger' | 'neutral' | 'info' {
  return s === 'ok' ? 'success' : s === 'warning' ? 'warning' : s === 'error' ? 'danger' : s === 'external' ? 'info' : 'neutral';
}
export function deliveryLabel(s: string): string {
  switch (s) {
    case 'sent': return t('Terkirim', 'Delivered');
    case 'deferred': return t('Tertunda', 'Delayed');
    case 'bounced': return t('Gagal', 'Bounced');
    case 'rejected': return t('Ditolak', 'Rejected');
    case 'expired': return t('Kedaluwarsa', 'Expired');
    default: return s;
  }
}
export function deliveryTone(s: string): 'success' | 'warning' | 'danger' | 'neutral' {
  return s === 'sent' ? 'success' : s === 'deferred' ? 'warning' : s === 'bounced' || s === 'rejected' ? 'danger' : 'neutral';
}
export function directionLabel(d: string): string {
  return d === 'inbound' ? t('Masuk', 'Incoming') : d === 'outbound' ? t('Keluar', 'Outgoing') : d === 'local' ? t('Antar kotak surat', 'Local') : d;
}

/** One entry per line or comma separated. */
export function splitList(text: string): string[] {
  return text.split(/[\n,;]+/).map((s) => s.trim()).filter(Boolean);
}
export function joinList(list: string[] | null | undefined): string {
  return (list ?? []).join('\n');
}
