/**
 * Shared types, constants and helpers of the backups module.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../../config.ts';
import { all, get, json, run } from '../../core/db.ts';
import { HttpError, httpError, pickMsg, type Msg } from '../../core/http.ts';
import { getSetting, registerSettingDefaults } from '../../core/settings.ts';
import { sqlDate } from '../../core/util.ts';
import { zDomain, zEmail, zEmailLocal } from '../../core/validators.ts';

export const m = (id: string, en: string): { id: string; en: string } => ({ id, en });

export const BACKUP_TYPES = ['full', 'files', 'databases', 'email', 'dns'] as const;
export type BackupType = (typeof BACKUP_TYPES)[number];
export const KINDS = ['manual', 'scheduled', 'uploaded', 'import'] as const;
export type BackupKind = (typeof KINDS)[number];

export const TYPE_LABEL: Record<BackupType, Msg> = {
  full: m('Backup penuh', 'Full backup'),
  files: m('File website', 'Website files'),
  databases: m('Database', 'Databases'),
  email: m('Email', 'Email'),
  dns: m('Zona DNS', 'DNS zones'),
};

/** Server paths (mapped into the sandbox in sim mode). */
// NOT under /var/lib/krevia (0700): the account-user `cp` of a restore must be able to traverse to its staging dir
export const WORK_DIR = '/var/lib/krevia-backup-work';
export const REMOTE_SIM_DIR = '/var/lib/krevia/backup-remote';
/** Top-level home directories that are never archived. */
export const DEFAULT_EXCLUDES = ['backups', 'tmp', 'logs'];

export interface BackupSettings {
  enabled: boolean;
  /** free disk space (MB) that must remain on the backup volume; below it new backups are refused */
  min_free_mb: number;
  notify_on_failure: boolean;
  notify_email: string;
  default_retention: number;
  /** maximum uncompressed size of a cPanel import (GB) */
  import_max_gb: number;
  /** days to keep backups of terminated accounts (0 = forever) */
  orphan_retention_days: number;
}
registerSettingDefaults<BackupSettings>('backups', {
  enabled: true,
  min_free_mb: 1024,
  notify_on_failure: true,
  notify_email: '',
  default_retention: 7,
  import_max_gb: 100,
  orphan_retention_days: 30,
});
export const settings = () => getSetting<BackupSettings>('backups');

// ---------------------------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------------------------

export interface BackupRow {
  id: number;
  account_id: number | null;
  username: string;
  primary_domain: string | null;
  owner_id: number | null;
  reseller_id: number | null;
  type: BackupType;
  kind: BackupKind;
  status: 'creating' | 'ready' | 'failed';
  file: string | null;
  size_bytes: number;
  sha256: string | null;
  includes: string;
  note: string | null;
  error: string | null;
  customer_visible: number;
  policy_id: number | null;
  run_id: number | null;
  destination_id: number | null;
  remote_key: string | null;
  remote_state: 'none' | 'uploaded' | 'failed';
  remote_error: string | null;
  created_by: number | null;
  created_at: string;
  finished_at: string | null;
  orphaned_at?: string | null;
}
export interface DestinationRow {
  id: number;
  name: string;
  type: 'local' | 'sftp' | 's3';
  config: string;
  secrets: string;
  enabled: number;
  reseller_visible: number;
  last_test_at: string | null;
  last_test_ok: number | null;
  last_test_message: string | null;
  created_by: number | null;
  created_at: string;
  updated_at: string;
}
export interface PolicyRow {
  id: number;
  name: string;
  owner_id: number | null;
  scope: 'all' | 'accounts';
  account_ids: string;
  exclude_account_ids: string;
  type: BackupType;
  schedule: 'daily' | 'weekly' | 'monthly';
  weekday: number;
  monthday: number;
  time: string;
  retention: number;
  destination_id: number | null;
  keep_local: number;
  allow_customer_restore: number;
  notify_on_failure: number;
  enabled: number;
  last_run_at: string | null;
  last_status: string | null;
  next_run_at: string | null;
  created_at: string;
  updated_at: string;
}
export interface RunRow {
  id: number;
  policy_id: number | null;
  policy_name: string | null;
  owner_id: number | null;
  trigger: 'scheduled' | 'manual';
  status: 'queued' | 'running' | 'done' | 'partial' | 'failed';
  total: number;
  ok_count: number;
  failed_count: number;
  bytes: number;
  log: string;
  job_id: number | null;
  created_by: number | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}
