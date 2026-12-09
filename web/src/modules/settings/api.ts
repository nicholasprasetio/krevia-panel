/** Shared types + small helpers for the settings module (see docs/api/settings.md). */
import { getMe, type Me } from '@/lib/auth';
import { t } from '@/lib/i18n';
import { fieldErrorText } from '@/lib/fieldErrors';
import { canSeePage, findPage } from '@/lib/modules';

export const API = '/api/admin';

export interface DashboardAlert {
  key: string;
  level: 'danger' | 'warning' | 'info';
  title: string;
  detail: string;
  count: number;
  link?: string | null;
  items?: { id: number | string; label: string; extra?: string }[];
}
export interface Dashboard {
  generated_at: string;
  scope: 'server' | 'reseller';
  counts: {
    accounts: { total: number; active: number; suspended: number; provisioning: number; error: number };
    domains: number; customers: number; resellers: number | null; packages: number;
    email_accounts: number | null; databases: number | null; ftp_accounts: number | null; ssl_certificates: number | null;
  };
  usage: {
    disk_used_mb: number; disk_quota_mb: number; disk_pct: number;
    bandwidth_used_mb: number; bandwidth_quota_mb: number; bandwidth_pct: number;
    accounts_with_unlimited_disk: number; truncated: boolean;
  };
  recent_accounts: { id: number; username: string; primary_domain: string | null; status: string; created_at: string; owner_username: string | null; owner_name: string | null; package_name: string | null }[];
  recent_activity: { id: number; username: string | null; account_id: number | null; account_username: string | null; action: string; target: string | null; ip: string | null; created_at: string }[];
  new_accounts_30d: { date: string; count: number }[];
  accounts_by_package: { package: string; count: number }[];
  jobs: { queued: number; running: number; failed_24h: number };
  alerts: DashboardAlert[];
  system: null | {
    hostname: string; ip_address: string; mode: 'sim' | 'linux'; version: string; node: string; os: string; uptime_seconds: number; cpus: number;
    load: number[]; memory: { total_mb: number; used_mb: number; pct: number }; disk: { path: string; total_gb: number; used_gb: number; pct: number }; timezone: string;
  };
}

export interface ImageInfo { set: boolean; type: string | null; size: number; updated_at: string | null }
export interface Branding {
  company_name: string; panel_name: string; short_name: string; tagline: string; logo_url: string | null; favicon_url: string | null;
  primary_color: string; support_email: string; support_url: string; footer_text: string; default_locale: string; login_message: string;
  logo: ImageInfo; favicon: ImageInfo; warnings?: string[];
}

export interface GeneralSettings {
  default_locale: 'id' | 'en'; timezone: string; admin_email: string; panel_url: string;
  retention_audit_days: number; retention_command_days: number; retention_jobs_days: number; retention_outbox_days: number;
  locales: string[]; timezones: string[];
}
export interface SecuritySettings {
  min_password_length: number; login_max_attempts: number; lockout_minutes: number; require_2fa_staff: boolean; require_2fa_customers: boolean;
  session_ttl_hours: number; admin_ip_allowlist: string[]; allow_password_reset: boolean; current_ip: string; enforcement: Record<string, string>;
  impact?: { staff_without_2fa: number; customers_without_2fa: number }; warnings?: string[];
}
export interface MailSettings {
  transport: 'outbox' | 'smtp' | 'sendmail'; smtp_host: string; smtp_port: number; smtp_secure: boolean; smtp_user: string; smtp_pass_set: boolean;
  from_address: string; from_name: string; simulated: boolean; outbox: { queued: number; sent: number; failed: number; simulated: number };
}
export interface OutboxItem { id: number; to_address: string; subject: string; status: string; error: string | null; created_at: string; sent_at: string | null; [k: string]: any }

export interface Rule { enabled: boolean; panel: boolean; email: boolean; super_admin: boolean; reseller: boolean; owner: boolean }
export interface NotificationItem { key: string; group: 'account' | 'domain' | 'user' | 'system'; label: string; description: string; recipients: string[]; default: Rule; rule: Rule }

export interface Hook {
  id: number; name: string; event: string; phase: string; script_path: string; timeout_seconds: number; enabled: boolean;
  last_run_at: string | null; last_status: string | null; last_exit_code: number | null; created_at: string; updated_at: string; script_ok: boolean | null; script_problem: string | null;
}
export interface HookEvent { event: string; phase: 'before' | 'after'; label: string; variables: string[] }
export interface HookRun {
  id: number; hook_id: number; hook_name: string; script_path: string; event: string; status: string; exit_code: number | null; duration_ms: number;
  output: string; simulated: boolean; is_test: boolean; context: any; created_at: string;
}

