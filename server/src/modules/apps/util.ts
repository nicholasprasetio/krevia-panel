/** Shared helpers of the apps module: row types, errors, path safety, command helpers. */
import fs from 'node:fs';
import path from 'node:path';
import { all, get, json, run, update } from '../../core/db.ts';
import { HttpError, httpError, type Msg } from '../../core/http.ts';
import { allowCommands, sys, type ExecOptions, type ExecResult } from '../../core/system.ts';
import type { AccountRow, DomainRow } from '../../core/types.ts';
import { getAccount } from '../../core/provision.ts';
import { randomAlnum, sqlDate } from '../../core/util.ts';
import { catalogApp, latestCache, targetVersion, cmpVersion, versionApp, type CatalogApp } from './catalog.ts';

allowCommands(['php8.1', 'php8.2', 'php8.3', 'php8.4', 'php8.5']);

export type InstallStatus = 'installing' | 'ready' | 'failed' | 'upgrading' | 'deleting' | 'cloning';

export interface InstallRow {
  id: number;
  account_id: number;
  app: string;
  version: string;
  domain_id: number | null;
  domain: string;
  path: string;
  directory: string;
  title: string;
  admin_user: string | null;
  admin_email: string | null;
  language: string;
  db_engine: string | null;
  db_name: string | null;
  db_user: string | null;
  db_prefix: string | null;
  status: InstallStatus;
  error: string | null;
  job_id: number | null;
  auto_update: number;
  staging_of: number | null;
  meta: string;
  created_by: number | null;
  created_at: string;
  updated_at: string;
  last_upgraded_at: string | null;
}

export const WP_APPS = new Set(['wordpress', 'woocommerce']);
export const isWp = (row: Pick<InstallRow, 'app'>) => WP_APPS.has(row.app);

/** An error whose message is safe to show to the customer. */
export class AppError extends Error {
  msg: Msg;
  constructor(msg: Msg) {
    super(typeof msg === 'string' ? msg : msg.en);
    this.msg = msg;
  }
}

export function toMsg(e: unknown): { id: string; en: string } {
  const m = e instanceof AppError || e instanceof HttpError ? e.msg : null;
  if (m) return typeof m === 'string' ? { id: m, en: m } : m;
  return { id: 'Terjadi kesalahan saat memproses aplikasi. Periksa log pekerjaan untuk detailnya.', en: 'Something went wrong while processing the application. Check the job log for details.' };
}

export function errorText(e: unknown): string {
  const msg: any = e instanceof Error ? e.message : String(e);
  return String(msg).replace(/\s+/g, ' ').slice(0, 500);
}

// ---------------------------------------------------------------------------------------------
// install rows
// ---------------------------------------------------------------------------------------------
export function getInstall(id: number): InstallRow | undefined {
  return get<InstallRow>('SELECT * FROM app_installs WHERE id = ?', id);
}

export function loadInstall(account: AccountRow, id: unknown): InstallRow {
  const n = Number(id);
  const row = Number.isInteger(n) ? get<InstallRow>('SELECT * FROM app_installs WHERE id = ? AND account_id = ?', n, account.id) : undefined;
  if (!row) throw httpError.notFound({ id: 'Instalasi tidak ditemukan.', en: 'Installation not found.' });
  return row;
}

export function metaOf(row: Pick<InstallRow, 'meta'>): Record<string, any> {
  return json<Record<string, any>>(row.meta, {});
}

/** Shallow merge into the meta JSON column. */
export function setMeta(id: number, patch: Record<string, any>): Record<string, any> {
  const row = getInstall(id);
  const meta = { ...(row ? metaOf(row) : {}), ...patch };
  for (const k of Object.keys(meta)) if (meta[k] === undefined) delete meta[k];
  run("UPDATE app_installs SET meta = ?, updated_at = datetime('now') WHERE id = ?", JSON.stringify(meta), id);
  return meta;
}

export function touch(id: number, patch: Record<string, any>) {
  update('app_installs', id, { ...patch, updated_at: sqlDate() });
}

export function domainRow(id: number | null): DomainRow | undefined {
  return id ? get<DomainRow>('SELECT * FROM domains WHERE id = ?', id) : undefined;
}

export function siteUrl(row: Pick<InstallRow, 'domain' | 'path' | 'domain_id'>): string {
  const d = domainRow(row.domain_id);
  const scheme = d && (d.ssl_enabled || d.force_https) ? 'https' : 'http';
  return `${scheme}://${row.domain}${row.path ? `/${row.path}` : ''}`;
}

export function appOf(row: Pick<InstallRow, 'app'>): CatalogApp {
  return catalogApp(row.app) ?? ({ key: row.app, name: row.app, admin_path: '/', upgradable: false, preserve: [], php_min: '0', php_extensions: [], db_engines: [], languages: [], has_admin: false, category: 'cms', installer: 'archive', description: { id: '', en: '' }, homepage: '', license: '', version: '', min_disk_mb: 0, min_memory_mb: 0, notes: [] } as CatalogApp);
}

