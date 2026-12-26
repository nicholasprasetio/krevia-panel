/**
 * Key/value settings stored as JSON. Object settings are merged over registered defaults,
 * so new keys added in code show up automatically.
 *
 *   getSetting('server').hostname
 *   setSetting('branding', { ...getSetting('branding'), panel_name: 'X' })
 *   registerSettingDefaults('backups', { schedule: 'daily', ... })   // from a module
 */
import { get, run } from './db.ts';

export interface BrandingSettings {
  company_name: string;
  panel_name: string;
  short_name: string;
  tagline: string;
  logo_url: string | null;
  favicon_url: string | null;
  primary_color: string;
  support_email: string;
  support_url: string;
  footer_text: string;
  default_locale: 'id' | 'en';
}

export interface ServerSettings {
  hostname: string;
  ip_address: string;
  ipv6_address: string;
  ns1: string;
  ns2: string;
  ns1_ip: string;
  ns2_ip: string;
  admin_email: string;
  timezone: string;
  default_php: string;
  php_versions: string[];
  webserver: 'nginx' | 'openlitespeed';
  default_ttl: number;
  webmail_url: string;
  phpmyadmin_url: string;
}

export interface SecuritySettings {
  min_password_length: number;
  login_max_attempts: number;
  lockout_minutes: number;
  require_2fa_staff: boolean;
  session_ttl_hours: number;
  admin_ip_allowlist: string[];
  allow_password_reset: boolean;
}

export interface MailSettings {
  transport: 'outbox' | 'smtp' | 'sendmail';
  smtp_host: string;
  smtp_port: number;
  smtp_secure: boolean;
  smtp_user: string;
  smtp_pass: string;
  from_address: string;
  from_name: string;
}

const defaults = new Map<string, unknown>();

export function registerSettingDefaults<T>(key: string, value: T) {
  defaults.set(key, value);
}

registerSettingDefaults<BrandingSettings>('branding', {
  company_name: 'PT Prasetio Kreasi Digital',
  panel_name: 'Krevia Panel',
  short_name: 'K-Panel',
  tagline: 'Panel hosting yang mudah dipahami',
  logo_url: null,
  favicon_url: null,
  primary_color: '#2f6bff',
  support_email: 'support@krevia.id',
  support_url: '',
  footer_text: '',
  default_locale: 'id',
});

registerSettingDefaults<ServerSettings>('server', {
  hostname: 'server1.krevia.id',
  ip_address: '127.0.0.1',
  ipv6_address: '',
  ns1: 'ns1.krevia.id',
  ns2: 'ns2.krevia.id',
  ns1_ip: '',
  ns2_ip: '',
  admin_email: 'admin@krevia.id',
  timezone: 'Asia/Jakarta',
  default_php: '8.4',
  php_versions: ['8.1', '8.2', '8.3', '8.4', '8.5'],
  webserver: 'nginx',
  default_ttl: 14400,
  webmail_url: '',
  phpmyadmin_url: '',
});

registerSettingDefaults<SecuritySettings>('security', {
  min_password_length: 8,
  login_max_attempts: 5,
  lockout_minutes: 15,
  require_2fa_staff: false,
  session_ttl_hours: 12,
  admin_ip_allowlist: [],
  allow_password_reset: true,
});

registerSettingDefaults<MailSettings>('mail', {
  transport: 'outbox',
  smtp_host: '127.0.0.1',
  smtp_port: 587,
  smtp_secure: false,
  smtp_user: '',
  smtp_pass: '',
  from_address: 'no-reply@krevia.id',
  from_name: 'Krevia Panel',
});

const PLACEHOLDER_FROM = 'no-reply@krevia.id';

/**
 * The mail settings in effect. On a real server (KP_MODE=linux) a panel whose mail transport was never chosen sends
 * through the local Postfix ("sendmail") instead of only storing messages in the outbox, and the placeholder sender
 * becomes no-reply@<server hostname>. Simulation keeps the outbox. A saved choice always wins.
 */
export function mailSettings(): MailSettings {
  const s = getSetting<MailSettings>('mail');
  if (process.env.KP_MODE !== 'linux') return s;
  let stored: Partial<MailSettings> = {};
  try {
    stored = JSON.parse(get<{ value: string }>('SELECT value FROM settings WHERE key = ?', 'mail')?.value ?? '{}') ?? {};
  } catch {
    stored = {};
  }
  if (!stored.transport) s.transport = 'sendmail';
  const host = String(getSetting<ServerSettings>('server').hostname ?? '').trim().toLowerCase();
  if ((!s.from_address || s.from_address === PLACEHOLDER_FROM) && /^[a-z0-9.-]+\.[a-z]{2,}$/.test(host)) s.from_address = `no-reply@${host}`;
  return s;
}

export function getSetting<T = any>(key: string, fallback?: T): T {
  const row = get<{ value: string }>('SELECT value FROM settings WHERE key = ?', key);
  const def = defaults.has(key) ? defaults.get(key) : fallback;
  if (!row) return structuredClone(def) as T;
  let value: unknown;
  try {
    value = JSON.parse(row.value);
  } catch {
    return structuredClone(def) as T;
  }
  if (def && typeof def === 'object' && !Array.isArray(def) && value && typeof value === 'object' && !Array.isArray(value)) {
    return { ...(structuredClone(def) as object), ...(value as object) } as T;
  }
  return value as T;
}

export function setSetting(key: string, value: unknown) {
  run(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    key,
    JSON.stringify(value),
  );
}

/** Shallow-merge a partial object into an object setting. */
export function patchSetting<T extends object>(key: string, patch: Partial<T>): T {
  const next = { ...getSetting<T>(key), ...patch };
  setSetting(key, next);
  return next;
}

/**
 * PHP version for a NEW account/site: the configured default when it is installed (listed in server.php_versions) and
 * allowed, otherwise the newest installed (allowed) version. A fresh install defaults to 8.4 while the installer may have
 * put only 8.5 on the box - the setting alone must never produce a version without an FPM pool.
 */
export function usablePhpDefault(s: Pick<ServerSettings, 'default_php' | 'php_versions'>, allowed?: string[]): string {
  const pool = (allowed?.length ? allowed : s.php_versions).filter((v) => s.php_versions.includes(v));
  if (pool.includes(s.default_php)) return s.default_php;
  const newest = [...pool].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).at(-1);
  return newest ?? s.default_php;
}
