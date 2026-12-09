/**
 * Path confinement for the file manager. Every path from a client is RELATIVE to the account home,
 * validated with path.posix and re-checked on the real file system (symlinks leaving the home are refused).
 */
import { promises as fs, constants as fsc, type Stats } from 'node:fs';
import { z } from 'zod';
import path from 'node:path';
import { get } from '../../core/db.ts';
import { accountLimits } from '../../core/features.ts';
import { HttpError, httpError } from '../../core/http.ts';
import { SysError, sys } from '../../core/system.ts';
import type { AccountRow } from '../../core/types.ts';

/** Top-level folders owned by the panel itself; never reachable through the file manager API. */
export const RESERVED_TOP = ['.trash', '.krevia'];
export const TRASH_DIR = '.trash';

const bad = (id: string, en: string) => httpError.badRequest({ id, en });

/** Normalise a client path. '' (or '.') is the home directory. Rejects absolute paths, '..', NUL, backslashes. */
export function cleanRel(input: unknown): string {
  if (input === undefined || input === null) return '';
  if (typeof input !== 'string') throw bad('Jalur file tidak valid.', 'Invalid file path.');
  if (input.length > 4096) throw bad('Jalur file terlalu panjang.', 'The path is too long.');
  if (input.includes('\0')) throw bad('Jalur file mengandung karakter terlarang.', 'The path contains a forbidden character.');
  if (input.includes('\\')) throw bad('Gunakan tanda / sebagai pemisah folder, bukan \\.', 'Use / as the folder separator, not \\.');
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(input)) throw bad('Jalur file mengandung karakter kontrol.', 'The path contains control characters.');
  if (input.startsWith('/')) throw bad('Jalur harus relatif terhadap folder utama akun (tanpa awalan /).', 'The path must be relative to the account home (no leading /).');
  const parts: string[] = [];
  for (const seg of input.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') throw bad('Jalur tidak boleh memakai "..".', 'The path must not contain "..".');
    if (Buffer.byteLength(seg) > 255) throw bad('Nama file atau folder terlalu panjang (maks. 255 byte).', 'A file or folder name is too long (max 255 bytes).');
    parts.push(seg);
  }
  return parts.join('/');
}

/** Validate a single file/folder name. */
export function cleanName(name: unknown): string {
  if (typeof name !== 'string') throw bad('Nama tidak valid.', 'Invalid name.');
  const n = name.trim();
  if (!n || n === '.' || n === '..') throw bad('Nama tidak boleh kosong, "." atau "..".', 'The name must not be empty, "." or "..".');
  if (n.includes('/') || n.includes('\\') || n.includes('\0')) throw bad('Nama tidak boleh mengandung / \\ atau karakter NUL.', 'The name must not contain / \\ or NUL.');
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(n)) throw bad('Nama mengandung karakter kontrol.', 'The name contains control characters.');
  if (Buffer.byteLength(n) > 255) throw bad('Nama terlalu panjang (maks. 255 byte).', 'The name is too long (max 255 bytes).');
  return n;
}

export const join = (...parts: string[]) => parts.filter(Boolean).join('/');
export const dirname = (rel: string) => (rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '');
export const basename = (rel: string) => (rel.includes('/') ? rel.slice(rel.lastIndexOf('/') + 1) : rel);

export function isReserved(rel: string): boolean {
  const top = rel.split('/')[0];
  return RESERVED_TOP.includes(top);
}

export interface Resolved {
  /** normalised path relative to the home ('' = home) */
  rel: string;
  /** server path (/home/user/…) */
  abs: string;
  /** machine path (sandbox-mapped in sim mode) */
  machine: string;
  /** lstat of the path (null when it does not exist) */
  stat: Stats | null;
}

function inside(base: string, target: string): boolean {
  const r = path.relative(base, target);
  return r === '' || (r !== '..' && !r.startsWith(`..${path.sep}`) && !path.isAbsolute(r));
}

async function realpathNearest(p: string): Promise<string> {
  try {
    return await fs.realpath(p);
  } catch (err: any) {
    if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR') throw err;
    const parent = path.dirname(p);
    if (parent === p) return p;
    return path.join(await realpathNearest(parent), path.basename(p));
  }
}

