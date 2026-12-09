/** Types and small helpers for the accounts module (docs/api/accounts.md). */
import { toast } from 'sonner';
import { t, tm, type Msg } from '@/lib/i18n';
import { queryClient, useApi } from '@/lib/query';

export interface PersonRef {
  id: number;
  username: string;
  name?: string | null;
  email?: string;
  company?: string | null;
}

export interface AccountListItem {
  id: number;
  username: string;
  primary_domain: string;
  status: string;
  suspend_reason: string | null;
  suspended_at: string | null;
  owner: PersonRef | null;
  reseller: PersonRef | null;
  package: { id: number; name: string } | null;
  php_version: string | null;
  ip_address: string | null;
  shell_access: boolean;
  disk_used_mb: number;
  disk_limit_mb: number;
  inodes_used: number;
  bandwidth_used_mb: number;
  bandwidth_limit_mb: number;
  usage_updated_at: string | null;
  billing_cycle: string | null;
  next_due_date: string | null;
  created_at: string;
}

export interface DomainRow {
  id: number;
  name: string;
  type: string;
  parent_id: number | null;
  document_root: string;
  php_version: string | null;
  ssl_enabled: boolean;
  status: string;
}

export interface AdminAccount {
  id: number;
  username: string;
  primary_domain: string;
  status: string;
  suspend_reason: string | null;
  owner: PersonRef | null;
  reseller: PersonRef | null;
  package: { id: number; name: string } | null;
  php_version: string | null;
  allowed_php_versions: string[];
  ip_address: string | null;
  home_dir: string;
  shell_access: boolean;
  created_at: string;
  next_due_date: string | null;
  limits: Record<string, number>;
  usage: Record<string, number>;
  features: string[];
  server?: { hostname?: string; ns1?: string; ns2?: string };
  notes: string | null;
  overrides: Record<string, number>;
  limit_sources: Record<string, 'override' | 'package'>;
  uid: number;
  gid: number;
  suspended_at: string | null;
  billing_cycle: string | null;
  usage_updated_at: string | null;
  package_detail?: PackageRow | null;
  domains: DomainRow[];
  links: { hosting: string; impersonate: string | null };
}

export interface PackageRow {
  id: number;
  owner_id: number | null;
  name: string;
  description: string | null;
  disk_mb: number;
  bandwidth_mb: number;
  inodes: number;
  max_domains: number;
  max_subdomains: number;
  max_aliases: number;
  max_email_accounts: number;
  email_quota_mb: number;
  max_email_forwarders: number;
  max_mailing_lists: number;
  max_emails_per_hour: number;
  max_databases: number;
  max_ftp_accounts: number;
  max_cron_jobs: number;
  max_apps: number;
  max_backups: number;
  cpu_percent: number;
  memory_mb: number;
  max_processes: number;
  io_weight: number;
  shell_access: boolean;
  disabled_features: string[];
  php_versions: string[];
  price_monthly: number;
  price_yearly: number;
  is_public: boolean;
  sort_order: number;
  created_at: string;
  updated_at: string;
  scope: 'global' | 'reseller';
  owner: PersonRef | null;
  accounts_count: number;
  editable: boolean;
  allowed_php_versions?: string[];
  [key: string]: unknown;
}

export interface Capacity {
  limits: { max_accounts: number; disk_mb: number; bandwidth_mb: number; overselling: boolean };
  allocated: { accounts: number; disk_mb: number; bandwidth_mb: number; unlimited_disk: boolean; unlimited_bandwidth: boolean };
  remaining: { accounts: number | null; disk_mb: number | null; bandwidth_mb: number | null };
}

export interface AccountsMeta {
  server: { ip_address: string; php_versions: string[]; default_php: string; hostname: string; ns1: string; ns2: string };
  ips: { address: string; is_shared: boolean; available: boolean; account_id: number | null; note: string | null }[];
  packages: PackageRow[];
  password_policy: { min_length: number };
  can: Record<'create' | 'edit' | 'suspend' | 'terminate' | 'password' | 'package' | 'limits' | 'impersonate' | 'manage_customers' | 'change_reseller', boolean>;
  resellers?: { id: number; username: string; name: string | null; company: string | null; capacity: Capacity | null }[];
  capacity?: Capacity | null;
}

export interface LimitMeta {
  key: string;
  group: string;
  unit: string;
  label: Msg;
}
export interface FeatureMeta {
  key: string;
  label: Msg;
  description?: Msg;
}
export interface FeaturesMeta {
  groups: { key: string; features: FeatureMeta[] }[];
  limits: LimitMeta[];
  php_versions: string[];
  default_php: string;
}

export interface PackageCheck {
  ok: boolean;
  direction: 'upgrade' | 'downgrade' | 'same' | 'new';
  violations: { key: string; usage_key: string; usage: number; limit: number }[];
  reseller: { ok: boolean; error?: string } | null;
  php_version_will_change: boolean;
  from: { id: number; name: string } | null;
  to: { id: number; name: string };
  can_assign: boolean;
}