export interface RestoreRow {
  id: number;
  backup_id: number | null;
  account_id: number | null;
  username: string | null;
  kind: string;
  items: string;
  status: 'queued' | 'running' | 'done' | 'partial' | 'failed';
  job_id: number | null;
  log: string;
  result: string;
  secrets: string;
  requested_by: number | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

export const getBackup = (id: number) => get<BackupRow>('SELECT * FROM backups WHERE id = ?', id);
export const getDestination = (id: number | null | undefined) => (id ? get<DestinationRow>('SELECT * FROM backup_destinations WHERE id = ?', id) : undefined);
export const getPolicy = (id: number) => get<PolicyRow>('SELECT * FROM backup_policies WHERE id = ?', id);

// ---------------------------------------------------------------------------------------------
// Secrets at rest (AES-256-GCM, key derived from the panel secret)
// ---------------------------------------------------------------------------------------------

const sealKey = () => crypto.createHash('sha256').update(`krevia-backups:${config.secret}`).digest();

export function seal(value: unknown): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', sealKey(), iv);
  const ct = Buffer.concat([c.update(JSON.stringify(value), 'utf8'), c.final()]);
  return `v1.${iv.toString('base64url')}.${c.getAuthTag().toString('base64url')}.${ct.toString('base64url')}`;
}

export function unseal<T = any>(text: string | null | undefined, fallback: T): T {
  if (!text) return fallback;
  try {
    const [v, iv, tag, ct] = text.split('.');
    if (v !== 'v1') return fallback;
    const d = crypto.createDecipheriv('aes-256-gcm', sealKey(), Buffer.from(iv, 'base64url'));
    d.setAuthTag(Buffer.from(tag, 'base64url'));
    return JSON.parse(Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]).toString('utf8')) as T;
  } catch {
    return fallback;
  }
}

// ---------------------------------------------------------------------------------------------
// Local storage paths (machine paths below config.backupDir)
// ---------------------------------------------------------------------------------------------

export const backupRoot = () => path.resolve(config.backupDir);
export const inboxDir = () => path.join(backupRoot(), 'inbox');
export const cacheDir = () => path.join(backupRoot(), '.cache');

/** Machine path of a relative backup file; refuses anything outside the backup root. */
export function localFile(rel: string): string {
  const root = backupRoot();
  const full = path.resolve(root, rel);
  const r = path.relative(root, full);
  if (!r || r.startsWith('..') || path.isAbsolute(r)) throw httpError.server(m('Lokasi file backup tidak valid.', 'Invalid backup file location.'));
  return full;
}

export const stamp = (d = new Date()) => d.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);

export function archiveRel(accountId: number | null, username: string, type: string): string {
  const name = `${username}-${type}-${stamp()}-${crypto.randomBytes(3).toString('hex')}.tar.gz`;
  return `${accountId ?? 'orphan'}/${name}`;
}

/** Browse index of a backup whose archive only exists on a remote destination (kept next to the local archives). */
export const remoteIndexFile = (b: Pick<BackupRow, 'id' | 'account_id'>) => localFile(`${b.account_id ?? 'orphan'}/remote-${b.id}.idx`);

/** Does the local archive of a backup exist right now? */
export function hasLocal(b: Pick<BackupRow, 'file'>): boolean {
  if (!b.file) return false;
  try {
    return fs.statSync(localFile(b.file)).isFile();
  } catch {
    return false;
  }
}

export function freeBytes(machineDir: string): number | null {
  try {
    fs.mkdirSync(machineDir, { recursive: true });
    const s = fs.statfsSync(machineDir);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return null;
  }
}

export function assertFreeSpace(): void {
  const free = freeBytes(backupRoot());
  const min = settings().min_free_mb * 1024 * 1024;
  if (free !== null && min > 0 && free < min) {
    throw httpError.server(m(
      'Ruang disk di server backup hampir habis, backup baru ditolak. Hubungi administrator hosting.',
      'The backup volume is almost full, new backups are refused. Contact the hosting administrator.',
    ));
  }
}

