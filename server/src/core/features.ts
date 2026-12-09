/**
 * Feature registry (WHM "Feature Manager"), reseller privileges (WHM "Reseller ACLs")
 * and hosting package limits.
 *
 *   registerFeature({ key: 'email', group: 'email', label: { id: 'Email', en: 'Email' } })
 *   registerAdminPermission({ key: 'backups.restore', group: 'backups', label: {...} })
 *   const limits = accountLimits(account)
 *   assertLimit(account, 'max_email_accounts', currentCount)   // throws a friendly 403
 */
import { get, json } from './db.ts';
import { httpError, type Msg } from './http.ts';
import type { AccountLimits, AccountRow, PackageRow } from './types.ts';

export interface FeatureDef {
  key: string;
  group: string;
  label: Msg;
  description?: Msg;
}

export interface PermissionDef {
  key: string;
  group: string;
  label: Msg;
  description?: Msg;
  /** granted to new admins by default */
  default?: boolean;
}

const features = new Map<string, FeatureDef>();
const permissions = new Map<string, PermissionDef>();

export function registerFeature(def: FeatureDef) {
  features.set(def.key, def);
}
export function registerAdminPermission(def: PermissionDef) {
  permissions.set(def.key, def);
}
export function listFeatures(): FeatureDef[] {
  return [...features.values()];
}
export function listAdminPermissions(): PermissionDef[] {
  return [...permissions.values()];
}
export function defaultAdminPermissions(): string[] {
  return listAdminPermissions().filter((p) => p.default !== false).map((p) => p.key);
}

// Core reseller privileges
const corePerms: PermissionDef[] = [
  { key: 'customers.manage', group: 'accounts', label: { id: 'Kelola pelanggan', en: 'Manage customers' } },
  { key: 'accounts.create', group: 'accounts', label: { id: 'Buat akun hosting', en: 'Create hosting accounts' } },
  { key: 'accounts.edit', group: 'accounts', label: { id: 'Ubah akun hosting', en: 'Modify hosting accounts' } },
  { key: 'accounts.suspend', group: 'accounts', label: { id: 'Tangguhkan / aktifkan akun', en: 'Suspend / unsuspend accounts' } },
  { key: 'accounts.terminate', group: 'accounts', label: { id: 'Hapus akun hosting', en: 'Terminate accounts' } },
  { key: 'accounts.password', group: 'accounts', label: { id: 'Ganti kata sandi akun', en: 'Change account passwords' } },
  { key: 'accounts.package', group: 'accounts', label: { id: 'Upgrade / downgrade paket', en: 'Upgrade / downgrade packages' } },
  { key: 'accounts.impersonate', group: 'accounts', label: { id: 'Masuk sebagai pelanggan', en: 'Log in as customer' } },
  { key: 'accounts.limits', group: 'accounts', label: { id: 'Ubah batas sumber daya per akun', en: 'Override per-account limits' }, default: false },
  { key: 'packages.manage', group: 'packages', label: { id: 'Kelola paket sendiri', en: 'Manage own packages' } },
  { key: 'dns.manage', group: 'dns', label: { id: 'Kelola zona DNS pelanggan', en: 'Manage customer DNS zones' } },
];
corePerms.forEach(registerAdminPermission);

const LIMIT_LABELS: Record<string, Msg> = {
  disk_mb: { id: 'kuota disk', en: 'disk quota' },
  bandwidth_mb: { id: 'bandwidth', en: 'bandwidth' },
  inodes: { id: 'jumlah file (inode)', en: 'file count (inodes)' },
  max_domains: { id: 'domain tambahan', en: 'addon domains' },
  max_subdomains: { id: 'subdomain', en: 'subdomains' },
  max_aliases: { id: 'domain alias', en: 'alias domains' },
  max_email_accounts: { id: 'akun email', en: 'email accounts' },
  max_email_forwarders: { id: 'forwarder email', en: 'email forwarders' },
  max_mailing_lists: { id: 'milis', en: 'mailing lists' },
  max_databases: { id: 'database', en: 'databases' },
  max_ftp_accounts: { id: 'akun FTP', en: 'FTP accounts' },
  max_cron_jobs: { id: 'cron job', en: 'cron jobs' },
  max_apps: { id: 'aplikasi Node.js/Python', en: 'Node.js/Python apps' },
  max_backups: { id: 'backup tersimpan', en: 'stored backups' },
};