/** Version the install would be upgraded to (null = already current or not upgradable by the panel). */
export function latestFor(row: Pick<InstallRow, 'app' | 'version'>): string | null {
  const app = catalogApp(row.app);
  if (!app) return null;
  const target = targetVersion(versionApp(app));
  return cmpVersion(target, row.version) > 0 ? target : null;
}

export { latestCache };

export function accountOf(row: Pick<InstallRow, 'account_id'>): AccountRow {
  const a = getAccount(row.account_id);
  if (!a) throw new AppError({ id: 'Akun hosting tidak ditemukan.', en: 'Hosting account not found.' });
  return a;
}

export function allInstalls(accountId: number): InstallRow[] {
  return all<InstallRow>('SELECT * FROM app_installs WHERE account_id = ? ORDER BY id', accountId);
}

// ---------------------------------------------------------------------------------------------
// in-memory secrets (admin password never touches the DB or job payloads)
// ---------------------------------------------------------------------------------------------
export interface InstallSecrets {
  adminPassword?: string;
  woocommerce?: boolean;
}
const secrets = new Map<number, InstallSecrets>();
export const putSecrets = (id: number, s: InstallSecrets) => void secrets.set(id, s);
export const takeSecrets = (id: number) => secrets.get(id);
export const dropSecrets = (id: number) => void secrets.delete(id);

// ---------------------------------------------------------------------------------------------
// paths
// ---------------------------------------------------------------------------------------------
/** Normalised relative install path: '' or 'a/b'. Throws on anything suspicious. */
export function cleanPath(input: string): string {
  const rel = String(input ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!rel) return '';
  const segs = rel.split('/');
  if (segs.length > 3) throw httpError.badRequest({ id: 'Folder instalasi terlalu dalam (maksimal 3 tingkat).', en: 'The install folder is too deep (maximum 3 levels).' });
  for (const s of segs) {
    if (!/^[a-z0-9][a-z0-9._-]{0,40}$/i.test(s) || s.includes('..') || ['.well-known', 'cgi-bin'].includes(s.toLowerCase())) {
      throw httpError.badRequest({ id: 'Folder instalasi hanya boleh berisi huruf, angka, titik, minus, dan garis bawah.', en: 'The install folder may only contain letters, digits, dots, hyphens and underscores.' });
    }
  }
  return segs.map((s) => s.toLowerCase()).join('/');
}

export function homeRealPath(account: AccountRow): string | null {
  try {
    return fs.realpathSync(sys.path(account.home_dir));
  } catch {
    return null;
  }
}

/** Refuse paths that (after resolving symlinks) leave the account home. */
export function assertInsideHome(account: AccountRow, serverPath: string) {
  const home = homeRealPath(account);
  const norm = path.posix.normalize(serverPath);
  if (norm.includes('\0') || !(norm === account.home_dir || norm.startsWith(account.home_dir + '/'))) throw new AppError({ id: 'Lokasi di luar folder akun tidak diizinkan.', en: 'Locations outside the account folder are not allowed.' });
  if (!home) return;
  // resolve the deepest existing ancestor
  let probe = sys.path(norm);
  while (probe && !fs.existsSync(probe)) {
    const up = path.dirname(probe);
    if (up === probe) break;
    probe = up;
  }
  let real: string;
  try {
    real = fs.realpathSync(probe);
  } catch {
    return;
  }
  if (real !== home && !real.startsWith(home + path.sep)) throw new AppError({ id: 'Lokasi di luar folder akun tidak diizinkan.', en: 'Locations outside the account folder are not allowed.' });
}

/** Names that may already sit in a fresh document root without blocking an install. */
export const IGNORABLE = new Set(['.well-known', 'cgi-bin', '.ftpquota', '.DS_Store', 'lost+found']);
export const PLACEHOLDERS = new Set(['index.html', 'index.htm', 'default.html', 'default.htm']);

/**
 * Panel-owned storage (root only). Upgrade backups' database dumps + metadata and temporary dumps live here so that
 * root never writes into a folder the account user controls (a planted symlink could redirect the write).
 * `xfer` is 0711: files are dropped there under an unguessable name, chowned to the user and copied by the user.
 */
// NOT under /var/lib/krevia (0700): the account user must traverse to xfer/ to copy a staged file into its home
export const PANEL_DIR = '/var/lib/krevia-apps';
export const BACKUP_DIR = `${PANEL_DIR}/backups`;
export const TMP_DIR = `${PANEL_DIR}/tmp`;
export const XFER_DIR = `${PANEL_DIR}/xfer`;