const escapeErr = () =>
  httpError.forbidden({
    id: 'Jalur ini melewati tautan simbolis yang mengarah ke luar folder akun Anda, sehingga ditolak demi keamanan.',
    en: 'This path goes through a symbolic link that points outside your account folder and was refused for security.',
  });

export interface ResolveOptions {
  /** follow a symlink in the last component (default true; use false to operate on the link itself) */
  followLast?: boolean;
  mustExist?: boolean;
  allowReserved?: boolean;
  /** require the target (when it exists) to be a directory / a regular file */
  type?: 'dir' | 'file';
}

export async function resolvePath(account: AccountRow, relInput: unknown, opts: ResolveOptions = {}): Promise<Resolved> {
  const rel = cleanRel(relInput);
  if (!opts.allowReserved && rel && isReserved(rel)) {
    throw httpError.forbidden({
      id: 'Folder ini dikelola oleh sistem dan tidak dapat diubah dari File Manager. Gunakan menu Sampah untuk memulihkan file.',
      en: 'This folder is managed by the system and cannot be changed from the File Manager. Use the Trash menu to restore files.',
    });
  }
  const abs = rel ? path.posix.join(account.home_dir, rel) : account.home_dir;
  let machine = sys.path(abs);
  const homeReal = await realpathNearest(sys.path(account.home_dir));
  const parentReal = rel ? await realpathNearest(path.dirname(machine)) : homeReal;
  if (!inside(homeReal, parentReal)) throw escapeErr();
  let st: Stats | null = null;
  try {
    st = await fs.lstat(machine);
  } catch (err: any) {
    if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR') throw err;
  }
  if (st?.isSymbolicLink() && opts.followLast !== false) {
    let real: string;
    try {
      real = await fs.realpath(machine);
    } catch {
      throw httpError.badRequest({ id: 'Tautan simbolis ini rusak (tujuannya tidak ada).', en: 'This symbolic link is broken (its target does not exist).' });
    }
    if (!inside(homeReal, real)) throw escapeErr();
    st = await fs.stat(real);
    machine = real;
  }
  if (opts.mustExist && !st) throw httpError.notFound({ id: 'File atau folder tidak ditemukan.', en: 'File or folder not found.' });
  if (st && opts.type === 'dir' && !st.isDirectory()) throw bad('Jalur ini bukan folder.', 'This path is not a folder.');
  if (st && opts.type === 'file' && !st.isFile()) throw bad('Jalur ini bukan file biasa.', 'This path is not a regular file.');
  return { rel, abs, machine, stat: st };
}

// ---------------------------------------------------------------------------------------------
// TOCTOU hardening (the panel touches tenant paths as root): never follow a symlink in the LAST component at the
// moment of use, and make sure the opened inode is the one that was validated. Parent directories are re-validated
// right before each mutating operation (assertParentInside). The remaining window (a parent directory swapped in
// between) can only be closed by running the operation as the account uid/gid - see docs/api/files.md.
// ---------------------------------------------------------------------------------------------
const NOFOLLOW = fsc.O_NOFOLLOW ?? 0;
const NONBLOCK = fsc.O_NONBLOCK ?? 0;

/** Open `machine` without following a final symlink; when `expect` (an lstat taken at validation time) is given the opened inode must match it. */
export async function openChecked(machine: string, flags: number, expect?: Stats | null, mode?: number) {
  let fh;
  try {
    fh = await fs.open(machine, flags | NOFOLLOW | ((flags & (fsc.O_WRONLY | fsc.O_RDWR)) === 0 ? NONBLOCK : 0), mode);
  } catch (err: any) {
    if (err?.code === 'ELOOP') throw escapeErr();
    throw err;
  }
  if (expect && sys.isLinux) {
    const st = await fh.stat();
    if (st.ino !== expect.ino || st.dev !== expect.dev) {
      await fh.close();
      throw escapeErr();
    }
  }
  return fh;
}

