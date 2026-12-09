import { Archive, Database, FolderOpen, Globe, HardDrive, Mail, type LucideIcon } from 'lucide-react';
import type { Msg } from '@/lib/i18n';
import { tm } from '@/lib/i18n';

export interface BackupIncludes {
  files?: boolean;
  mail?: boolean;
  dns?: boolean;
  databases?: { engine: string; name: string }[];
  domains?: string[];
  mailboxes?: number;
}

export interface Backup {
  id: number;
  account_id: number | null;
  username: string;
  primary_domain: string | null;
  type: string;
  kind: string;
  status: 'creating' | 'ready' | 'failed' | string;
  size_bytes: number;
  sha256?: string | null;
  note: string | null;
  error: string | null;
  customer_visible: boolean;
  includes: BackupIncludes | null;
  has_local: boolean;
  has_remote: boolean;
  remote_state: 'none' | 'uploaded' | 'failed' | string;
  destination: { id: number; name: string; type: string } | null;
  created_at: string;
  finished_at: string | null;
  // staff views
  policy_id?: number | null;
  run_id?: number | null;
  created_by?: number | string | null;
  remote_error?: string | null;
  orphan?: boolean;
  orphaned_at?: string | null;
  owner_id?: number | null;
  reseller_id?: number | null;
  restores?: Restore[];
}

export interface RestoreResult {
  files?: { copied: number; skipped: number };
  databases?: { name: string; ok: boolean; error?: string }[];
  mail?: { mailboxes: number; forwarders: number };
  dns?: { zones: number; records: number };
  domains?: { created: number; skipped: number };
  warnings?: string[];
  error?: string;
}

export interface Restore {
  id: number;
  backup_id: number | null;
  account_id: number | null;
  username: string;
  kind: string;
  items: any;
  status: 'queued' | 'running' | 'done' | 'partial' | 'failed' | string;
  job_id: number | null;
  result: RestoreResult | null;
  has_credentials: boolean;
  requested_by?: any;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  log?: string | null;
}

export interface Destination {
  id: number;
  name: string;
  type: 'local' | 'sftp' | 's3' | string;
  config: Record<string, any>;
  has_secret: boolean;
  enabled: boolean;
  reseller_visible: boolean;
  last_test_at: string | null;
  last_test_ok: boolean | null;
  last_test_message: string | null;
  created_at: string;
  updated_at: string;
}

export interface Policy {
  id: number;
  name: string;
  owner: { id: number; username: string; role: string } | null;
  scope: 'all' | 'accounts';
  account_ids: number[];
  exclude_account_ids: number[];
  accounts_count: number;
  type: string;
  schedule: 'daily' | 'weekly' | 'monthly';
  weekday: number | null;
  monthday: number | null;
  time: string;
  retention: number;
  destination: { id: number; name: string; type: string } | null;
  destination_id: number | null;
  keep_local: boolean;
  allow_customer_restore: boolean;
  notify_on_failure: boolean;
  enabled: boolean;
  last_run_at: string | null;
  last_status: string | null;
  next_run_at: string | null;
}

export interface Run {
  id: number;
  policy_id: number | null;
  policy_name: string | null;
  trigger: string;
  status: string;
  total: number;
  ok_count: number;
  failed_count: number;
  bytes: number;
  job_id: number | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  log?: string | null;
  backups?: Backup[];
}

export const hostBase = (accountId: number | string) => `/api/accounts/${accountId}/backups`;
export const ADMIN = '/api/admin/backups';

