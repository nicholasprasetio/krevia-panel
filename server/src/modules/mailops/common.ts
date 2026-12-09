/** Shared constants, settings, types and the safe file-transaction helper of the mailops module. */
import { get, run } from '../../core/db.ts';
import { httpError, type Msg } from '../../core/http.ts';
import { getSetting, registerSettingDefaults } from '../../core/settings.ts';
import { allowCommands, sys, SysError } from '../../core/system.ts';

export const RSPAMD_LOCAL = '/etc/rspamd/local.d';
export const RSPAMD_OVERRIDE = '/etc/rspamd/override.d';
export const DKIM_DIR = '/var/lib/rspamd/dkim';
export const RSPAMD_USER = '_rspamd';
export const SIEVE_BEFORE_DIR = '/etc/dovecot/krevia/sieve-before';
export const SIEVE_BEFORE_FILE = `${SIEVE_BEFORE_DIR}/00-krevia-spam.sieve`;
export const MAIL_LOG = '/var/log/mail.log';
export const POSTFIX_DIR = '/etc/postfix/krevia';
export const SASL_PASSWD = `${POSTFIX_DIR}/sasl_passwd`;
export const SIEVEC = '/usr/bin/sievec';
export const MANAGED_BY = 'mailops';
export const HEADER = '# Dikelola oleh Krevia Panel (modul mailops) - jangan diedit manual, perubahan akan ditimpa.\n# Managed by Krevia Panel (mailops module) - do not edit, changes are overwritten.\n';

allowCommands([SIEVEC]);

export interface RblEntry { name: string; host: string; enabled: boolean; weight: number }
export interface MailopsSettings {
  greylisting: boolean;
  greylist_score: number;
  add_header_score: number;
  reject_score: number;
  rbls: RblEntry[];
  max_message_size_mb: number;
  queue_lifetime_days: number;
  relay: { enabled: boolean; host: string; port: number; username: string; tls: 'encrypt' | 'may' | 'none' };
  outbound: { per_mailbox_per_hour: number; per_domain_per_hour: number; use_package_limits: boolean };
  auto_dkim: boolean;
  dkim_bits: number;
  dkim_grace_days: number;
  log_retention_days: number;
}

export const SETTING_DEFAULTS: MailopsSettings = {
  greylisting: false,
  greylist_score: 4,
  add_header_score: 6,
  reject_score: 15,
  rbls: [
    { name: 'spamhaus_zen', host: 'zen.spamhaus.org', enabled: true, weight: 4 },
    { name: 'spamcop', host: 'bl.spamcop.net', enabled: true, weight: 2 },
    { name: 'barracuda', host: 'b.barracudacentral.org', enabled: false, weight: 2 },
  ],
  max_message_size_mb: 50,
  queue_lifetime_days: 5,
  relay: { enabled: false, host: '', port: 587, username: '', tls: 'encrypt' },
  outbound: { per_mailbox_per_hour: 300, per_domain_per_hour: 1000, use_package_limits: true },
  auto_dkim: true,
  dkim_bits: 2048,
  dkim_grace_days: 7,
  log_retention_days: 30,
};

registerSettingDefaults('mailops', SETTING_DEFAULTS);

export function mailopsSettings(): MailopsSettings {
  const s = getSetting<Partial<MailopsSettings>>('mailops', {}) ?? {};
  return {
    ...SETTING_DEFAULTS,
    ...s,
    rbls: Array.isArray(s.rbls) ? s.rbls : SETTING_DEFAULTS.rbls,
    relay: { ...SETTING_DEFAULTS.relay, ...(s.relay ?? {}) },
    outbound: { ...SETTING_DEFAULTS.outbound, ...(s.outbound ?? {}) },
  };
}

export function stateGet(key: string): string | null {
  return get<{ value: string }>('SELECT value FROM mailops_state WHERE key = ?', key)?.value ?? null;
}
export function stateSet(key: string, value: string) {
  run('INSERT INTO mailops_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value);
}

/** Serialises every writer of the shared mail configuration files. */
let chain: Promise<unknown> = Promise.resolve();
export function serial<T>(fn: () => Promise<T>): Promise<T> {
  const next = chain.then(fn);
  chain = next.catch(() => undefined);
  return next;
}

export interface FileSpec { path: string; content: string; mode?: number; owner?: string }

export function execDetail(e: unknown): string {
  if (e instanceof SysError) return (e.stderr || e.stdout || e.message).trim().split('\n').slice(0, 6).join(' | ').slice(0, 500);
  return e instanceof Error ? e.message : String(e);
}

/**
 * Write config files, validate, then activate. If anything fails every changed file is restored
 * and a friendly error is thrown (the running service keeps its previous configuration).
 * Returns the paths that actually changed (nothing happens when all files are identical).
 */
export async function writeTransaction(
  label: string,
  files: FileSpec[],
  hooks: { validate?: () => Promise<void>; activate?: () => Promise<void>; force?: boolean } = {},
): Promise<string[]> {
  const previous = new Map<string, string | null>();
  const changed: FileSpec[] = [];
  for (const f of files) {
    const old = await sys.readFile(f.path);
    previous.set(f.path, old);
    if (old !== f.content) changed.push(f);
  }
  if (!changed.length && !hooks.force) return [];
  const restore = async () => {
    for (const f of changed) {
      const old = previous.get(f.path);
      try {
        if (old === null || old === undefined) await sys.remove(f.path);
        else await sys.writeFile(f.path, old, { mode: f.mode, owner: f.owner, mkdir: true });
      } catch {
        /* best effort */
      }
    }
  };
  try {
    for (const f of changed) await sys.writeFile(f.path, f.content, { mode: f.mode ?? 0o644, owner: f.owner, mkdir: true });
    await hooks.validate?.();
    await hooks.activate?.();
  } catch (e) {
    await restore();
    try {
      if (changed.length) await hooks.activate?.();
    } catch {
      /* the previous config could not be reloaded either; nothing more we can do */
    }
    const detail = execDetail(e);
    throw httpError.server(
      { id: `Konfigurasi ${label} ditolak oleh server dan sudah dikembalikan ke pengaturan sebelumnya. Detail: ${detail}`, en: `The ${label} configuration was rejected by the server and has been rolled back. Detail: ${detail}` },
      { label },
    );
  }
  return changed.map((f) => f.path);
}

export const rspamdValidate = async () => {
  await sys.exec('rspamadm', ['configtest'], { timeoutMs: 60_000, simulate: () => ({ stdout: 'syntax OK' }) });
};
export const rspamdReload = async () => {
  await sys.service('rspamd', 'reload');
};

/** "5 / 1h" style rate for the Rspamd ratelimit module. */
export const rate = (perHour: number) => `${perHour} / 1h`;

export function msg(id: string, en: string): Msg {
  return { id, en };
}

/** Quote a string for an Rspamd (UCL) / Sieve double quoted string. */
export const q = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