export interface AuditRow {
  id: number; user_id: number | null; username: string | null; impersonator_id: number | null; account_id: number | null; account_username: string | null;
  action: string; target: string | null; details: any; ip: string | null; created_at: string;
}
export interface CommandRow {
  id: number; account_id: number | null; account_username: string | null; command: string; args: string[]; line: string; exit_code: number | null;
  ok: boolean; output: string; simulated: boolean; duration_ms: number; created_at: string;
}
export interface JobRow {
  id: number; type: string; title: string | null; status: string; progress: number; message: string | null; error: string | null;
  account_id: number | null; account_username: string | null; user_id: number | null; username: string | null;
  created_at: string; started_at: string | null; finished_at: string | null; duration_seconds: number | null; can_retry: boolean; can_cancel: boolean;
  log?: string; payload?: any; result?: any;
}
export interface HealthCheck { key: string; group: 'panel' | 'system' | 'services' | 'security' | 'config'; status: 'ok' | 'warn' | 'fail'; title: string; detail: string; hint?: string }
export interface Health { status: 'ok' | 'warn' | 'fail'; summary: { ok: number; warn: number; fail: number }; generated_at: string; mode: string; checks: HealthCheck[] }

/** Build a query string, skipping empty values. */
export function qs(params: Record<string, string | number | boolean | null | undefined>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== '' && v !== null && v !== undefined) p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
}

/** Friendly label for the first part of an audit action (`email.account.create` -> "Email"). */
export function actionGroupLabel(action: string): string {
  const g = action.split('.')[0] ?? action;
  const map: Record<string, [string, string]> = {
    auth: ['Login', 'Sign-in'], account: ['Akun', 'Account'], accounts: ['Akun', 'Account'], package: ['Paket', 'Package'], user: ['Pengguna', 'User'], users: ['Pengguna', 'Users'],
    domain: ['Domain', 'Domain'], domains: ['Domain', 'Domain'], dns: ['DNS', 'DNS'], email: ['Email', 'Email'], mail: ['Email', 'Email'], mailops: ['Email', 'Email'],
    db: ['Database', 'Database'], database: ['Database', 'Database'], databases: ['Database', 'Databases'], ssl: ['SSL', 'SSL'], files: ['File', 'Files'], ftp: ['FTP', 'FTP'],
    security: ['Keamanan', 'Security'], php: ['PHP', 'PHP'], apps: ['Aplikasi', 'Apps'], backup: ['Cadangan', 'Backup'], backups: ['Cadangan', 'Backups'],
    settings: ['Pengaturan', 'Settings'], support: ['Bantuan', 'Support'], billing: ['Tagihan', 'Billing'], me: ['Profil', 'Profile'], server: ['Server', 'Server'], job: ['Tugas', 'Job'],
  };
  const m = map[g];
  return m ? t(m[0], m[1]) : g;
}

export function jobStatusTone(s: string): 'success' | 'danger' | 'warning' | 'info' | 'neutral' {
  return s === 'done' ? 'success' : s === 'failed' ? 'danger' : s === 'running' ? 'info' : s === 'queued' ? 'warning' : 'neutral';
}

/** Start a file download (CSV / JSON export) for a same-origin GET url. */
export function downloadUrl(url: string) {
  const a = document.createElement('a');
  a.href = url;
  a.rel = 'noopener';
  a.download = '';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/** Field error text for a FormField: the shared mapper handles machine codes and bilingual strings. */
export function fe(msg: string | { id: string; en: string } | null | undefined | false) {
  return fieldErrorText(msg || false);
}

/** True when an admin page is registered AND the current user may open it (roles + reseller permissions). */
export function canOpen(path: string, me: Me | undefined = getMe()): boolean {
  const page = findPage('admin', path);
  return !!page && canSeePage(page, me);
}
/** Same check for a full `/admin/...?...` link coming from the server (alerts). */
export function canOpenUrl(url: string, me: Me | undefined = getMe()): boolean {
  if (!url.startsWith('/admin')) return false;
  return canOpen(url.replace(/^\/admin\/?/, '').split(/[?#]/)[0] ?? '', me);
}

/** Client-side whole-number range check with a friendly message (false = valid). */
export function range(v: unknown, min: number, max: number): { id: string; en: string } | false {
  const n = typeof v === 'number' ? v : String(v ?? '').trim() === '' ? NaN : Number(v);
  if (Number.isInteger(n) && n >= min && n <= max) return false;
  return { id: `Isi angka bulat ${min} sampai ${max}`, en: `Enter a whole number from ${min} to ${max}` };
}

/** StatusBadge props: the shared badge knows every status used here (sent, simulated, timeout, done, failed ...). */
export function st(status: string | null | undefined): { status: string | null | undefined } {
  return { status };
}
