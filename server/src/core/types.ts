/** Row types of the core tables (as returned by node:sqlite; flags are 0/1 integers). */

export type Role = 'super_admin' | 'admin' | 'customer';

export interface UserRow {
  id: number;
  role: Role;
  username: string;
  email: string;
  name: string;
  password_hash: string;
  parent_id: number | null;
  status: 'active' | 'suspended';
  locale: 'id' | 'en';
  theme: string;
  phone: string | null;
  company: string | null;
  address: string | null;
  totp_secret: string | null;
  totp_enabled: number;
  recovery_codes: string | null;
  limits: string;
  permissions: string;
  notes: string | null;
  failed_logins: number;
  locked_until: string | null;
  last_login_at: string | null;
  last_login_ip: string | null;
  password_changed_at: string | null;
  created_at: string;
  updated_at: string;
}

/** What request handlers see as req.user */
export interface SessionUser {
  id: number;
  role: Role;
  username: string;
  email: string;
  name: string;
  parent_id: number | null;
  locale: 'id' | 'en';
  theme: string;
  status: 'active' | 'suspended';
  totp_enabled: boolean;
  /** reseller ACL keys (admins only) */
  permissions: string[];
  /** reseller limits (admins only) */
  limits: ResellerLimits;
}

export interface ResellerLimits {
  max_accounts?: number; // 0/undefined = unlimited
  disk_mb?: number;
  bandwidth_mb?: number;
  overselling?: boolean;
  allowed_packages?: number[]; // [] = all public packages
}

export interface PackageRow {
  id: number;
  name: string;
  owner_id: number | null;
  description: string;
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
  max_databases: number;
  max_ftp_accounts: number;
  max_cron_jobs: number;
  max_apps: number;
  max_backups: number;
  max_emails_per_hour: number;
  cpu_percent: number;
  memory_mb: number;
  max_processes: number;
  io_weight: number;
  shell_access: number;
  disabled_features: string;
  php_versions: string;
  price_monthly: number;
  price_yearly: number;
  is_public: number;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface AccountRow {
  id: number;
  username: string;
  owner_id: number;
  reseller_id: number | null;
  package_id: number | null;
  primary_domain: string;
  status: 'active' | 'suspended' | 'provisioning' | 'error';
  suspend_reason: string | null;
  suspended_at: string | null;
  uid: number | null;
  gid: number | null;
  home_dir: string;
  ip_address: string | null;
  php_version: string;
  shell_access: number;
  overrides: string;
  disk_used_mb: number;
  inodes_used: number;
  bandwidth_used_mb: number;
  usage_updated_at: string | null;
  billing_cycle: string;
  next_due_date: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface DomainRow {
  id: number;
  account_id: number;
  name: string;
  type: 'primary' | 'addon' | 'subdomain' | 'alias';
  parent_id: number | null;
  document_root: string | null;
  php_version: string | null;
  force_https: number;
  www_mode: 'both' | 'www' | 'non-www';
  ssl_enabled: number;
  status: string;
  settings: string;
  created_at: string;
  updated_at: string;
}

export interface ZoneRow {
  id: number;
  account_id: number | null;
  name: string;
  serial: number;
  ttl: number;
  soa_email: string | null;
  refresh: number;
  retry: number;
  expire: number;
  minimum: number;
  dnssec: number;
  settings: string;
  created_at: string;
  updated_at: string;
}

export interface RecordRow {
  id: number;
  zone_id: number;
  name: string;
  type: string;
  content: string;
  ttl: number;
  priority: number | null;
  managed_by: string | null;
  created_at: string;
  updated_at: string;
}

/** Effective limits of an account (package + overrides). 0 = unlimited for numeric limits. */
export interface AccountLimits {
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
  max_databases: number;
  max_ftp_accounts: number;
  max_cron_jobs: number;
  max_apps: number;
  max_backups: number;
  max_emails_per_hour: number;
  cpu_percent: number;
  memory_mb: number;
  max_processes: number;
  io_weight: number;
  shell_access: boolean;
  disabled_features: string[];
  php_versions: string[];
}