export const LIMIT_KEYS = [
  'disk_mb', 'bandwidth_mb', 'inodes', 'max_domains', 'max_subdomains', 'max_aliases', 'max_email_accounts',
  'email_quota_mb', 'max_email_forwarders', 'max_mailing_lists', 'max_databases', 'max_ftp_accounts', 'max_cron_jobs',
  'max_apps', 'max_backups', 'max_emails_per_hour', 'cpu_percent', 'memory_mb', 'max_processes', 'io_weight',
] as const;
export type LimitKey = (typeof LIMIT_KEYS)[number];

export function packageOf(account: Pick<AccountRow, 'package_id'>): PackageRow | undefined {
  return account.package_id ? get<PackageRow>('SELECT * FROM packages WHERE id = ?', account.package_id) : undefined;
}

/** Effective limits: package values overridden by per-account overrides. Missing package = unlimited. */
export function accountLimits(account: AccountRow): AccountLimits {
  const pkg = packageOf(account);
  const overrides = json<Record<string, any>>(account.overrides, {});
  const base: Record<string, any> = {};
  for (const k of LIMIT_KEYS) base[k] = pkg ? (pkg as any)[k] : 0;
  for (const [k, v] of Object.entries(overrides)) if ((LIMIT_KEYS as readonly string[]).includes(k) && v !== null && v !== undefined) base[k] = Number(v);
  return {
    ...(base as Omit<AccountLimits, 'shell_access' | 'disabled_features' | 'php_versions'>),
    shell_access: !!(overrides.shell_access ?? account.shell_access ?? pkg?.shell_access),
    disabled_features: json<string[]>(pkg?.disabled_features, []),
    php_versions: json<string[]>(pkg?.php_versions, []),
  };
}

export function accountHasFeature(account: AccountRow, key: string): boolean {
  return !accountLimits(account).disabled_features.includes(key);
}

/** Throw a friendly 403 if adding one more item would exceed the limit (0 = unlimited). */
export function assertLimit(account: AccountRow, key: LimitKey, currentCount: number) {
  const limit = accountLimits(account)[key] as number;
  if (limit > 0 && currentCount >= limit) {
    const label = LIMIT_LABELS[key] ?? { id: key, en: key };
    const l = typeof label === 'string' ? { id: label, en: label } : label;
    throw httpError.limit({
      id: `Batas paket tercapai: maksimal ${limit} ${l.id}. Upgrade paket hosting untuk menambah.`,
      en: `Package limit reached: maximum ${limit} ${l.en}. Upgrade your hosting package to add more.`,
    });
  }
}

// ---------------------------------------------------------------------------------------------
// Usage providers: modules report how many of "their" resources an account uses
// (email_accounts, databases, ftp_accounts, cron_jobs, apps, backups, mailing_lists, ...).
// The accounts module merges them into GET /api/accounts/:id -> usage.
// ---------------------------------------------------------------------------------------------
export type UsageProvider = (account: AccountRow) => number;
const usageProviders = new Map<string, UsageProvider>();

export function registerUsageProvider(key: string, fn: UsageProvider) {
  usageProviders.set(key, fn);
}

/** Usage counters for an account: disk/inodes/bandwidth from the account row, domain counts, then module providers. */
export function accountUsage(account: AccountRow): Record<string, number> {
  const count = (type: string) => Number(get<{ c: number }>('SELECT COUNT(*) AS c FROM domains WHERE account_id = ? AND type = ?', account.id, type)?.c ?? 0);
  const usage: Record<string, number> = {
    disk_mb: Number(account.disk_used_mb ?? 0),
    inodes: Number(account.inodes_used ?? 0),
    bandwidth_mb: Number(account.bandwidth_used_mb ?? 0),
    domains: count('addon'),
    subdomains: count('subdomain'),
    aliases: count('alias'),
  };
  for (const [key, fn] of usageProviders) {
    try {
      usage[key] = Number(fn(account)) || 0;
    } catch {
      usage[key] = 0;
    }
  }
  return usage;
}
