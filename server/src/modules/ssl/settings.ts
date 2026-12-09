/** SSL module settings (`ssl`) and runtime state (`ssl_state`), plus shared constants. */
import { getSetting, patchSetting, registerSettingDefaults, setSetting, type ServerSettings } from '../../core/settings.ts';

export const SSL_ROOT = '/etc/krevia/ssl';
export const SERVICE_ROOT = `${SSL_ROOT}/_service`;
export const KEY_ROOT = `${SSL_ROOT}/_keys`;
export const SIM_CA_DIR = `${SSL_ROOT}/_sim-ca`;
/** shared HTTP-01 webroot: core renders `location ^~ /.well-known/acme-challenge/ { root <this> }` in every site vhost,
 *  the snippet/catch-all below cover hosts without a site (mail.*, panel hostname) */
export { ACME_WEBROOT } from '../../core/webserver.ts';
export const ACME_HOME = '/var/lib/krevia/acme.sh';
export const ACME_STAGE = '/var/lib/krevia/acme-stage';
export const ACME_LOG = '/var/log/krevia/acme.log';
export const NGINX_ACME_SNIPPET = '/etc/nginx/snippets/krevia-acme.conf';
export const NGINX_ACME_CATCHALL = '/etc/nginx/conf.d/00-krevia-acme.conf';
export const DOVECOT_SNI_CONF = '/etc/dovecot/conf.d/99-krevia-sni.conf';
export const POSTFIX_SNI_DIR = '/etc/postfix/krevia';
export const POSTFIX_SNI_MAP = `${POSTFIX_SNI_DIR}/sni_map`;

export const PROVIDERS = ['letsencrypt', 'letsencrypt_staging', 'zerossl'] as const;
export type Provider = (typeof PROVIDERS)[number];
export const KEY_TYPES = ['ec-256', 'ec-384', 'rsa-2048', 'rsa-4096'] as const;

export const PROVIDER_INFO: Record<Provider, { label: string; server: string; trusted: boolean }> = {
  letsencrypt: { label: "Let's Encrypt", server: 'letsencrypt', trusted: true },
  letsencrypt_staging: { label: "Let's Encrypt (staging / uji coba)", server: 'letsencrypt_test', trusted: false },
  zerossl: { label: 'ZeroSSL', server: 'zerossl', trusted: true },
};

export interface SslSettings {
  provider: Provider;
  /** ACME account e-mail; empty = server admin e-mail */
  account_email: string;
  key_type: (typeof KEY_TYPES)[number];
  /** renew when fewer than this many days remain */
  renew_days_before: number;
  /** a certificate with fewer days left is shown as "expiring" */
  expiring_days: number;
  /** send an expiry warning when days left drops to one of these */
  notify_days: number[];
  /** global AutoSSL switch (timer + "run now") */
  autossl_enabled: boolean;
  /** also request www.<domain> when its DNS points here */
  include_www: boolean;
  /** also request mail.<domain> (primary/addon domains) when its DNS points here */
  include_mail: boolean;
  /** queue AutoSSL a few minutes after a domain is created */
  issue_new_domains: boolean;
  /** max certificates issued per daily run (protects the CA rate limit) */
  max_issue_per_run: number;
  zerossl_eab_kid: string;
  zerossl_eab_hmac: string;
  /** hostname for the panel service certificate; empty = server hostname */
  panel_hostname: string;
  /** hostname for the mail (Postfix/Dovecot) service certificate; empty = server hostname */
  mail_hostname: string;
}

export const SSL_DEFAULTS: SslSettings = {
  provider: 'letsencrypt',
  account_email: '',
  key_type: 'ec-256',
  renew_days_before: 30,
  expiring_days: 14,
  notify_days: [14, 7, 3, 1],
  autossl_enabled: true,
  include_www: true,
  include_mail: false,
  issue_new_domains: true,
  max_issue_per_run: 25,
  zerossl_eab_kid: '',
  zerossl_eab_hmac: '',
  panel_hostname: '',
  mail_hostname: '',
};

export interface SslState {
  last_run_at: string | null;
  last_run_summary: { issued: number; renewed: number; failed: number; skipped: number; notified: number; services: number } | null;
  /** "<provider>:<email>" strings already registered with acme.sh */
  registered: string[];
}

export function registerSslSettings() {
  registerSettingDefaults('ssl', SSL_DEFAULTS);
  registerSettingDefaults('ssl_state', { last_run_at: null, last_run_summary: null, registered: [] } satisfies SslState);
}

export function sslSettings(): SslSettings {
  return { ...SSL_DEFAULTS, ...getSetting<Partial<SslSettings>>('ssl', {}) };
}

export function patchSslSettings(patch: Partial<SslSettings>): SslSettings {
  patchSetting<SslSettings>('ssl', patch);
  return sslSettings();
}

export function sslState(): SslState {
  return { last_run_at: null, last_run_summary: null, registered: [], ...getSetting<Partial<SslState>>('ssl_state', {}) };
}

export function patchSslState(patch: Partial<SslState>) {
  setSetting('ssl_state', { ...sslState(), ...patch });
}

export function serverSettings(): ServerSettings {
  return getSetting<ServerSettings>('server');
}

export function acmeEmail(s: SslSettings = sslSettings()): string {
  return s.account_email || serverSettings().admin_email || `admin@${serverSettings().hostname || 'localhost'}`;
}

export function serviceHostname(service: 'panel' | 'mail', s: SslSettings = sslSettings()): string {
  return ((service === 'panel' ? s.panel_hostname : s.mail_hostname) || serverSettings().hostname || '').toLowerCase();
}
