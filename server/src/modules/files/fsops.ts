/**
 * File operations of the file manager. All work happens inside the account home (see paths.ts),
 * new files/folders are chowned to the account user (linux mode), never root-owned.
 */
import { randomBytes } from 'node:crypto';
import { createWriteStream, promises as fs, constants as fsc, type Stats } from 'node:fs';
import path from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { all, get, insert, run } from '../../core/db.ts';
import { httpError } from '../../core/http.ts';
import { sys } from '../../core/system.ts';
import type { AccountRow } from '../../core/types.ts';
import { sqlDate } from '../../core/util.ts';
import { isTextName, kindOf, mimeOf, permString } from './mime.ts';
import {
  assertParentInside, assertQuota, basename, chmodAs, chmodChecked, chownNew, copyAs, copyFileChecked, openChecked, cleanName, dirname, ensurePrivateDir, fsError, guard,
  isReserved, join, mkdirAs, moveAs, octalMode, ownerFor, remainingBytes, removeAs, resolvePath, RESERVED_TOP, TRASH_DIR, type Resolved,
} from './paths.ts';

export const EDIT_MAX_BYTES = 2 * 1024 * 1024;
export const SYNC_COPY_LIMIT_BYTES = 64 * 1024 * 1024;
const SCAN_MAX_ENTRIES = 400_000;
const SCAN_MAX_MS = 20_000;

// ------------------------------------------------------------------ entries

export interface Entry {
  name: string;
  path: string;
  type: 'dir' | 'file' | 'link';
  size: number;
  mtime: string;
  mtime_ms: number;
  mode: string;
  perms: string;
  mime: string | null;
  kind: string;
  editable: boolean;
  hidden: boolean;
  target?: string;
  broken?: boolean;
}

const octal = (mode: number) => (mode & 0o7777).toString(8).padStart(4, '0');

export function entryFrom(parentRel: string, name: string, st: Stats, link?: { target: string; broken: boolean; stat?: Stats }): Entry {
  const eff = link?.stat ?? st;
  const isDir = eff.isDirectory();
  const type: Entry['type'] = link ? 'link' : isDir ? 'dir' : 'file';
  return {
    name,
    path: join(parentRel, name),
    type,
    size: isDir ? 0 : eff.size,
    mtime: sqlDate(st.mtime),
    mtime_ms: Math.floor(st.mtimeMs),
    mode: octal(st.mode),
    perms: permString(st.mode, isDir, !!link),
    mime: isDir ? null : mimeOf(name),
    kind: isDir ? 'folder' : kindOf(name),
    editable: !isDir && eff.size <= EDIT_MAX_BYTES && isTextName(name),
    hidden: name.startsWith('.'),
    ...(link ? { target: link.target, broken: link.broken } : {}),
  };
}

async function entryAt(parentRel: string, name: string, machine: string, homeReal: string): Promise<Entry | null> {
  let st: Stats;
  try {
    st = await fs.lstat(machine);
  } catch {
    return null;
  }
  if (!st.isSymbolicLink()) {
    if (!st.isFile() && !st.isDirectory()) return null; // sockets, fifos, devices are hidden
    return entryFrom(parentRel, name, st);
  }
  let target = '';
  try {
    target = await fs.readlink(machine);
  } catch {
    /* ignore */
  }
  try {
    const real = await fs.realpath(machine);
    const rel = path.relative(homeReal, real);
    const outside = rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);
    const tst = await fs.stat(real);
    return entryFrom(parentRel, name, st, { target: outside ? '(di luar folder akun)' : rel.split(path.sep).join('/'), broken: outside, stat: tst });
  } catch {
    return entryFrom(parentRel, name, st, { target, broken: true });
  }
}

export async function listDirectory(account: AccountRow, rel: string, hidden: boolean): Promise<{ dir: Resolved; entries: Entry[] }> {
  const dir = await resolvePath(account, rel, { mustExist: true, type: 'dir' });
  const homeReal = await fs.realpath(sys.path(account.home_dir));
  const names = await guard(() => fs.readdir(dir.machine));
  const entries: Entry[] = [];
  const batch = 64;
  const visible = names.filter((n) => (hidden || !n.startsWith('.')) && !(dir.rel === '' && RESERVED_TOP.includes(n)) && !n.startsWith('.kp-tmp-'));
  for (let i = 0; i < visible.length; i += batch) {
    const part = await Promise.all(visible.slice(i, i + batch).map((n) => entryAt(dir.rel, n, path.join(dir.machine, n), homeReal)));
    for (const e of part) if (e) entries.push(e);
  }
  return { dir, entries };
}