export const BACKUP_TYPES: { value: string; label: Msg; description: Msg; icon: LucideIcon }[] = [
  { value: 'full', label: { id: 'Lengkap', en: 'Full' }, description: { id: 'File website, email, database, dan pengaturan DNS.', en: 'Website files, email, databases and DNS settings.' }, icon: HardDrive },
  { value: 'files', label: { id: 'File website', en: 'Website files' }, description: { id: 'Isi folder home Anda, tanpa email.', en: 'Your home folder, without email.' }, icon: FolderOpen },
  { value: 'databases', label: { id: 'Database', en: 'Databases' }, description: { id: 'Salinan database MariaDB dan PostgreSQL.', en: 'MariaDB and PostgreSQL database dumps.' }, icon: Database },
  { value: 'email', label: { id: 'Email', en: 'Email' }, description: { id: 'Kotak surat, email masuk, dan penerusan.', en: 'Mailboxes, stored mail and forwarders.' }, icon: Mail },
  { value: 'dns', label: { id: 'Zona DNS', en: 'DNS zones' }, description: { id: 'Hanya catatan DNS domain Anda.', en: 'Only the DNS records of your domains.' }, icon: Globe },
];

export const TYPE_LABEL: Record<string, Msg> = Object.fromEntries(BACKUP_TYPES.map((x) => [x.value, x.label]));
export const typeLabel = (v: string) => (TYPE_LABEL[v] ? tm(TYPE_LABEL[v]) : v);
export const typeIcon = (v: string): LucideIcon => BACKUP_TYPES.find((x) => x.value === v)?.icon ?? Archive;

export const KIND_LABEL: Record<string, Msg> = {
  manual: { id: 'Manual', en: 'Manual' },
  scheduled: { id: 'Terjadwal', en: 'Scheduled' },
  uploaded: { id: 'Unggahan', en: 'Uploaded' },
  import: { id: 'Impor', en: 'Import' },
};
export const kindLabel = (v: string) => (KIND_LABEL[v] ? tm(KIND_LABEL[v]) : v);

export const RESTORE_KIND_LABEL: Record<string, Msg> = {
  full: { id: 'Pemulihan penuh', en: 'Full restore' },
  files: { id: 'File website', en: 'Website files' },
  databases: { id: 'Database', en: 'Databases' },
  email: { id: 'Email', en: 'Email' },
  dns: { id: 'DNS', en: 'DNS' },
  file: { id: 'File pilihan', en: 'Selected files' },
  database: { id: 'Satu database', en: 'Single database' },
  account: { id: 'Akun terhapus', en: 'Terminated account' },
  import: { id: 'Impor cPanel', en: 'cPanel import' },
};
export const restoreKindLabel = (v: string) => (RESTORE_KIND_LABEL[v] ? tm(RESTORE_KIND_LABEL[v]) : v);

export const WEEKDAYS: Msg[] = [
  { id: 'Minggu', en: 'Sunday' }, { id: 'Senin', en: 'Monday' }, { id: 'Selasa', en: 'Tuesday' }, { id: 'Rabu', en: 'Wednesday' },
  { id: 'Kamis', en: 'Thursday' }, { id: 'Jumat', en: 'Friday' }, { id: 'Sabtu', en: 'Saturday' },
];

export function scheduleText(p: Pick<Policy, 'schedule' | 'weekday' | 'monthday' | 'time'>, isId: boolean): string {
  if (p.schedule === 'daily') return isId ? `Setiap hari, ${p.time}` : `Every day, ${p.time}`;
  if (p.schedule === 'weekly') {
    const d = WEEKDAYS[p.weekday ?? 0] ?? WEEKDAYS[0];
    return isId ? `Setiap ${d.id}, ${p.time}` : `Every ${d.en}, ${p.time}`;
  }
  return isId ? `Tanggal ${p.monthday ?? 1} tiap bulan, ${p.time}` : `Day ${p.monthday ?? 1} of each month, ${p.time}`;
}

/** Browser download of an API URL (content-disposition: attachment). */
export function startDownload(url: string, filename?: string): void {
  const a = document.createElement('a');
  a.href = url;
  if (filename) a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

export const itemsOf = <T,>(d: any): T[] => (Array.isArray(d) ? d : Array.isArray(d?.items) ? d.items : []);
