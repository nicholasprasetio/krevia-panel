/**
 * Compress / extract (zip, tar.gz). In linux mode the system tools (zip, unzip, tar) run AS THE ACCOUNT USER
 * (uid/gid), so permissions confine them naturally. In sim mode the same commands are recorded in
 * system_commands and the work is done for real inside the sandbox with adm-zip / tar.
 */
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { create as tarCreate, extract as tarExtract } from 'tar';
import { httpError } from '../../core/http.ts';
import { SysError, sys } from '../../core/system.ts';
import type { AccountRow } from '../../core/types.ts';
import { ensureDir, treeSize } from './fsops.ts';
import { assertParentInside, basename, cleanName, dirname, guard, join, moveAs, remainingBytes, resolvePath, type Resolved } from './paths.ts';

export type ArchiveFormat = 'zip' | 'tar.gz';

export function formatOf(name: string): ArchiveFormat | 'tar' | null {
  const n = name.toLowerCase();
  if (n.endsWith('.zip')) return 'zip';
  if (n.endsWith('.tar.gz') || n.endsWith('.tgz')) return 'tar.gz';
  if (n.endsWith('.tar')) return 'tar';
  return null;
}

const opts = (account: AccountRow, extra: Record<string, unknown> = {}) => ({
  accountId: account.id,
  timeoutMs: 30 * 60_000,
  ...(sys.isLinux ? { uid: account.uid ?? undefined, gid: account.gid ?? undefined } : {}),
  ...extra,
});

/**
 * Temporary archive next to the destination (same folder → atomic rename, inside the account quota).
 * No shared ~/tmp folder: a user-made `tmp -> /etc` symlink must never be chmod/chowned by the root-run panel.
 */
function tmpFile(dest: Resolved, ext: string): { server: string; machine: string } {
  const name = `.kp-tmp-${randomBytes(6).toString('hex')}${ext}`;
  return { server: path.posix.join(path.posix.dirname(dest.abs), name), machine: path.join(path.dirname(dest.machine), name) };
}

export interface CompressResult {
  path: string;
  size: number;
  format: ArchiveFormat;
  items: number;
}

export async function compressItems(
  account: AccountRow, paths: string[], destRel: string, format: ArchiveFormat, overwrite: boolean,
  progress?: (pct: number, msg: string) => void,
): Promise<CompressResult> {
  if (!paths.length) throw httpError.badRequest({ id: 'Pilih minimal satu file atau folder.', en: 'Select at least one file or folder.' });
  const srcs = [];
  for (const p of paths) srcs.push(await resolvePath(account, p, { followLast: false, mustExist: true }));
  const parent = dirname(srcs[0].rel);
  if (srcs.some((s) => dirname(s.rel) !== parent)) {
    throw httpError.badRequest({ id: 'Semua item yang dikompres harus berada di folder yang sama.', en: 'All items to compress must be in the same folder.' });
  }
  const parentR = await resolvePath(account, parent, { mustExist: true, type: 'dir' });
  const dest = await resolvePath(account, destRel, { followLast: false });
  cleanName(basename(dest.rel));
  const want = format === 'zip' ? '.zip' : '.tar.gz';
  if (!dest.rel.toLowerCase().endsWith(want) && !(format === 'tar.gz' && dest.rel.toLowerCase().endsWith('.tgz'))) {
    throw httpError.badRequest({ id: `Nama arsip harus berakhiran ${want}.`, en: `The archive name must end with ${want}.` });
  }
  if (srcs.some((s) => dest.rel === s.rel || dest.rel.startsWith(`${s.rel}/`))) {
    throw httpError.badRequest({ id: 'Arsip tidak boleh disimpan di dalam folder yang sedang dikompres.', en: 'The archive cannot be saved inside a folder that is being compressed.' });
  }
  if (dest.stat && !overwrite) throw httpError.conflict({ id: `"${basename(dest.rel)}" sudah ada.`, en: `"${basename(dest.rel)}" already exists.` });
  if (dest.stat?.isDirectory()) throw httpError.conflict({ id: 'Tujuan adalah folder.', en: 'The destination is a folder.' });
  await ensureDir(account, dirname(dest.rel));
  const names = srcs.map((s) => basename(s.rel)).map((n) => (n.startsWith('-') ? `./${n}` : n));
  const tmp = tmpFile(dest, format === 'zip' ? '.zip' : '.tar.gz');
  progress?.(10, 'Mengompres…');
  try {
    if (format === 'zip') {
      await sys.exec('zip', ['-r', '-q', '-y', tmp.server, ...names], opts(account, { cwd: parentR.abs }));
    } else {
      await sys.exec('tar', ['-czf', tmp.server, '-C', parentR.abs, '--', ...names], opts(account));
    }
    if (sys.isSim) {
      if (format === 'zip') {
        const zip = new AdmZip();
        for (const s of srcs) {
          if (s.stat!.isSymbolicLink()) continue;
          if (s.stat!.isDirectory()) zip.addLocalFolder(s.machine, basename(s.rel));
          else zip.addLocalFile(s.machine, '', basename(s.rel));
        }
        zip.writeZip(tmp.machine);
      } else {
        await tarCreate({ gzip: true, file: tmp.machine, cwd: parentR.machine, portable: true, follow: false }, srcs.map((s) => basename(s.rel)));
      }
    }
    const st = await fs.stat(tmp.machine).catch(() => null);
    if (!st) throw httpError.server({ id: 'Pembuatan arsip gagal.', en: 'Creating the archive failed.' });
    if (st.size > remainingBytes(account)) {
      throw httpError.limit({ id: 'Kuota disk tidak cukup untuk menyimpan arsip ini.', en: 'Not enough disk quota to store this archive.' });
    }
    progress?.(90, 'Menyimpan arsip…');
    // B11: the archive was written by the account user (zip/tar run with its uid); the rename runs as that user too
    await guard(async () => {
      await assertParentInside(account, dest.machine);
      await moveAs(account, tmp.machine, dest.machine);
    });
    return { path: dest.rel, size: st.size, format, items: srcs.length };
  } finally {
    if (sys.isLinux) await sys.execAs(account.username, 'rm', ['-f', '--', tmp.machine], { accountId: account.id, allowFail: true }).catch(() => {});
    else await fs.rm(tmp.machine, { force: true }).catch(() => {});
  }
}