// ---------------------------------------------------------------------------------------------
// Serialisation
// ---------------------------------------------------------------------------------------------

export interface Includes {
  files?: boolean;
  mail?: boolean;
  dns?: boolean;
  databases?: { engine: 'mysql' | 'postgresql'; name: string; bytes?: number }[];
  domains?: string[];
  mailboxes?: number;
  home_bytes?: number;
  files_count?: number;
  uploaded_from?: string;
}

export function serializeBackup(b: BackupRow, opts: { staff?: boolean } = {}) {
  const dest = getDestination(b.destination_id);
  const out: Record<string, unknown> = {
    id: b.id,
    account_id: b.account_id,
    username: b.username,
    primary_domain: b.primary_domain,
    type: b.type,
    kind: b.kind,
    status: b.status,
    size_bytes: b.size_bytes,
    sha256: b.sha256,
    includes: json<Includes>(b.includes, {}),
    note: b.note,
    error: b.error,
    customer_visible: !!b.customer_visible,
    has_local: hasLocal(b),
    has_remote: b.remote_state === 'uploaded',
    remote_state: b.remote_state,
    destination: dest ? { id: dest.id, name: dest.name, type: dest.type } : null,
    created_at: b.created_at,
    finished_at: b.finished_at,
  };
  if (opts.staff) {
    out.policy_id = b.policy_id;
    out.run_id = b.run_id;
    out.created_by = b.created_by;
    out.remote_error = b.remote_error;
    out.orphan = b.account_id === null;
    out.owner_id = b.owner_id;
    out.reseller_id = b.reseller_id;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Time zone helpers for schedules
// ---------------------------------------------------------------------------------------------

function tzParts(ms: number, tz: string) {
  const f = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const p: Record<string, number> = {};
  for (const x of f.formatToParts(new Date(ms))) if (x.type !== 'literal') p[x.type] = Number(x.value);
  return p;
}

function safeTz(tz: string): string {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return tz;
  } catch {
    return 'UTC';
  }
}

/** UTC instant (ms) of a wall-clock time in a time zone. */
function zonedToUtc(y: number, mo: number, d: number, h: number, mi: number, tz: string): number {
  const target = Date.UTC(y, mo - 1, d, h, mi);
  let guess = target;
  for (let i = 0; i < 3; i++) {
    const p = tzParts(guess, tz);
    const offset = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - guess;
    guess = target - offset;
  }
  return guess;
}

/** Next run (UTC Date) strictly after `after` for a policy schedule in the server time zone. */
export function nextRunAt(p: Pick<PolicyRow, 'schedule' | 'weekday' | 'monthday' | 'time'>, after: Date, tzName?: string): Date {
  const tz = safeTz(tzName || (getSetting<any>('server')?.timezone ?? 'UTC'));
  const [hh, mm] = p.time.split(':').map(Number);
  const base = tzParts(after.getTime(), tz);
  for (let i = 0; i <= 400; i++) {
    const day = new Date(Date.UTC(base.year, base.month - 1, base.day + i));
    const y = day.getUTCFullYear();
    const mo = day.getUTCMonth() + 1;
    const d = day.getUTCDate();
    if (p.schedule === 'weekly' && day.getUTCDay() !== p.weekday) continue;
    if (p.schedule === 'monthly') {
      const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
      if (d !== Math.min(p.monthday, last)) continue;
    }
    const at = zonedToUtc(y, mo, d, hh, mm, tz);
    if (at > after.getTime()) return new Date(at);
  }
  return new Date(after.getTime() + 86_400_000);
}

export const nowSql = () => sqlDate();

/** Append a line to a TEXT log column (capped). */
export function appendLog(table: 'backup_runs' | 'backup_restores', id: number, line: string) {
  const stampLine = `[${new Date().toISOString().slice(11, 19)}] ${line}\n`;
  run(`UPDATE ${table} SET log = substr(log || ?, -60000) WHERE id = ?`, stampLine, id);
}

export function accountsOfRun(rows: { id: number }[]) {
  return rows.map((r) => r.id);
}

export const safeNameRe = /^[A-Za-z0-9][A-Za-z0-9._-]{0,200}$/;

/** Reject user-provided names that could be treated as options or paths. */
export function assertSafeFileName(name: string): string {
  if (!safeNameRe.test(name) || name.includes('..')) throw httpError.badRequest(m('Nama file tidak valid.', 'Invalid file name.'));
  return name;
}

// ---------------------------------------------------------------------------------------------
// Validation of untrusted archive content (uploaded Krevia backups, cPanel tarballs)
// ---------------------------------------------------------------------------------------------

/** Document root relative to the home: plain path segments only (it ends up in nginx `root` lines). */
const DOCROOT_RE = /^[A-Za-z0-9._@+~-]+(\/[A-Za-z0-9._@+~-]+)*$/;

/** Cleaned relative document root, or null when it is unsafe (caller falls back to the default). */
export function safeDocroot(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim().replace(/^\/+|\/+$/g, '');
  if (!s || s.length > 255 || !DOCROOT_RE.test(s) || s.split('/').some((x) => x === '..' || x === '.')) return null;
  return s;
}

/** Normalised domain name or null (names from archives go into nginx/BIND/Postfix configs). */
export function safeDomainName(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > 253) return null;
  const r = zDomain.safeParse(v);
  return r.success ? r.data : null;
}