export async function treeChildren(account: AccountRow, rel: string, hidden: boolean) {
  const dir = await resolvePath(account, rel, { mustExist: true, type: 'dir' });
  const names = await guard(() => fs.readdir(dir.machine, { withFileTypes: true }));
  const out: { name: string; path: string; has_children: boolean }[] = [];
  for (const d of names) {
    if (!d.isDirectory()) continue;
    if (!hidden && d.name.startsWith('.')) continue;
    if (dir.rel === '' && RESERVED_TOP.includes(d.name)) continue;
    let has = false;
    try {
      const sub = await fs.readdir(path.join(dir.machine, d.name), { withFileTypes: true });
      has = sub.some((s) => s.isDirectory() && (hidden || !s.name.startsWith('.')));
    } catch {
      /* unreadable folder */
    }
    out.push({ name: d.name, path: join(dir.rel, d.name), has_children: has });
  }
  out.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
  return { path: dir.rel, items: out };
}

export async function statEntry(account: AccountRow, rel: string): Promise<Entry> {
  const r = await resolvePath(account, rel, { followLast: false, mustExist: true });
  const homeReal = await fs.realpath(sys.path(account.home_dir));
  const e = await entryAt(dirname(r.rel), basename(r.rel) || '', r.machine, homeReal);
  if (!e) throw httpError.notFound();
  if (r.rel === '') e.name = '';
  return e;
}

// ------------------------------------------------------------------ site roots (protected)

export function siteRoots(account: AccountRow): string[] {
  const rows = all<{ document_root: string | null }>('SELECT document_root FROM domains WHERE account_id = ?', account.id);
  const set = new Set<string>(['public_html']);
  for (const r of rows) if (r.document_root) set.add(r.document_root.replace(/^\/+|\/+$/g, ''));
  return [...set];
}

/** Refuse to delete/move/rename the home itself or a folder that is (or contains) a website document root. */
export function assertNotSiteRoot(account: AccountRow, rel: string) {
  if (rel === '') {
    throw httpError.badRequest({ id: 'Folder utama akun tidak dapat diubah atau dihapus.', en: 'The account home folder cannot be changed or deleted.' });
  }
  for (const root of siteRoots(account)) {
    if (root === rel || root.startsWith(`${rel}/`)) {
      throw httpError.conflict({
        id: `"${rel}" adalah folder root situs (document root) atau berisi root situs. Ubah dulu document root domain sebelum menghapus atau memindahkannya.`,
        en: `"${rel}" is a website document root or contains one. Change the domain's document root first.`,
      });
    }
  }
}

// ------------------------------------------------------------------ mkdir / write

export async function ensureDir(account: AccountRow, rel: string): Promise<Resolved> {
  const clean = (await resolvePath(account, rel)).rel;
  if (clean === '') return resolvePath(account, '');
  const parts = clean.split('/');
  let cur = '';
  for (const p of parts) {
    cur = join(cur, p);
    const r = await resolvePath(account, cur);
    if (r.stat) {
      if (!r.stat.isDirectory()) {
        throw httpError.conflict({ id: `"${cur}" sudah ada dan bukan folder.`, en: `"${cur}" already exists and is not a folder.` });
      }
      continue;
    }
    await guard(async () => {
      await assertParentInside(account, r.machine);
      await mkdirAs(account, r.machine, 0o755);
      if (!sys.isLinux) await chownNew(account, r.machine);
    });
  }
  return resolvePath(account, clean, { mustExist: true, type: 'dir' });
}

export async function makeDirectory(account: AccountRow, rel: string): Promise<Entry> {
  const r = await resolvePath(account, rel, { followLast: false });
  if (r.rel === '') throw httpError.badRequest({ id: 'Nama folder wajib diisi.', en: 'A folder name is required.' });
  cleanName(basename(r.rel));
  if (r.stat) throw httpError.conflict({ id: 'File atau folder dengan nama itu sudah ada.', en: 'A file or folder with that name already exists.' });
  assertQuota(account, 0, 1);
  // documented behaviour: missing parent folders are created too (each one as the account user)
  await ensureDir(account, dirname(r.rel) === '.' ? '' : dirname(r.rel));
  await guard(async () => {
    await assertParentInside(account, r.machine);
    await mkdirAs(account, r.machine, 0o755);
    if (!sys.isLinux) await chownNew(account, r.machine);
  });
  return statEntry(account, r.rel);
}

class Counter extends Transform {
  bytes = 0;
  private max: number;
  constructor(max: number) {
    super();
    this.max = max;
  }
  override _transform(chunk: Buffer, _enc: BufferEncoding, cb: (err?: Error | null, data?: Buffer) => void) {
    this.bytes += chunk.length;
    if (this.bytes > this.max) {
      cb(
        httpError.limit({
          id: 'Kuota disk akun Anda tidak cukup untuk file ini. Hapus file yang tidak terpakai atau tingkatkan paket hosting.',
          en: 'Your disk quota is not large enough for this file. Delete unused files or upgrade your hosting plan.',
        }),
      );
      return;
    }
    cb(null, chunk);
  }
}