export async function ensurePanelDirs() {
  await sys.mkdir(PANEL_DIR, { mode: 0o711 });
  await sys.mkdir(BACKUP_DIR, { mode: 0o700 });
  await sys.mkdir(TMP_DIR, { mode: 0o700 });
  await sys.mkdir(XFER_DIR, { mode: 0o711 });
}

const octal = (mode: number) => '0' + mode.toString(8);

/** mkdir -p as the account user (sim: sandbox mkdir). */
export async function userMkdir(account: AccountRow, dir: string, mode = 0o755) {
  assertInsideHome(account, dir);
  if (sys.isSim) return sys.mkdir(dir, { mode, owner: account.username });
  await asUser(account, 'mkdir', ['-p', '-m', octal(mode), '--', dir]);
}

/** Write a file inside the account home as the account user (never as root through a user-controlled path). */
export async function userWriteFile(account: AccountRow, dest: string, content: string, mode = 0o644) {
  assertInsideHome(account, dest);
  if (sys.isSim) return sys.writeFile(dest, content, { mode, owner: account.username, mkdir: true });
  await userMkdir(account, path.posix.dirname(dest));
  await ensurePanelDirs();
  const tmp = `${XFER_DIR}/${randomAlnum(32)}`;
  await sys.writeFile(tmp, content, { mode: 0o600, owner: account.username, mkdir: false });
  try {
    await asUser(account, 'cp', ['--', tmp, dest]);
    await asUser(account, 'chmod', ['--', octal(mode), dest]);
  } finally {
    await sys.remove(tmp).catch(() => {});
  }
}

/** rm -rf as the account user (sim: sandbox remove). */
export async function userRemove(account: AccountRow, p: string) {
  assertInsideHome(account, p);
  if (path.posix.normalize(p) === account.home_dir) throw new AppError({ id: 'Folder home tidak boleh dihapus.', en: 'The home folder cannot be removed.' });
  if (sys.isSim) return sys.remove(p, { recursive: true });
  await asUser(account, 'rm', ['-rf', '--', p]);
}

/** mv as the account user (sim: sandbox rename). */
export async function userRename(account: AccountRow, from: string, to: string) {
  assertInsideHome(account, from);
  assertInsideHome(account, to);
  if (sys.isSim) return sys.rename(from, to);
  await asUser(account, 'mv', ['-T', '--', from, to]);
}

/** Read a text file of the account; refuses symlinks leaving the home. Reads at most the last `maxBytes`. */
export async function userReadFile(account: AccountRow, file: string, maxBytes = 1024 * 1024): Promise<{ text: string; size: number } | null> {
  assertInsideHome(account, file);
  const real = sys.path(file);
  let st: fs.Stats;
  try {
    st = fs.statSync(real);
  } catch {
    return null;
  }
  if (!st.isFile()) return null;
  const len = Math.min(st.size, maxBytes);
  const buf = Buffer.alloc(len);
  const fd = fs.openSync(real, 'r');
  try {
    fs.readSync(fd, buf, 0, len, st.size - len);
  } finally {
    fs.closeSync(fd);
  }
  return { text: buf.toString('utf8'), size: st.size };
}

export async function nonEmptyEntries(dir: string): Promise<string[]> {
  return (await sys.readDir(dir)).filter((n) => !IGNORABLE.has(n) && !PLACEHOLDERS.has(n));
}

// ---------------------------------------------------------------------------------------------
// commands
// ---------------------------------------------------------------------------------------------
export function phpCmd(version: string): string {
  return /^8\.[1-5]$/.test(version) ? `php${version}` : 'php';
}

/** Run a command as the account's Linux user (sim: recorded in system_commands). */
export async function asUser(account: AccountRow, cmd: string, args: string[], o: ExecOptions = {}): Promise<ExecResult> {
  const ids = await sys.ids(account.username);
  const env = { HOME: account.home_dir, COMPOSER_HOME: `${account.home_dir}/.composer`, WP_CLI_CACHE_DIR: `${account.home_dir}/.wp-cli/cache`, ...(o.env ?? {}) };
  return sys.exec(cmd, args, { accountId: account.id, timeoutMs: 600_000, ...o, uid: ids.uid, gid: ids.gid, env });
}

export function phpVersionOfInstall(account: AccountRow, row: Pick<InstallRow, 'domain_id'>): string {
  const d = domainRow(row.domain_id);
  return d?.php_version || account.php_version;
}

export function extractJson<T = any>(text: string, fallback: T): T {
  const s = String(text ?? '');
  const starts = [s.indexOf('['), s.indexOf('{')].filter((i) => i >= 0);
  if (!starts.length) return fallback;
  const from = Math.min(...starts);
  const end = Math.max(s.lastIndexOf(']'), s.lastIndexOf('}'));
  try {
    return JSON.parse(s.slice(from, end + 1)) as T;
  } catch {
    return fallback;
  }
}

/** PHP single-quoted string literal. */
export function phpStr(v: string): string {
  return `'${String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

export const stamp = () => new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