/** Local part of an email address, or null. */
export function safeMailLocal(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const r = zEmailLocal.safeParse(v);
  return r.success ? r.data : null;
}

/** Dovecot passwd-file hash `{SCHEME}value`: printable ASCII without ':' or whitespace (one passwd-file field). */
export const MAIL_HASH_RE = /^\{[A-Z0-9.-]{2,32}\}[!-9;-~]{0,500}$/;

/**
 * A manifest hash is only taken over when its scheme is a known crypt scheme AND its work factor is bounded: every
 * login against a mailbox burns that CPU inside the Dovecot auth process, so an uploaded archive must not be able to
 * plant `$2y$31$` / `rounds=999999999` / huge argon2 hashes. (Locked `!` values are always fine.)
 */
export function mailHashAcceptable(h: unknown): h is string {
  if (typeof h !== 'string' || !MAIL_HASH_RE.test(h)) return false;
  const m = /^\{([A-Z0-9.-]+)\}(.*)$/.exec(h);
  if (!m) return false;
  const [, scheme, v] = m;
  if (v === '' || v.startsWith('!')) return ['SHA512-CRYPT', 'SHA256-CRYPT', 'MD5-CRYPT', 'BLF-CRYPT', 'ARGON2ID', 'ARGON2I'].includes(scheme);
  switch (scheme) {
    case 'SHA512-CRYPT':
    case 'SHA256-CRYPT': {
      const r = /^\$[56]\$(?:rounds=(\d{1,10})\$)?/.exec(v);
      if (!r) return false;
      return r[1] === undefined || Number(r[1]) <= 100_000;
    }
    case 'MD5-CRYPT':
      return v.startsWith('$1$');
    case 'BLF-CRYPT': {
      const r = /^\$2[abxy]\$(\d{2})\$/.exec(v);
      return !!r && Number(r[1]) >= 4 && Number(r[1]) <= 12;
    }
    case 'ARGON2ID':
    case 'ARGON2I': {
      const r = /^\$argon2(?:id|i)\$v=\d+\$m=(\d{1,9}),t=(\d{1,4}),p=(\d{1,3})\$/.exec(v);
      return !!r && Number(r[1]) <= 65_536 && Number(r[2]) <= 6 && Number(r[3]) <= 4;
    }
    default:
      return false;
  }
}

/** Forwarder destination: an email address or `@domain` (domain forward). Null when invalid. */
export function safeForwardDest(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  if (v.startsWith('@')) {
    const d = safeDomainName(v.slice(1));
    return d ? `@${d}` : null;
  }
  const r = zEmail.safeParse(v);
  return r.success && !/[\s,:|"]/.test(r.data) ? r.data : null;
}

export function allBackupsOf(accountId: number) {
  return all<BackupRow>('SELECT * FROM backups WHERE account_id = ? ORDER BY id DESC', accountId);
}

/** Error text in Indonesian (panel default) for logs, job errors and stored error columns. */
export function errMsg(e: unknown): string {
  if (e instanceof HttpError) return pickMsg(e.msg, 'id');
  return e instanceof Error ? e.message : String(e);
}