export interface BulkResult {
  action: string;
  results: { id: number; username: string; ok: boolean; error?: string }[];
  succeeded: number;
  failed: number;
}

export function useFeaturesMeta() {
  return useApi<FeaturesMeta>('/api/admin/packages/features', { staleTime: 5 * 60_000 });
}
export function useAccountsMeta(resellerId?: number | string | null) {
  return useApi<AccountsMeta>('/api/admin/accounts/meta', { params: resellerId ? { reseller_id: resellerId } : undefined, staleTime: 30_000 });
}

export const LIMIT_GROUP_LABEL: Record<string, Msg> = {
  resources: { id: 'Ruang & trafik', en: 'Space & traffic' },
  domains: { id: 'Domain', en: 'Domains' },
  email: { id: 'Email', en: 'Email' },
  tools: { id: 'Database & alat', en: 'Databases & tools' },
  performance: { id: 'Performa server', en: 'Server performance' },
};

export const FEATURE_GROUP_LABEL: Record<string, Msg> = {
  dns: { id: 'DNS', en: 'DNS' },
  domains: { id: 'Domain', en: 'Domains' },
  files: { id: 'File & FTP', en: 'Files & FTP' },
  email: { id: 'Email', en: 'Email' },
  mailops: { id: 'Email lanjutan', en: 'Advanced email' },
  ssl: { id: 'SSL/TLS', en: 'SSL/TLS' },
  databases: { id: 'Database', en: 'Databases' },
  security: { id: 'Keamanan', en: 'Security' },
  php: { id: 'PHP', en: 'PHP' },
  apps: { id: 'Aplikasi', en: 'Apps' },
  devtools: { id: 'Alat pengembang', en: 'Developer tools' },
  metrics: { id: 'Statistik', en: 'Statistics' },
  backups: { id: 'Cadangan', en: 'Backups' },
  support: { id: 'Bantuan', en: 'Support' },
  billing: { id: 'Tagihan', en: 'Billing' },
};

/** Which counter in `usage` belongs to a limit key (max_domains -> domains). */
export function usageKeyOf(limitKey: string): string {
  return limitKey.startsWith('max_') ? limitKey.slice(4) : limitKey;
}

/** Limit keys that have a live usage counter worth a meter. */
export const METER_KEYS = [
  'disk_mb', 'bandwidth_mb', 'inodes', 'max_domains', 'max_subdomains', 'max_aliases', 'max_email_accounts',
  'max_email_forwarders', 'max_mailing_lists', 'max_databases', 'max_ftp_accounts', 'max_cron_jobs', 'max_apps', 'max_backups',
];

export function limitLabel(meta: LimitMeta | undefined, key: string): string {
  return meta ? tm(meta.label) : key;
}

export function unitText(unit: string): string {
  const map: Record<string, [string, string]> = {
    MB: ['MB', 'MB'], 'MB/bulan': ['MB / bulan', 'MB / month'], file: ['file', 'files'], jumlah: ['jumlah', 'count'],
    'email/jam': ['email / jam', 'emails / hour'], proses: ['proses', 'processes'],
  };
  const m = map[unit];
  return m ? t(m[0], m[1]) : unit;
}

/** Non-fatal `warnings` from the API -> one toast per warning. */
export function showWarnings(res: unknown) {
  const w = (res as { warnings?: unknown[] } | null)?.warnings;
  if (!Array.isArray(w)) return;
  for (const item of w) {
    const text = typeof item === 'string' ? item : item && typeof item === 'object' ? tm(item as Msg) || JSON.stringify(item) : '';
    if (text) toast.warning(text);
  }
}

export function personName(p: PersonRef | null | undefined): string {
  return p ? p.name || p.username : '-';
}

/**
 * Like `invalidate(...)`, but skips queries of an entity that was just deleted (e.g. `/api/admin/accounts/12`),
 * so the page we are leaving does not refetch it and log 404s.
 */
export function invalidateExcept(gone: string, ...prefixes: string[]) {
  return queryClient.invalidateQueries({
    predicate: (q) => {
      const k = q.queryKey[0];
      if (typeof k !== 'string') return false;
      if (k === gone || k.startsWith(`${gone}/`) || k.startsWith(`${gone}?`)) return false;
      return prefixes.some((p) => k.startsWith(p));
    },
  });
}

/**
 * Mirrors the server's strong-password rule (core/validators passwordIssues + the panel minimum length),
 * so forms can explain the problem inline before submitting.
 */
export function passwordProblem(pw: string, minLength = 8): Msg | null {
  const min = Math.max(8, minLength);
  if (pw.length < min) return { id: `Minimal ${min} karakter`, en: `At least ${min} characters` };
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((r) => r.test(pw)).length;
  if (classes < 3 || /^(.)\1+$/.test(pw)) {
    return {
      id: 'Gunakan minimal 3 dari: huruf kecil, huruf besar, angka, simbol',
      en: 'Use at least 3 of: lowercase, uppercase, digits, symbols',
    };
  }
  return null;
}