/** chmod through an O_NOFOLLOW descriptor: a symlink swapped in after validation can not redirect a root chmod. */
export async function chmodChecked(machine: string, mode: number, expect?: Stats | null): Promise<void> {
  // sim mode on a non-Linux dev machine: no root, no O_NOFOLLOW, directories cannot be opened for fchmod
  if (!sys.isLinux) return fs.chmod(machine, mode);
  const fh = await openChecked(machine, fsc.O_RDONLY, expect);
  try {
    await fh.chmod(mode);
  } finally {
    await fh.close();
  }
}

/** Copy a regular file: the source is opened O_NOFOLLOW (+ inode check), the destination O_EXCL|O_NOFOLLOW. */
export async function copyFileChecked(src: string, dst: string, expectSrc: Stats | null, mode: number): Promise<void> {
  const from = await openChecked(src, fsc.O_RDONLY, expectSrc);
  let to;
  try {
    to = await openChecked(dst, fsc.O_WRONLY | fsc.O_CREAT | fsc.O_EXCL, null, mode);
  } catch (err) {
    await from.close();
    throw err;
  }
  const { pipeline } = await import('node:stream/promises');
  await pipeline(from.createReadStream(), to.createWriteStream());
}

/** The real parent directory of `machine` must (still) be inside the account home. Call right before a mutating operation. */
export async function assertParentInside(account: AccountRow, machine: string): Promise<void> {
  const homeReal = await realpathNearest(sys.path(account.home_dir));
  const parentReal = await realpathNearest(path.dirname(machine));
  if (!inside(homeReal, parentReal)) throw escapeErr();
}

/** Translate low-level fs errors into friendly HttpErrors. Unknown errors are rethrown. */
export function fsError(err: unknown): unknown {
  if (err instanceof HttpError) return err;
  const code = err instanceof SysError ? sysErrorCode(err.stderr) : (err as any)?.code;
  switch (code) {
    case 'ENOENT':
      return httpError.notFound({ id: 'File atau folder tidak ditemukan.', en: 'File or folder not found.' });
    case 'EEXIST':
      return httpError.conflict({ id: 'File atau folder dengan nama itu sudah ada.', en: 'A file or folder with that name already exists.' });
    case 'ENOTEMPTY':
      return httpError.conflict({ id: 'Folder tujuan tidak kosong.', en: 'The destination folder is not empty.' });
    case 'ENOTDIR':
      return bad('Salah satu bagian jalur bukan folder.', 'Part of the path is not a folder.');
    case 'EISDIR':
      return bad('Jalur ini adalah folder, bukan file.', 'This path is a folder, not a file.');
    case 'EACCES':
    case 'EPERM':
      return httpError.forbidden({ id: 'Izin ditolak. Periksa izin (chmod) file atau folder ini.', en: 'Permission denied. Check the permissions (chmod) of this file or folder.' });
    case 'ENOSPC':
    case 'EDQUOT':
      return httpError.limit({ id: 'Kuota disk akun Anda penuh. Hapus file yang tidak terpakai atau tingkatkan paket.', en: 'Your disk quota is full. Delete unused files or upgrade your plan.' });
    case 'ENAMETOOLONG':
      return bad('Nama file atau jalur terlalu panjang.', 'The file name or path is too long.');
    case 'EINVAL':
      return bad('Operasi tidak valid (misalnya memindahkan folder ke dalam dirinya sendiri).', 'Invalid operation (for example moving a folder into itself).');
    case 'EXDEV':
      return bad('Tidak dapat memindahkan antar partisi.', 'Cannot move across file systems.');
    case 'ELOOP':
      return escapeErr();
    default:
      return err;
  }
}

/** errno name for the message a coreutils command printed when it ran as the account user (execAs / writeAs). */
function sysErrorCode(stderr: string): string | undefined {
  const table: [RegExp, string][] = [
    [/Disk quota exceeded/i, 'EDQUOT'], [/No space left/i, 'ENOSPC'], [/Permission denied/i, 'EACCES'], [/Operation not permitted/i, 'EPERM'],
    [/File exists/i, 'EEXIST'], [/Directory not empty/i, 'ENOTEMPTY'], [/Not a directory/i, 'ENOTDIR'], [/Is a directory/i, 'EISDIR'],
    [/No such file or directory/i, 'ENOENT'], [/File name too long/i, 'ENAMETOOLONG'], [/Invalid cross-device link/i, 'EXDEV'],
    [/Too many levels of symbolic links/i, 'ELOOP'], [/cannot (?:move|copy) .* (?:to a subdirectory of itself|into itself)/i, 'EINVAL'],
  ];
  for (const [re, c] of table) if (re.test(stderr)) return c;
  return undefined;
}

