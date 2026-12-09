import { t, type Msg } from '@/lib/i18n';
import { queryClient, useApi } from '@/lib/query';

export type Kind = 'admins' | 'resellers' | 'customers';

export interface PersonRef {
  id: number;
  username: string;
  name: string | null;
  role?: string;
}

/** Fields shared by every row/detail of the three user kinds. */
export interface UserRow {
  id: number;
  username: string;
  name: string | null;
  email: string;
  phone?: string | null;
  company?: string | null;
  address?: string | null;
  status: string;
  locale?: string | null;
  totp_enabled?: boolean;
  last_login_at?: string | null;
  last_login_ip?: string | null;
  created_at?: string;
  accounts_count?: number;
  customers_count?: number;
  is_self?: boolean;
}

export interface ActivityItem {
  id: number;
  username: string | null;
  account_id: number | null;
  action: string;
  target: string | null;
  details: Record<string, any>;
  ip: string | null;
  created_at: string;
}

export interface LoginItem {
  ip: string | null;
  success: boolean;
  reason: string | null;
  user_agent: string | null;
  created_at: string;
}

export interface UserDetail extends UserRow {
  role: string;
  parent_id: number | null;
  notes: string | null;
  limits: Record<string, any>;
  permissions: string[];
  locked?: boolean;
  password_changed_at?: string | null;
  updated_at?: string;
  active_sessions: number;
  recent_activity: ActivityItem[];
  recent_logins: LoginItem[];
}

export interface ResellerLimits {
  max_accounts: number;
  disk_mb: number;
  bandwidth_mb: number;
  overselling: boolean;
  allowed_packages: number[];
}

export interface UsageBucket {
  allocated_mb: number;
  used_mb: number;
  limit_mb: number;
  remaining_mb: number;
  percent: number | null;
  used_percent: number | null;
  has_unlimited_accounts: boolean;
}

export interface ResellerUsage {
  reseller: { id: number; username: string; name: string | null; status: string };
  limits: ResellerLimits;
  customers: number;
  accounts: { total: number; active: number; suspended: number; limit: number; remaining: number | null; percent: number | null };
  disk: UsageBucket;
  bandwidth: UsageBucket;
  over_limit: { accounts: boolean; disk: boolean; bandwidth: boolean };
}

export interface ResellerDetail extends UserDetail {
  limits: ResellerLimits;
  parent: PersonRef | null;
  usage: ResellerUsage;
  recent_accounts: { id: number; username: string; primary_domain: string; status: string; created_at: string }[];
  recent_customers: { id: number; username: string; name: string | null; email: string; status: string }[];
}

export interface CustomerAccount {
  id: number;
  username: string;
  primary_domain: string;
  status: string;
  suspend_reason: string | null;
  package: { id: number; name: string } | null;
  disk_used_mb: number;
  bandwidth_used_mb: number;
  next_due_date: string | null;
  created_at: string;
}

export interface CustomerDetail extends UserDetail {
  reseller: PersonRef | null;
  accounts: CustomerAccount[];
  contacts_count: number;
  notes_count: number;
  can: { impersonate: boolean; change_reseller: boolean; suspend_accounts: boolean; terminate_accounts: boolean };
}

export interface ResellerMeta {
  permissions: { key: string; group: string; label: Msg; default?: boolean }[];
  permission_groups: { group: string; items: { key: string; group: string; label: Msg; default?: boolean }[] }[];
  default_permissions: string[];
  packages: { id: number; name: string }[];
  locales: string[];
}

export interface CustomerMeta {
  can_assign_reseller: boolean;
  resellers: { id: number; username: string; name: string | null; company: string | null }[];
  locales: string[];
  welcome_modes: string[];
}

export const resellerMetaKey = '/api/admin/resellers/meta';
export const customerMetaKey = '/api/admin/customers/meta';
export const useResellerMeta = (enabled = true) => useApi<ResellerMeta>(enabled ? resellerMetaKey : null, { staleTime: 60_000 });
export const useCustomerMeta = (enabled = true) => useApi<CustomerMeta>(enabled ? customerMetaKey : null, { staleTime: 60_000 });

export const base = (kind: Kind) => `/api/admin/${kind}`;

export function personName(u: { name?: string | null; username?: string | null } | null | undefined): string {
  if (!u) return '-';
  return u.name?.trim() || u.username || '-';
}

export const KIND_LABEL: Record<Kind, () => { one: string; list: string }> = {
  admins: () => ({ one: t('administrator', 'administrator'), list: t('Administrator', 'Administrators') }),
  resellers: () => ({ one: t('reseller', 'reseller'), list: t('Reseller', 'Resellers') }),
  customers: () => ({ one: t('pelanggan', 'customer'), list: t('Pelanggan', 'Customers') }),
};