export interface ExtractResult {
  destination: string;
  bytes: number;
  files: number;
}

function safeEntryName(name: string): string | null {
  const norm = path.posix.normalize(name.replace(/\\/g, '/'));
  if (norm.startsWith('/') || norm === '..' || norm.startsWith('../') || norm.includes('\0')) return null;
  return norm === '.' ? null : norm.replace(/\/+$/, '');
}

/**
 * Linux: the system unzip/tar create symlink entries as-is, but the documented behaviour is "symlink entries are skipped".
 * A stamp file (in the destination, created as the account user) marks the start; afterwards every symlink created
 * after it (ctime) is removed, again as the account user. Pre-existing symlinks are never touched. No-op in sim mode.
 */
async function stampBefore(account: AccountRow, destAbs: string): Promise<string | null> {
  if (!sys.isLinux) return null;
  const stamp = path.posix.join(destAbs, `.kp-stamp-${randomBytes(6).toString('hex')}`);
  await sys.exec('touch', [stamp], opts(account));
  return stamp;
}

async function dropNewSymlinks(account: AccountRow, destAbs: string, stamp: string | null): Promise<void> {
  if (!stamp) return;
  try {
    await sys.exec('find', [destAbs, '-type', 'l', '-cnewer', stamp, '-delete'], opts(account, { allowFail: true }));
  } finally {
    await sys.exec('rm', ['-f', '--', stamp], opts(account, { allowFail: true }));
  }
}

export async function extractArchive(
  account: AccountRow, archiveRel: string, destRel: string | undefined, overwrite: boolean,
  progress?: (pct: number, msg: string) => void,
): Promise<ExtractResult> {
  const arc = await resolvePath(account, archiveRel, { mustExist: true, type: 'file' });
  const fmt = formatOf(arc.rel);
  if (!fmt) throw httpError.badRequest({ id: 'Format arsip tidak didukung. Gunakan .zip, .tar.gz, .tgz atau .tar.', en: 'Unsupported archive format. Use .zip, .tar.gz, .tgz or .tar.' });
  const dest = await ensureDir(account, destRel ?? dirname(arc.rel));
  progress?.(10, 'Mengekstrak…');
  if (fmt === 'zip') {
    // unzip exits 1 for warnings (e.g. "stripped absolute path spec"): the safe entries are still extracted
    const stamp = await stampBefore(account, dest.abs);
    const uz = await sys.exec('unzip', ['-q', overwrite ? '-o' : '-n', arc.abs, '-d', dest.abs], opts(account, { allowFail: true }));
    if (uz.code > 1) throw new SysError('unzip', uz);
    await dropNewSymlinks(account, dest.abs, stamp);
    if (sys.isSim) {
      const zip = new AdmZip(arc.machine);
      const entries = zip.getEntries();
      const total = entries.reduce((a, e) => a + (e.header.size || 0), 0);
      if (total > remainingBytes(account)) {
        throw httpError.limit({ id: 'Kuota disk tidak cukup untuk mengekstrak arsip ini.', en: 'Not enough disk quota to extract this archive.' });
      }
      for (const e of entries) {
        const name = safeEntryName(e.entryName);
        if (!name) continue; // zip-slip / absolute entry names are skipped
        const unixMode = (e.header.attr >>> 16) & 0o170000;
        if (unixMode === 0o120000) continue; // symlinks are never created
        const target = path.join(dest.machine, ...name.split('/'));
        if (path.relative(dest.machine, target).startsWith('..')) continue;
        if (e.isDirectory) {
          await fs.mkdir(target, { recursive: true });
          continue;
        }
        if (!overwrite) {
          try {
            await fs.lstat(target);
            continue;
          } catch {
            /* does not exist */
          }
        }
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(target, e.getData(), { mode: ((e.header.attr >>> 16) & 0o777) || 0o644 });
      }
    }
  } else {
    const stamp = await stampBefore(account, dest.abs);
    await sys.exec(
      'tar',
      ['-xf', arc.abs, '-C', dest.abs, '--no-same-owner', '--no-same-permissions', ...(overwrite ? [] : ['--skip-old-files'])],
      opts(account),
    );
    await dropNewSymlinks(account, dest.abs, stamp);
    if (sys.isSim) {
      await tarExtract({
        file: arc.machine,
        cwd: dest.machine,
        keep: !overwrite,
        preservePaths: false,
        filter: (_p, entry: any) => entry.type === 'File' || entry.type === 'Directory',
      });
    }
  }
  const size = await treeSize(dest.machine, 100_000).catch(() => ({ bytes: 0, files: 0 }));
  return { destination: dest.rel, bytes: size.bytes, files: size.files };
}

export function defaultArchiveName(paths: string[], format: ArchiveFormat): string {
  const first = basename(paths[0] ?? 'arsip');
  const base = paths.length === 1 ? first.replace(/\.[^.]+$/, '') || first : 'arsip';
  return `${base}${format === 'zip' ? '.zip' : '.tar.gz'}`;
}

export { join as joinRel };