export async function guard<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    throw fsError(err);
  }
}

/** uid/gid new files should get: the account user; group follows a setgid parent (docroots use www-data). */
export async function ownerFor(account: AccountRow, parentMachine: string): Promise<{ uid: number; gid: number } | null> {
  if (!sys.isLinux) return null;
  const uid = account.uid ?? 0;
  let gid = account.gid ?? 0;
  try {
    const p = await fs.stat(parentMachine);
    if (p.mode & 0o2000) gid = p.gid;
  } catch {
    /* parent vanished, keep account gid */
  }
  return { uid, gid };
}

export async function chownNew(account: AccountRow, machine: string): Promise<void> {
  const owner = await ownerFor(account, path.dirname(machine));
  if (owner) await fs.lchown(machine, owner.uid, owner.gid);
}

/**
 * Create (or repair) a panel-owned directory inside the home, e.g. `.trash` or `.trash/<id>`.
 * Never follows a symlink: if the user replaced the folder with a link (or a file), the link itself is removed
 * first, so a root-run chmod/chown can never be redirected outside the home. Owner = account uid/gid.
 */
export async function ensurePrivateDir(account: AccountRow, rel: string, mode = 0o700): Promise<Resolved> {
  const r = await resolvePath(account, rel, { followLast: false, allowReserved: true });
  if (r.rel === '') throw new Error('ensurePrivateDir: refusing the home itself');
  const asUser = sys.isLinux;
  if (r.stat && !r.stat.isDirectory()) {
    if (!(await sys.execAs(account.username, 'rm', ['-f', '--', r.machine], { accountId: account.id }))) await fs.rm(r.machine, { force: true });
  }
  if (!r.stat || !r.stat.isDirectory()) {
    if (asUser) await sys.execAs(account.username, 'mkdir', ['-p', '-m', octalMode(mode), '--', r.machine], { accountId: account.id });
    else {
      try {
        await fs.mkdir(r.machine, { mode });
      } catch (err: any) {
        if (err?.code !== 'EEXIST') throw err;
      }
    }
  }
  const st = await fs.lstat(r.machine);
  if (!st.isDirectory()) throw escapeErr();
  // linux: chmod runs as the account user (it can only ever touch the user's own inodes); sim: in-process
  if (!(await sys.execAs(account.username, 'chmod', [octalMode(mode), '--', r.machine], { accountId: account.id }))) await chmodChecked(r.machine, mode, st);
  return { ...r, stat: st };
}

// ---------------------------------------------------------------------------------------------
// Run-as-account file operations (B11). In linux mode every mutating file-manager operation on tenant paths runs as
// the account user (`runuser -u <user>`): a symlink or rename race planted by the tenant can then only ever reach
// files the tenant could touch anyway. In sim mode (`sys.execAs` returns false) the same work happens in-process
// inside the sandbox.
// ---------------------------------------------------------------------------------------------

export const octalMode = (mode: number) => (mode & 0o7777).toString(8).padStart(4, '0');

/** mkdir as the account user (the folder is owned by the user; its group follows a setgid parent). */
export async function mkdirAs(account: AccountRow, machine: string, mode = 0o755): Promise<void> {
  if (await sys.execAs(account.username, 'mkdir', ['-m', octalMode(mode), '--', machine], { accountId: account.id })) return;
  await fs.mkdir(machine, { mode });
}

/** rename/replace as the account user (`mv -T`: never moves INTO an existing folder). */
export async function moveAs(account: AccountRow, from: string, to: string): Promise<void> {
  if (await sys.execAs(account.username, 'mv', ['-T', '--', from, to], { accountId: account.id })) return;
  await fs.rename(from, to);
}

/** Recursive delete as the account user. */
export async function removeAs(account: AccountRow, machine: string): Promise<void> {
  if (await sys.execAs(account.username, 'rm', ['-rf', '--one-file-system', '--', machine], { accountId: account.id })) return;
  await fs.rm(machine, { recursive: true, force: true });
}