/** Friendly labels for permission groups (the API gives only the group key). */
const GROUPS: Record<string, Msg> = {
  accounts: { id: 'Akun hosting', en: 'Hosting accounts' },
  packages: { id: 'Paket', en: 'Packages' },
  dns: { id: 'DNS', en: 'DNS' },
  domains: { id: 'Domain', en: 'Domains' },
  files: { id: 'File & FTP', en: 'Files & FTP' },
  email: { id: 'Email', en: 'Email' },
  databases: { id: 'Database', en: 'Databases' },
  ssl: { id: 'SSL', en: 'SSL' },
  security: { id: 'Keamanan', en: 'Security' },
  software: { id: 'Software', en: 'Software' },
  backups: { id: 'Cadangan', en: 'Backups' },
  support: { id: 'Bantuan', en: 'Support' },
  billing: { id: 'Tagihan', en: 'Billing' },
  server: { id: 'Server', en: 'Server' },
  settings: { id: 'Pengaturan', en: 'Settings' },
  logs: { id: 'Log', en: 'Logs' },
  metrics: { id: 'Statistik', en: 'Statistics' },
  php: { id: 'PHP', en: 'PHP' },
  apps: { id: 'Aplikasi', en: 'Apps' },
  devtools: { id: 'Alat pengembang', en: 'Developer tools' },
  mailops: { id: 'Pengiriman email', en: 'Mail delivery' },
};
export function groupLabel(group: string): Msg {
  return GROUPS[group] ?? { id: group.charAt(0).toUpperCase() + group.slice(1), en: group.charAt(0).toUpperCase() + group.slice(1) };
}

const ACTIONS: Record<string, [string, string]> = {
  'auth.login': ['Masuk ke panel', 'Signed in'],
  'auth.logout': ['Keluar dari panel', 'Signed out'],
  'auth.impersonate': ['Masuk sebagai pengguna lain', 'Logged in as another user'],
  'users.admin.create': ['Administrator dibuat', 'Administrator created'],
  'users.admin.update': ['Profil administrator diubah', 'Administrator updated'],
  'users.admin.suspend': ['Administrator ditangguhkan', 'Administrator suspended'],
  'users.admin.unsuspend': ['Administrator diaktifkan kembali', 'Administrator reactivated'],
  'users.admin.password': ['Kata sandi administrator diganti', 'Administrator password changed'],
  'users.admin.delete': ['Administrator dihapus', 'Administrator deleted'],
  'users.reseller.create': ['Reseller dibuat', 'Reseller created'],
  'users.reseller.update': ['Profil reseller diubah', 'Reseller updated'],
  'users.reseller.limits': ['Batas reseller diubah', 'Reseller limits changed'],
  'users.reseller.permissions': ['Hak akses reseller diubah', 'Reseller permissions changed'],
  'users.reseller.suspend': ['Reseller ditangguhkan', 'Reseller suspended'],
  'users.reseller.unsuspend': ['Reseller diaktifkan kembali', 'Reseller reactivated'],
  'users.reseller.password': ['Kata sandi reseller diganti', 'Reseller password changed'],
  'users.reseller.delete': ['Reseller dihapus', 'Reseller deleted'],
  'users.reseller.delete_queued': ['Penghapusan reseller dijadwalkan', 'Reseller deletion queued'],
  'users.reseller.delete_failed': ['Penghapusan reseller gagal', 'Reseller deletion failed'],
  'users.customer.create': ['Pelanggan dibuat', 'Customer created'],
  'users.customer.update': ['Profil pelanggan diubah', 'Customer updated'],
  'users.customer.suspend': ['Pelanggan ditangguhkan', 'Customer suspended'],
  'users.customer.unsuspend': ['Pelanggan diaktifkan kembali', 'Customer reactivated'],
  'users.customer.password': ['Kata sandi pelanggan diganti', 'Customer password changed'],
  'users.customer.delete': ['Pelanggan dihapus', 'Customer deleted'],
  'users.customer.delete_failed': ['Penghapusan pelanggan gagal', 'Customer deletion failed'],
  'users.contact.create': ['Kontak ditambahkan', 'Contact added'],
  'users.contact.update': ['Kontak diubah', 'Contact updated'],
  'users.contact.delete': ['Kontak dihapus', 'Contact deleted'],
  'users.note.create': ['Catatan ditambahkan', 'Note added'],
  'users.note.update': ['Catatan diubah', 'Note updated'],
  'users.note.delete': ['Catatan dihapus', 'Note deleted'],
  'accounts.create': ['Akun hosting dibuat', 'Hosting account created'],
  'accounts.update': ['Akun hosting diubah', 'Hosting account updated'],
  'accounts.suspend': ['Akun hosting ditangguhkan', 'Hosting account suspended'],
  'accounts.unsuspend': ['Akun hosting diaktifkan kembali', 'Hosting account reactivated'],
  'accounts.package': ['Paket akun diganti', 'Account package changed'],
  'accounts.terminate': ['Akun hosting dihapus', 'Hosting account terminated'],
  'accounts.password': ['Kata sandi akun diganti', 'Account password changed'],
};
export function actionLabel(action: string): string {
  const m = ACTIONS[action];
  return m ? t(m[0], m[1]) : action;
}

export const ROLE_LABEL: Record<string, Msg> = {
  owner: { id: 'Pemilik', en: 'Owner' },
  billing: { id: 'Tagihan', en: 'Billing' },
  technical: { id: 'Teknis', en: 'Technical' },
  other: { id: 'Lainnya', en: 'Other' },
};

/** Collapse "Selesai / Gagal" style API fields to one message. */
export function fieldMessage(e: unknown): string | undefined {
  const f = (e as { fields?: Record<string, string> } | null)?.fields;
  if (!f) return undefined;
  const first = Object.values(f)[0];
  return typeof first === 'string' ? first : undefined;
}

/** Refetch list queries (exact URL) only. Prefix invalidation would also refetch the detail of a user we just deleted (404). */
export function invalidateLists(...urls: string[]) {
  return queryClient.invalidateQueries({ predicate: (q) => typeof q.queryKey[0] === 'string' && urls.includes(q.queryKey[0] as string) });
}