export interface WriteResult {
  rel: string;
  size: number;
  created: boolean;
  mtime_ms: number;
}

/** Atomic write (temp file in the same folder + rename). `source` may be a stream (uploads). */
export async function writeFileAtomic(
  account: AccountRow,
  rel: string,
  source: Buffer | string | Readable,
  opts: { overwrite?: boolean; followLast?: boolean; ensureParents?: boolean; mode?: number } = {},
): Promise<WriteResult> {
  const target = await resolvePath(account, rel, { followLast: opts.followLast ?? false });
  if (target.rel === '') throw httpError.badRequest({ id: 'Nama file wajib diisi.', en: 'A file name is required.' });
  cleanName(basename(target.rel));
  if (target.stat?.isDirectory()) throw httpError.conflict({ id: 'Sudah ada folder dengan nama itu.', en: 'A folder with that name already exists.' });
  if (target.stat && opts.overwrite === false) throw httpError.conflict({ id: 'File dengan nama itu sudah ada.', en: 'A file with that name already exists.' });
  if (opts.ensureParents) await ensureDir(account, dirname(target.rel));
  await resolvePath(account, dirname(target.rel), { mustExist: true, type: 'dir' });
  const existing = target.stat;
  const room = remainingBytes(account) + (existing ? existing.size : 0);
  if (!existing) assertQuota(account, 0, 1);
  const tmp = path.join(path.dirname(target.machine), `.kp-tmp-${randomBytes(6).toString('hex')}`);
  const mode = existing ? existing.mode & 0o7777 : opts.mode ?? 0o644;
  let size = 0;
  try {
    await guard(async () => {
      await assertParentInside(account, target.machine);
      if (sys.isLinux) {
        // B11: the bytes are streamed into the temp file by the account user, then chmod + rename run as that user too
        const src: Buffer | Readable = typeof source === 'string' ? Buffer.from(source, 'utf8') : source;
        if (Buffer.isBuffer(src) && src.length > room) throw httpError.limit({ id: 'Kuota disk akun Anda tidak cukup untuk file ini.', en: 'Your disk quota is not large enough for this file.' });
        const counter = new Counter(room);
        const written = await sys.writeAs(account.username, tmp, src, { accountId: account.id, transform: counter });
        size = written === false ? 0 : written;
        await sys.execAs(account.username, 'chmod', [octalMode(mode), '--', tmp], { accountId: account.id });
        await assertParentInside(account, target.machine);
        await moveAs(account, tmp, target.machine);
        return;
      }
      if (typeof source === 'string' || Buffer.isBuffer(source)) {
        const buf = typeof source === 'string' ? Buffer.from(source, 'utf8') : source;
        if (buf.length > room) throw httpError.limit({ id: 'Kuota disk akun Anda tidak cukup untuk file ini.', en: 'Your disk quota is not large enough for this file.' });
        await fs.writeFile(tmp, buf, { flag: 'wx', mode });
        size = buf.length;
      } else {
        const counter = new Counter(room);
        await pipeline(source, counter, createWriteStream(tmp, { flags: 'wx', mode: mode & 0o777 }));
        size = counter.bytes;
      }
      await chmodChecked(tmp, mode);
      await fs.rename(tmp, target.machine);
    });
  } catch (err) {
    if (sys.isLinux) await sys.execAs(account.username, 'rm', ['-f', '--', tmp], { accountId: account.id, allowFail: true }).catch(() => {});
    else await fs.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
  const st = await fs.stat(target.machine);
  return { rel: target.rel, size, created: !existing, mtime_ms: Math.floor(st.mtimeMs) };
}

export async function readText(account: AccountRow, rel: string) {
  const r = await resolvePath(account, rel, { mustExist: true, type: 'file' });
  const st = r.stat!;
  if (st.size > EDIT_MAX_BYTES) {
    throw httpError.badRequest({
      id: `File terlalu besar untuk diedit di browser (maks. ${EDIT_MAX_BYTES / 1024 / 1024} MB). Unduh atau gunakan FTP.`,
      en: `The file is too large to edit in the browser (max ${EDIT_MAX_BYTES / 1024 / 1024} MB). Download it or use FTP.`,
    });
  }
  const buf = await guard(async () => {
    const fh = await openChecked(r.machine, fsc.O_RDONLY, r.stat);
    try {
      return await fh.readFile();
    } finally {
      await fh.close();
    }
  });
  if (buf.subarray(0, 8192).includes(0)) {
    throw httpError.badRequest({ id: 'File ini berisi data biner, bukan teks, sehingga tidak dapat diedit.', en: 'This file contains binary data and cannot be edited as text.' });
  }
  return {
    path: r.rel,
    name: basename(r.rel),
    content: buf.toString('utf8'),
    size: st.size,
    mtime: sqlDate(st.mtime),
    mtime_ms: Math.floor(st.mtimeMs),
    mode: octal(st.mode),
    encoding: 'utf-8',
  };
}

// ------------------------------------------------------------------ tree size / copy / move / remove

export interface TreeSize {
  bytes: number;
  files: number;
  dirs: number;
  truncated: boolean;
}

export async function treeSize(machine: string, cap = SCAN_MAX_ENTRIES): Promise<TreeSize> {
  const out: TreeSize = { bytes: 0, files: 0, dirs: 0, truncated: false };
  const started = Date.now();
  async function walk(dir: string) {
    if (out.truncated) return;
    let items: import('node:fs').Dirent[];
    try {
      items = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const it of items) {
      if (out.files + out.dirs >= cap || Date.now() - started > SCAN_MAX_MS) {
        out.truncated = true;
        return;
      }
      const p = path.join(dir, it.name);
      if (it.isDirectory()) {
        out.dirs++;
        await walk(p);
      } else if (it.isFile() || it.isSymbolicLink()) {
        try {
          const st = await fs.lstat(p);
          out.bytes += st.size;
          out.files++;
        } catch {
          /* vanished */
        }
      }
    }
  }
  const st = await fs.lstat(machine);
  if (st.isDirectory()) {
    out.dirs++;
    await walk(machine);
  } else {
    out.bytes = st.size;
    out.files = 1;
  }
  return out;
}

interface CopyStats {
  files: number;
  dirs: number;
  skipped: number;
  bytes: number;
}

async function copyRec(account: AccountRow, src: string, dst: string, overwrite: boolean, stats: CopyStats) {
  const st = await fs.lstat(src);
  if (st.isSymbolicLink() || (!st.isFile() && !st.isDirectory())) {
    stats.skipped++;
    return;
  }
  if (st.isDirectory()) {
    let existing: Stats | null = null;
    try {
      existing = await fs.lstat(dst);
    } catch {
      /* new */
    }
    if (existing && !existing.isDirectory()) throw httpError.conflict({ id: `"${path.basename(dst)}" sudah ada dan bukan folder.`, en: `"${path.basename(dst)}" already exists and is not a folder.` });
    if (!existing) {
      await assertParentInside(account, dst);
      await fs.mkdir(dst, { mode: st.mode & 0o777 });
      await chownNew(account, dst);
    }
    stats.dirs++;
    for (const name of await fs.readdir(src)) await copyRec(account, path.join(src, name), path.join(dst, name), overwrite, stats);
    return;
  }
  let existing: Stats | null = null;
  try {
    existing = await fs.lstat(dst);
  } catch {
    /* new */
  }
  if (existing) {
    if (!overwrite) throw httpError.conflict({ id: `File "${path.basename(dst)}" sudah ada.`, en: `File "${path.basename(dst)}" already exists.` });
    if (existing.isDirectory()) throw httpError.conflict({ id: `"${path.basename(dst)}" adalah folder.`, en: `"${path.basename(dst)}" is a folder.` });
    await fs.rm(dst, { force: true });
  }
  assertQuota(account, st.size, 1);
  await assertParentInside(account, dst);
  await copyFileChecked(src, dst, st, st.mode & 0o777);
  await chmodChecked(dst, st.mode & 0o777);
  await chownNew(account, dst);
  stats.files++;
  stats.bytes += st.size;
}

/**
 * Dry run of a copy (lstat only, nothing is read or written): counts what `cp` will create and finds the conflicts the
 * in-process copy would refuse (a file where a folder must go and vice versa; existing files when not overwriting).
 */
async function planCopy(src: string, dst: string, overwrite: boolean, stats: CopyStats): Promise<void> {
  const st = await fs.lstat(src);
  let existing: Stats | null = null;
  try {
    existing = await fs.lstat(dst);
  } catch {
    /* new */
  }
  if (st.isSymbolicLink() || (!st.isFile() && !st.isDirectory())) {
    stats.skipped++;
    return;
  }
  if (st.isDirectory()) {
    if (existing && !existing.isDirectory()) throw httpError.conflict({ id: `"${path.basename(dst)}" sudah ada dan bukan folder.`, en: `"${path.basename(dst)}" already exists and is not a folder.` });
    stats.dirs++;
    for (const name of await fs.readdir(src)) await planCopy(path.join(src, name), path.join(dst, name), overwrite, stats);
    return;
  }
  if (existing) {
    if (!overwrite) throw httpError.conflict({ id: `File "${path.basename(dst)}" sudah ada.`, en: `File "${path.basename(dst)}" already exists.` });
    if (existing.isDirectory()) throw httpError.conflict({ id: `"${path.basename(dst)}" adalah folder.`, en: `"${path.basename(dst)}" is a folder.` });
  }
  stats.files++;
  stats.bytes += st.size;
}

export interface Transfer {
  from: string;
  to: string;
}

/** Work out destination paths for `paths` placed into folder `destination`. */
export async function planTransfers(account: AccountRow, paths: string[], destination: string): Promise<{ plan: Transfer[]; dest: Resolved }> {
  const dest = await resolvePath(account, destination, { mustExist: true, type: 'dir' });
  const plan: Transfer[] = [];
  const seen = new Set<string>();
  for (const p of paths) {
    const src = await resolvePath(account, p, { followLast: false, mustExist: true });
    assertNotSiteRoot(account, src.rel);
    const to = join(dest.rel, basename(src.rel));
    if (seen.has(to)) throw httpError.badRequest({ id: `Dua item memiliki nama yang sama ("${basename(src.rel)}").`, en: `Two items have the same name ("${basename(src.rel)}").` });
    seen.add(to);
    if (src.stat!.isDirectory() && (to === src.rel || to.startsWith(`${src.rel}/`))) {
      throw httpError.badRequest({ id: 'Folder tidak dapat disalin atau dipindahkan ke dalam dirinya sendiri.', en: 'A folder cannot be copied or moved into itself.' });
    }
    plan.push({ from: src.rel, to });
  }
  return { plan, dest };
}

export async function findConflicts(account: AccountRow, plan: Transfer[]): Promise<string[]> {
  const out: string[] = [];
  for (const t of plan) {
    const d = await resolvePath(account, t.to, { followLast: false });
    if (d.stat && d.rel !== t.from) out.push(d.rel);
  }
  return out;
}

export async function copyItems(account: AccountRow, plan: Transfer[], overwrite: boolean, onProgress?: (done: number, total: number) => void): Promise<CopyStats> {
  const stats: CopyStats = { files: 0, dirs: 0, skipped: 0, bytes: 0 };
  let i = 0;
  for (const t of plan) {
    const src = await resolvePath(account, t.from, { followLast: false, mustExist: true });
    const dst = await resolvePath(account, t.to, { followLast: false });
    if (src.stat!.isSymbolicLink()) {
      stats.skipped++;
      continue;
    }
    // a directory can only merge into a directory; compare real paths to stop copying into itself
    if (src.stat!.isDirectory() && (dst.machine === src.machine || dst.machine.startsWith(src.machine + path.sep))) {
      throw httpError.badRequest({ id: 'Folder tidak dapat disalin ke dalam dirinya sendiri.', en: 'A folder cannot be copied into itself.' });
    }
    await guard(async () => {
      if (sys.isLinux) {
        // B11: the copy itself runs as the account user (`cp -R -P`), the panel only plans and checks the quota
        const one: CopyStats = { files: 0, dirs: 0, skipped: 0, bytes: 0 };
        await planCopy(src.machine, dst.machine, overwrite, one);
        assertQuota(account, one.bytes, one.files + one.dirs);
        await assertParentInside(account, dst.machine);
        await copyAs(account, src.machine, dst.machine);
        stats.files += one.files;
        stats.dirs += one.dirs;
        stats.skipped += one.skipped;
        stats.bytes += one.bytes;
      } else await copyRec(account, src.machine, dst.machine, overwrite, stats);
    });
    onProgress?.(++i, plan.length);
  }
  return stats;
}

export async function moveItems(account: AccountRow, plan: Transfer[], overwrite: boolean): Promise<void> {
  for (const t of plan) {
    const src = await resolvePath(account, t.from, { followLast: false, mustExist: true });
    const dst = await resolvePath(account, t.to, { followLast: false });
    if (dst.machine === src.machine) continue;
    if (dst.stat) {
      if (!overwrite) throw httpError.conflict({ id: `"${basename(dst.rel)}" sudah ada di folder tujuan.`, en: `"${basename(dst.rel)}" already exists in the destination.` });
      if (dst.stat.isDirectory() || src.stat!.isDirectory()) {
        throw httpError.conflict({ id: 'Folder dengan nama yang sama sudah ada di tujuan; hapus atau ganti nama terlebih dulu.', en: 'A folder with the same name exists in the destination; delete or rename it first.' });
      }
    }
    await guard(async () => {
      await assertParentInside(account, dst.machine);
      await assertParentInside(account, src.machine);
      await moveAs(account, src.machine, dst.machine);
    });
  }
}

export async function renameItem(account: AccountRow, rel: string, newName: string, overwrite = false): Promise<Entry> {
  const src = await resolvePath(account, rel, { followLast: false, mustExist: true });
  assertNotSiteRoot(account, src.rel);
  const name = cleanName(newName);
  const to = join(dirname(src.rel), name);
  const dst = await resolvePath(account, to, { followLast: false });
  if (dst.machine !== src.machine) {
    if (dst.stat && !(overwrite && dst.stat.isFile() && src.stat!.isFile())) {
      throw httpError.conflict({ id: `"${name}" sudah ada di folder ini.`, en: `"${name}" already exists in this folder.` });
    }
    await guard(async () => {
      await assertParentInside(account, dst.machine);
      await assertParentInside(account, src.machine);
      await moveAs(account, src.machine, dst.machine);
    });
  }
  return statEntry(account, to);
}

export async function removeItem(account: AccountRow, rel: string): Promise<void> {
  const r = await resolvePath(account, rel, { followLast: false, mustExist: true });
  assertNotSiteRoot(account, r.rel);
  await guard(async () => {
    await assertParentInside(account, r.machine);
    await removeAs(account, r.machine);
  });
}

export async function chmodItems(
  account: AccountRow, paths: string[], mode: number, opts: { recursive: boolean; applyTo: 'all' | 'files' | 'dirs' },
): Promise<number> {
  let changed = 0;
  // collected first (lstat only), then applied as the account user in batches (B11, see chmodAs)
  let queue: { machine: string; mode: number; st: Stats }[] = [];
  const apply = async (machine: string, st: Stats, filtered: boolean) => {
    if (st.isSymbolicLink()) return;
    const isDir = st.isDirectory();
    if (filtered && ((opts.applyTo === 'files' && isDir) || (opts.applyTo === 'dirs' && !isDir))) return;
    // keep the setgid bit of directories (document roots rely on it)
    queue.push({ machine, mode: mode | (isDir ? st.mode & 0o2000 : 0), st });
    changed++;
  };
  const walk = async (machine: string) => {
    for (const it of await fs.readdir(machine, { withFileTypes: true })) {
      const p = path.join(machine, it.name);
      const st = await fs.lstat(p);
      await apply(p, st, true);
      if (st.isDirectory() && opts.recursive) await walk(p);
    }
  };
  for (const p of paths) {
    const r = await resolvePath(account, p, { followLast: false, mustExist: true });
    if (r.rel === '') throw httpError.badRequest({ id: 'Izin folder utama akun tidak dapat diubah.', en: 'Permissions of the account home cannot be changed.' });
    await guard(async () => {
      queue = [];
      await apply(r.machine, r.stat!, false);
      if (r.stat!.isDirectory() && opts.recursive) await walk(r.machine);
      await chmodAs(account, queue);
    });
  }
  return changed;
}

// ------------------------------------------------------------------ search

/** Wildcard limits of the file search: keep the matcher cheap even for hostile patterns. */
const GLOB_MAX_LEN = 100;
const GLOB_MAX_STARS = 6;

/** Normalise a `*` / `?` pattern (consecutive stars collapse) and reject patterns that are too long or too wild. */
export function compileGlob(pattern: string): string {
  if (pattern.length > GLOB_MAX_LEN) {
    throw httpError.badRequest({ id: `Pola pencarian terlalu panjang (maks. ${GLOB_MAX_LEN} karakter).`, en: `The search pattern is too long (max ${GLOB_MAX_LEN} characters).` });
  }
  const p = pattern.replace(/\*{2,}/g, '*');
  if ((p.match(/\*/g)?.length ?? 0) > GLOB_MAX_STARS) {
    throw httpError.badRequest({ id: `Terlalu banyak wildcard * (maks. ${GLOB_MAX_STARS}).`, en: `Too many * wildcards (max ${GLOB_MAX_STARS}).` });
  }
  return p;
}

/** Linear-space iterative glob matcher (`*` = any run, `?` = one char), no RegExp: no catastrophic backtracking. */
export function globMatch(pattern: string, text: string): boolean {
  let p = 0;
  let t = 0;
  let star = -1;
  let mark = 0;
  while (t < text.length) {
    if (p < pattern.length && (pattern[p] === '?' || pattern[p] === text[t])) {
      p++;
      t++;
    } else if (p < pattern.length && pattern[p] === '*') {
      star = p++;
      mark = t;
    } else if (star >= 0) {
      p = star + 1;
      t = ++mark;
    } else return false;
  }
  while (p < pattern.length && pattern[p] === '*') p++;
  return p === pattern.length;
}

export async function searchNames(account: AccountRow, rel: string, query: string, opts: { hidden: boolean; limit: number }) {
  const base = await resolvePath(account, rel, { mustExist: true, type: 'dir' });
  const q = query.trim().toLowerCase();
  if (!q) throw httpError.badRequest({ id: 'Kata kunci pencarian wajib diisi.', en: 'A search term is required.' });
  const glob = /[*?]/.test(q) ? compileGlob(q) : null;
  const hit = (name: string) => (glob ? globMatch(glob, name.toLowerCase()) : name.toLowerCase().includes(q));
  const results: Entry[] = [];
  let visited = 0;
  let truncated = false;
  const started = Date.now();
  const walk = async (machine: string, relDir: string, depth: number) => {
    if (truncated || depth > 16) return;
    let items: import('node:fs').Dirent[];
    try {
      items = await fs.readdir(machine, { withFileTypes: true });
    } catch {
      return;
    }
    for (const it of items) {
      if (results.length >= opts.limit || visited > 100_000 || Date.now() - started > 8000) {
        truncated = true;
        return;
      }
      visited++;
      if (relDir === '' && RESERVED_TOP.includes(it.name)) continue;
      if (!opts.hidden && it.name.startsWith('.')) continue;
      const p = path.join(machine, it.name);
      if (hit(it.name)) {
        try {
          const st = await fs.lstat(p);
          if (st.isFile() || st.isDirectory() || st.isSymbolicLink()) results.push(entryFrom(relDir, it.name, st));
        } catch {
          /* vanished */
        }
      }
      if (it.isDirectory()) await walk(p, join(relDir, it.name), depth + 1);
    }
  };
  await walk(base.machine, base.rel, 0);
  return { path: base.rel, query, items: results, truncated };
}

// ------------------------------------------------------------------ trash

export interface TrashRow {
  id: number;
  account_id: number;
  name: string;
  original_path: string;
  trash_path: string;
  is_dir: number;
  size: number;
  deleted_by: number | null;
  deleted_at: string;
}

export async function moveToTrash(account: AccountRow, rel: string, userId: number | null): Promise<TrashRow> {
  const r = await resolvePath(account, rel, { followLast: false, mustExist: true });
  assertNotSiteRoot(account, r.rel);
  const name = basename(r.rel);
  const isDir = r.stat!.isDirectory();
  let size = r.stat!.size;
  if (isDir) size = (await treeSize(r.machine, 50_000)).bytes;
  const id = insert('files_trash', {
    account_id: account.id,
    name,
    original_path: r.rel,
    trash_path: '',
    is_dir: isDir ? 1 : 0,
    size,
    deleted_by: userId,
  });
  const trashRel = `${TRASH_DIR}/${id}/${name}`;
  try {
    // symlink-safe: a user-made `.trash -> /etc` link is removed instead of followed by the root-run chmod/chown
    await ensurePrivateDir(account, TRASH_DIR);
    const slot = await ensurePrivateDir(account, `${TRASH_DIR}/${id}`);
    const dst = await resolvePath(account, trashRel, { followLast: false, allowReserved: true });
    await guard(async () => {
      await assertParentInside(account, dst.machine);
      await moveAs(account, r.machine, dst.machine);
    });
    run('UPDATE files_trash SET trash_path = ? WHERE id = ?', trashRel, id);
    const meta = path.join(slot.machine, '.kp-meta.json');
    const metaText = JSON.stringify({ id, name, original_path: r.rel, is_dir: isDir, size, deleted_at: sqlDate() }, null, 2);
    // the metadata file is written by the account user as well (never a root write into a tenant folder)
    await (async () => {
      if ((await sys.writeAs(account.username, meta, Buffer.from(metaText), { accountId: account.id })) === false) await fs.writeFile(meta, metaText, { mode: 0o600, flag: 'wx' });
      else await sys.execAs(account.username, 'chmod', ['0600', '--', meta], { accountId: account.id });
    })().catch(() => {});
  } catch (err) {
    run('DELETE FROM files_trash WHERE id = ?', id);
    throw err;
  }
  return get<TrashRow>('SELECT * FROM files_trash WHERE id = ?', id)!;
}

async function trashDir(account: AccountRow, id: number): Promise<Resolved> {
  return resolvePath(account, `${TRASH_DIR}/${id}`, { followLast: false, allowReserved: true });
}

export async function restoreFromTrash(account: AccountRow, row: TrashRow, opts: { overwrite: boolean; restoreTo?: string }): Promise<string> {
  const src = await resolvePath(account, row.trash_path, { followLast: false, allowReserved: true });
  if (!src.stat) {
    run('DELETE FROM files_trash WHERE id = ?', row.id);
    throw httpError.notFound({ id: 'File di sampah sudah tidak ada.', en: 'The file is no longer in the trash.' });
  }
  const targetRel = opts.restoreTo ? resolveRestoreTarget(opts.restoreTo, row.name) : row.original_path;
  const dst = await resolvePath(account, targetRel, { followLast: false });
  assertParentSafe(dst.rel);
  if (dst.stat) {
    if (!opts.overwrite) {
      throw httpError.conflict(
        { id: `"${dst.rel}" sudah ada. Pilih lokasi lain atau izinkan penimpaan.`, en: `"${dst.rel}" already exists. Choose another location or allow overwriting.` },
        { conflicts: [dst.rel] },
      );
    }
    if (dst.stat.isDirectory() || src.stat.isDirectory()) {
      throw httpError.conflict({ id: 'Folder dengan nama yang sama sudah ada; pilih lokasi lain.', en: 'A folder with the same name exists; choose another location.' });
    }
  }
  await ensureDir(account, dirname(dst.rel));
  await guard(async () => {
    await assertParentInside(account, dst.machine);
    await moveAs(account, src.machine, dst.machine);
  });
  const td = await trashDir(account, row.id);
  await removeAs(account, td.machine).catch(() => {});
  run('DELETE FROM files_trash WHERE id = ?', row.id);
  return dst.rel;
}

function assertParentSafe(rel: string) {
  if (isReserved(rel)) throw httpError.forbidden({ id: 'Lokasi pemulihan tidak diizinkan.', en: 'That restore location is not allowed.' });
}

function resolveRestoreTarget(restoreTo: string, name: string): string {
  // restoreTo is a folder; keep the original name
  return join(restoreTo.replace(/^\/+|\/+$/g, ''), name);
}

export async function purgeTrashRow(account: AccountRow, row: TrashRow) {
  const td = await trashDir(account, row.id);
  await guard(() => removeAs(account, td.machine));
  run('DELETE FROM files_trash WHERE id = ?', row.id);
}

export async function purgeExpiredTrash(days = 30): Promise<number> {
  const cutoff = sqlDate(new Date(Date.now() - days * 86400_000));
  const rows = all<TrashRow>('SELECT * FROM files_trash WHERE deleted_at < ?', cutoff);
  let n = 0;
  for (const row of rows) {
    const account = get<AccountRow>('SELECT * FROM accounts WHERE id = ?', row.account_id);
    if (!account) continue;
    try {
      await purgeTrashRow(account, row);
      n++;
    } catch {
      /* keep for the next run */
    }
  }
  return n;
}

// ------------------------------------------------------------------ disk usage

export interface UsageItem {
  name: string;
  path: string;
  type: 'dir' | 'file';
  bytes: number;
  files: number;
  percent: number;
}

export async function usageOf(account: AccountRow, rel: string) {
  const base = await resolvePath(account, rel, { mustExist: true, type: 'dir', allowReserved: true });
  const names = await guard(() => fs.readdir(base.machine, { withFileTypes: true }));
  const items: UsageItem[] = [];
  let truncated = false;
  for (const it of names) {
    const p = path.join(base.machine, it.name);
    try {
      if (it.isDirectory()) {
        const s = await treeSize(p);
        truncated ||= s.truncated;
        items.push({ name: it.name, path: join(base.rel, it.name), type: 'dir', bytes: s.bytes, files: s.files, percent: 0 });
      } else if (it.isFile() || it.isSymbolicLink()) {
        const st = await fs.lstat(p);
        items.push({ name: it.name, path: join(base.rel, it.name), type: 'file', bytes: st.size, files: 1, percent: 0 });
      }
    } catch {
      /* vanished */
    }
  }
  const total = items.reduce((a, b) => a + b.bytes, 0);
  for (const i of items) i.percent = total ? Math.round((i.bytes / total) * 1000) / 10 : 0;
  items.sort((a, b) => b.bytes - a.bytes);
  return { path: base.rel, total_bytes: total, total_files: items.reduce((a, b) => a + b.files, 0), items, truncated };
}

export async function largestItems(account: AccountRow, limit: number) {
  const home = sys.path(account.home_dir);
  const files: { path: string; bytes: number }[] = [];
  const dirs: { path: string; bytes: number }[] = [];
  let count = 0;
  let truncated = false;
  const started = Date.now();
  const pushTop = (arr: { path: string; bytes: number }[], item: { path: string; bytes: number }) => {
    arr.push(item);
    arr.sort((a, b) => b.bytes - a.bytes);
    if (arr.length > limit) arr.length = limit;
  };
  async function walk(machine: string, rel: string): Promise<number> {
    let total = 0;
    let items: import('node:fs').Dirent[];
    try {
      items = await fs.readdir(machine, { withFileTypes: true });
    } catch {
      return 0;
    }
    for (const it of items) {
      if (count++ > SCAN_MAX_ENTRIES || Date.now() - started > SCAN_MAX_MS) {
        truncated = true;
        break;
      }
      const p = path.join(machine, it.name);
      const r = join(rel, it.name);
      if (it.isDirectory()) {
        const sub = await walk(p, r);
        total += sub;
        pushTop(dirs, { path: r, bytes: sub });
      } else if (it.isFile()) {
        try {
          const st = await fs.lstat(p);
          total += st.size;
          pushTop(files, { path: r, bytes: st.size });
        } catch {
          /* vanished */
        }
      }
    }
    return total;
  }
  const total = await walk(home, '');
  return { total_bytes: total, files, dirs, truncated };
}