/**
 * Copy a file or a whole folder (merging into an existing folder, replacing files) as the account user. Symlinks are
 * copied as links (never followed), so nothing outside the home can be read through them.
 */
export async function copyAs(account: AccountRow, from: string, to: string, timeoutMs = 30 * 60_000): Promise<boolean> {
  return sys.execAs(account.username, 'cp', ['-R', '-P', '--preserve=mode,timestamps', '-T', '--', from, to], { accountId: account.id, timeoutMs });
}

/**
 * chmod a set of paths as the account user (batched per mode). Directories whose setgid bit must survive although
 * their group is not the account's own (document roots: group www-data) cannot be chmodded by the user without the
 * kernel clearing that bit; those go through the descriptor-checked root path (O_NOFOLLOW + inode match).
 */
export async function chmodAs(account: AccountRow, items: { machine: string; mode: number; st: Stats }[]): Promise<void> {
  if (!sys.isLinux) {
    for (const it of items) await chmodChecked(it.machine, it.mode, it.st);
    return;
  }
  const byMode = new Map<number, string[]>();
  for (const it of items) {
    if ((it.mode & 0o2000) && it.st.isDirectory() && it.st.gid !== account.gid) {
      await chmodChecked(it.machine, it.mode, it.st);
      continue;
    }
    const list = byMode.get(it.mode) ?? [];
    list.push(it.machine);
    byMode.set(it.mode, list);
  }
  for (const [mode, list] of byMode) {
    for (let i = 0; i < list.length; i += 200) {
      await sys.execAs(account.username, 'chmod', [octalMode(mode), '--', ...list.slice(i, i + 200)], { accountId: account.id });
    }
  }
}

export function homeOf(account: AccountRow): string {
  return account.home_dir;
}

/** Throw a friendly error if adding `bytes` / `inodes` would exceed the package disk or inode limit. */
export function assertQuota(account: AccountRow, bytes: number, inodes = 1) {
  const limits = accountLimits(account);
  const row = get<{ disk_used_mb: number; inodes_used: number }>('SELECT disk_used_mb, inodes_used FROM accounts WHERE id = ?', account.id);
  if (limits.disk_mb > 0) {
    const used = (row?.disk_used_mb ?? 0) * 1024 * 1024;
    if (used + bytes > limits.disk_mb * 1024 * 1024) {
      throw httpError.limit({
        id: `Kuota disk ${limits.disk_mb} MB akan terlampaui. Hapus file yang tidak terpakai atau tingkatkan paket hosting Anda.`,
        en: `The ${limits.disk_mb} MB disk quota would be exceeded. Delete unused files or upgrade your hosting plan.`,
      });
    }
  }
  if (limits.inodes > 0 && (row?.inodes_used ?? 0) + inodes > limits.inodes) {
    throw httpError.limit({
      id: `Batas jumlah file (${limits.inodes}) akan terlampaui.`,
      en: `The file-count limit (${limits.inodes}) would be exceeded.`,
    });
  }
}

/** Remaining bytes before the disk quota is hit (Infinity when unlimited). */
export function remainingBytes(account: AccountRow): number {
  const limits = accountLimits(account);
  if (limits.disk_mb <= 0) return Number.POSITIVE_INFINITY;
  const row = get<{ disk_used_mb: number }>('SELECT disk_used_mb FROM accounts WHERE id = ?', account.id);
  return Math.max(0, limits.disk_mb * 1024 * 1024 - (row?.disk_used_mb ?? 0) * 1024 * 1024);
}

// ------------------------------------------------------------------ zod helpers for query strings / route params

/** query flag: true for `1`/`true`, false for `0`/`false`/empty/missing */
export const zFlag = z
  .union([z.boolean(), z.enum(['0', '1', 'true', 'false', ''])])
  .optional()
  .transform((v) => v === true || v === '1' || v === 'true');
export const zQueryPath = z.string().max(4096).optional().default('');
export const zPageNo = z.coerce.number().int().min(1).max(1_000_000).optional();
export const zPerPage = (max: number) => z.coerce.number().int().min(1).max(max).optional();
/** positive integer route parameter (ids); anything else → 400 */
export const zId = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);
