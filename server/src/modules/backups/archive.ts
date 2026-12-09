/**
 * Archive layer: create tar.gz backups (tar CLI as root in linux mode, `tar` npm package on the sandbox in sim mode),
 * read manifests, index/browse archives, extract safely and copy restored files into a home directory as the account user.
 *
 * Archive layout (also what the cPanel importer maps onto):
 *   manifest.json                  <- always the FIRST member (cheap to read)
 *   databases/<engine>-<name>.sql  <- plain SQL dumps
 *   homedir/...                    <- the account home (mail lives in homedir/mail), numeric owners preserved
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { gunzipSync, gzipSync, createGunzip } from 'node:zlib';
import { create as tarCreate, extract as tarExtract, list as tarList } from 'tar';
import { httpError } from '../../core/http.ts';
import { repairDocrootPerms } from '../../core/provision.ts';
import { allowCommands, sys } from '../../core/system.ts';
import type { AccountRow } from '../../core/types.ts';
import { m } from './lib.ts';

allowCommands(['tar', 'cp', 'chown', 'mkdir']);

export interface ArchiveEntry {
  path: string; // relative to homedir/, '' never included
  type: 'file' | 'dir' | 'symlink' | 'other';
  size: number;
  mtime: number; // unix seconds
  mode: number;
  link?: string;
}

const sha256File = (file: string): Promise<string> =>
  new Promise((resolve, reject) => {
    const h = createHash('sha256');
    fs.createReadStream(file).on('data', (c) => h.update(c)).on('error', reject).on('end', () => resolve(h.digest('hex')));
  });
export { sha256File };

// ---------------------------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------------------------

export interface CreateOpts {
  account: AccountRow;
  /** server path of the staging dir that holds manifest.json (+ databases/) */
  stage: string;
  /** machine path of the final archive */
  out: string;
  /** false = no home content */
  home: false | { excludes: string[]; mailOnly: boolean; skipMail: boolean };
  hasDatabases: boolean;
}

/** Strip characters that GNU tar would treat as wildcards in --exclude patterns. */
const safeExclude = (rel: string) => rel.replace(/^\.?\//, '').replace(/[\\*?[\]]/g, (c) => `\\${c}`);

export async function createArchive(o: CreateOpts): Promise<{ size: number; sha256: string }> {
  const tmp = `${o.out}.partial`;
  await fsp.mkdir(path.dirname(o.out), { recursive: true, mode: 0o700 });
  await fsp.rm(tmp, { force: true });
  const members = ['manifest.json', ...(o.hasDatabases ? ['databases'] : [])];
  const args = ['--create', '--gzip', '--file', tmp, '--numeric-owner', '--warning=no-file-changed', '--ignore-failed-read', '-C', o.stage, ...members];
  if (o.home) {
    const ex = [...o.home.excludes.map((e) => `./${safeExclude(e)}`), ...(o.home.skipMail ? ['./mail'] : [])];
    args.push('--anchored', ...ex.map((e) => `--exclude=${e}`));
    args.push('--transform=s,^\\./,homedir/,', '--transform=s,^\\.$,homedir,', '-C', o.account.home_dir, ...(o.home.mailOnly ? ['./mail'] : ['.']));
  }
  const res = await sys.exec('tar', args, { accountId: o.account.id, timeoutMs: 6 * 3600_000, allowFail: true });
  if (sys.isSim) {
    await simCreate(o, tmp);
  } else if (res.code > 1) {
    await fsp.rm(tmp, { force: true });
    throw httpError.server(m('Pembuatan arsip backup gagal.', 'Creating the backup archive failed.'), { stderr: res.stderr.split('\n').slice(0, 5).join('\n') });
  }
  await fsp.chmod(tmp, 0o600).catch(() => {});
  await fsp.rename(tmp, o.out);
  const size = (await fsp.stat(o.out)).size;
  return { size, sha256: await sha256File(o.out) };
}

async function simCreate(o: CreateOpts, tmp: string) {
  const stageM = sys.path(o.stage);
  const homeM = sys.path(o.account.home_dir);
  const entries = ['manifest.json', ...(o.hasDatabases ? ['databases'] : [])];
  const dest = path.join(stageM, 'homedir');
  await fsp.rm(dest, { recursive: true, force: true });
  if (o.home && fs.existsSync(homeM)) {
    const { excludes, mailOnly, skipMail } = o.home;
    const skip = new Set([...excludes.map((e) => e.replace(/^\.?\//, '')), ...(skipMail ? ['mail'] : [])]);
    await fsp.mkdir(dest, { recursive: true });
    const src = mailOnly ? path.join(homeM, 'mail') : homeM;
    if (fs.existsSync(src)) {
      await fsp.cp(src, mailOnly ? path.join(dest, 'mail') : dest, {
        recursive: true,
        verbatimSymlinks: true,
        filter: (s) => {
          const rel = path.relative(homeM, s).split(path.sep).join('/');
          return !(rel && [...skip].some((x) => rel === x || rel.startsWith(`${x}/`)));
        },
      });
    }
    entries.push('homedir');
  }
  await tarCreate({ gzip: true, file: tmp, cwd: stageM, portable: true }, entries);
  await fsp.rm(dest, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------------------------
// Read: manifest, scan/index
// ---------------------------------------------------------------------------------------------

export interface Manifest {
  format: 'krevia-backup';
  version: 1;
  created_at: string;
  panel_version?: string;
  type: string;
  account: { username: string; primary_domain: string; php_version: string; package: string | null; ip_address: string | null; owner_username?: string | null; home_dir: string };
  domains: { name: string; type: string; document_root: string | null; parent: string | null; php_version?: string | null; force_https?: number; www_mode?: string }[];
  dns: { zone: string; ttl: number; records: { name: string; type: string; content: string; ttl: number; priority: number | null; managed_by: string | null }[] }[];
  mailboxes: { address: string; local: string; domain: string; quota_mb: number; password_hash: string; login_enabled?: number }[];
  forwarders: { address: string; domain: string; local: string; destinations: string[] }[];
  databases: { engine: 'mysql' | 'postgresql'; name: string; file: string; size_mb?: number; users?: { username: string; privileges: string[] }[] }[];
  includes: { files: boolean; mail: boolean; databases: boolean; dns: boolean };
}

/** Read manifest.json from the head of a tar.gz (it is written first, so this is O(1)). Null if absent/invalid. */
export async function readManifest(archive: string): Promise<Manifest | null> {
  const head = await new Promise<Buffer | null>((resolve) => {
    const rs = fs.createReadStream(archive);
    const gz = createGunzip();
    const chunks: Buffer[] = [];
    let got = 0;
    const finish = (v: Buffer | null) => {
      rs.destroy();
      gz.destroy();
      resolve(v);
    };
    gz.on('data', (c: Buffer) => {
      chunks.push(c);
      got += c.length;
      const buf = Buffer.concat(chunks);
      if (buf.length >= 512) {
        const name = buf.subarray(0, 100).toString('utf8').replace(/\0.*$/s, '').replace(/^\.\//, '');
        if (name !== 'manifest.json') return finish(null);
        const size = parseInt(buf.subarray(124, 136).toString('utf8').replace(/\0.*$/s, '').trim() || '0', 8);
        if (!Number.isFinite(size) || size > 64 * 1024 * 1024) return finish(null);
        if (buf.length >= 512 + size) return finish(buf.subarray(512, 512 + size));
      }
      if (got > 80 * 1024 * 1024) finish(null);
    });
    gz.on('end', () => finish(null));
    gz.on('error', () => finish(null));
    rs.on('error', () => finish(null));
    rs.pipe(gz);
  });
  if (!head) return null;
  try {
    const mf = JSON.parse(head.toString('utf8'));
    return mf?.format === 'krevia-backup' ? (mf as Manifest) : null;
  } catch {
    return null;
  }
}

export interface ScanResult {
  entries: ArchiveEntry[];
  total_bytes: number;
  files: number;
  truncated: boolean;
  /** first path component of the archive (cPanel: cpmove-user/) */
  top: string | null;
  issues: string[];
  /** every distinct path of non-homedir members (for import analysis) */
  members: string[];
}

const MAX_INDEX = 600_000;

/** Walk the archive once: collect homedir entries, flag dangerous members (devices, absolute links, `..`). */
export async function scanArchive(archive: string, opts: { root?: string; rootOf?: (top: string) => string; keepMembers?: boolean } = {}): Promise<ScanResult> {
  let root = opts.root ?? 'homedir';
  const res: ScanResult = { entries: [], total_bytes: 0, files: 0, truncated: false, top: null, issues: [], members: [] };
  await tarList({
    file: archive,
    onReadEntry: (e: any) => {
      const p: string = String(e.path).replace(/^\.\//, '');
      const seg = p.split('/');
      if (res.top === null) {
        res.top = seg[0] ?? null;
        if (opts.rootOf && res.top) root = opts.rootOf(res.top);
      }
      if (p.startsWith('/') || seg.includes('..')) res.issues.push(`path: ${p.slice(0, 120)}`);
      if (['CharacterDevice', 'BlockDevice', 'FIFO'].includes(e.type)) res.issues.push(`device: ${p.slice(0, 120)}`);
      if (e.type === 'File' || e.type === 'OldFile' || e.type === 'ContiguousFile') {
        res.total_bytes += Number(e.size) || 0;
        res.files++;
      }
      if (opts.keepMembers && res.members.length < 200_000 && !p.startsWith(`${root}/`)) res.members.push(p.replace(/\/$/, ''));
      if (p === root || p === `${root}/`) {
        e.resume?.();
        return;
      }
      if (p.startsWith(`${root}/`)) {
        if (res.entries.length >= MAX_INDEX) res.truncated = true;
        else {
          const rel = p.slice(root.length + 1).replace(/\/$/, '');
          const type: ArchiveEntry['type'] = e.type === 'Directory' ? 'dir' : e.type === 'SymbolicLink' ? 'symlink' : e.type === 'File' || e.type === 'OldFile' || e.type === 'ContiguousFile' ? 'file' : 'other';
          res.entries.push({
            path: rel,
            type,
            size: type === 'file' ? Number(e.size) || 0 : 0,
            mtime: e.mtime instanceof Date ? Math.floor(e.mtime.getTime() / 1000) : 0,
            mode: Number(e.mode) & 0o7777,
            ...(type === 'symlink' ? { link: String(e.linkpath ?? '') } : {}),
          });
        }
      }
      e.resume?.();
    },
  });
  return res;
}

/** Read a stored browse index (gzip JSON); null when missing/broken. */
export async function readIndex(idx: string): Promise<{ entries: ArchiveEntry[]; truncated: boolean } | null> {
  try {
    const data = JSON.parse(gunzipSync(await fsp.readFile(idx)).toString('utf8'));
    return Array.isArray(data?.entries) ? data : null;
  } catch {
    return null;
  }
}

/** Cached homedir index (sidecar `<archive>.idx`, or `idx` for archives fetched from a remote destination). */
export async function archiveIndex(archive: string, idx = `${archive}.idx`): Promise<{ entries: ArchiveEntry[]; truncated: boolean }> {
  try {
    const st = await fsp.stat(idx);
    const ast = await fsp.stat(archive);
    if (st.mtimeMs >= ast.mtimeMs) return JSON.parse(gunzipSync(await fsp.readFile(idx)).toString('utf8'));
  } catch {
    /* rebuild */
  }
  const scan = await scanArchive(archive);
  const data = { entries: scan.entries, truncated: scan.truncated };
  await fsp.mkdir(path.dirname(idx), { recursive: true, mode: 0o700 }).catch(() => {});
  await fsp.writeFile(idx, gzipSync(JSON.stringify(data)), { mode: 0o600 }).catch(() => {});
  return data;
}

/** Children of a directory inside an index (path '' = home root). */
export function browseEntries(entries: ArchiveEntry[], dir: string, search = ''): ArchiveEntry[] {
  const prefix = dir ? `${dir}/` : '';
  const seen = new Map<string, ArchiveEntry>();
  const q = search.toLowerCase();
  for (const e of entries) {
    if (!e.path.startsWith(prefix) || e.path === dir) continue;
    const rest = e.path.slice(prefix.length);
    const first = rest.split('/')[0];
    if (rest.includes('/')) {
      if (!seen.has(first)) seen.set(first, { path: prefix + first, type: 'dir', size: 0, mtime: e.mtime, mode: 0o755 });
    } else {
      seen.set(first, e);
    }
  }
  let out = [...seen.values()];
  if (q) out = out.filter((e) => e.path.split('/').pop()!.toLowerCase().includes(q));
  return out.sort((a, b) => (a.type === 'dir' ? 0 : 1) - (b.type === 'dir' ? 0 : 1) || a.path.localeCompare(b.path));
}

// ---------------------------------------------------------------------------------------------
// Extract (node tar, root-owned staging dir) + sanitise
// ---------------------------------------------------------------------------------------------

/**
 * Extract members into a staging directory (machine path). Safe against traversal: absolute paths are refused,
 * devices/sockets and links that point outside the archive are skipped, setuid bits are dropped by sanitizeTree().
 */
export async function extractMembers(archive: string, destMachine: string, members: string[] | null, opts: { maxBytes?: number; strip?: number } = {}): Promise<{ skipped: string[] }> {
  const skipped: string[] = [];
  await fsp.mkdir(destMachine, { recursive: true, mode: 0o755 });
  let bytes = 0;
  await tarExtract(
    {
      file: archive,
      cwd: destMachine,
      preservePaths: false,
      preserveOwner: false,
      ...(opts.strip ? { strip: opts.strip } : {}),
      noChmod: false,
      strict: false,
      filter: (p: string, entry: any) => {
        const t = entry.type;
        const ok = t === 'File' || t === 'OldFile' || t === 'ContiguousFile' || t === 'Directory' || t === 'SymbolicLink' || t === 'Link';
        if (!ok) {
          skipped.push(p);
          return false;
        }
        if (t === 'SymbolicLink') {
          const target = String(entry.linkpath ?? '');
          if (path.posix.isAbsolute(target) || target.includes('\0')) {
            skipped.push(p);
            return false;
          }
        }
        if (t === 'Link') {
          const target = String(entry.linkpath ?? '').replace(/^\.\//, '');
          if (path.posix.isAbsolute(target) || target.split('/').includes('..')) {
            skipped.push(p);
            return false;
          }
        }
        if (t !== 'Directory') {
          bytes += Number(entry.size) || 0;
          if (opts.maxBytes && bytes > opts.maxBytes) throw new Error('size-limit');
        }
        return true;
      },
    },
    members ?? [],
  );
  return { skipped };
}

/** Post-extraction cleanup of an untrusted tree: drop escaping symlinks and special files, strip setuid/setgid/sticky. */
export async function sanitizeTree(rootMachine: string): Promise<{ removed: string[]; files: number; bytes: number }> {
  const removed: string[] = [];
  let files = 0;
  let bytes = 0;
  const rootReal = await fsp.realpath(rootMachine).catch(() => rootMachine);
  const inside = (p: string) => p === rootReal || p.startsWith(rootReal + path.sep);
  async function walk(dir: string) {
    let names: string[];
    try {
      names = await fsp.readdir(dir);
    } catch {
      return;
    }
    for (const n of names) {
      const full = path.join(dir, n);
      const st = await fsp.lstat(full).catch(() => null);
      if (!st) continue;
      if (st.isSymbolicLink()) {
        let ok = false;
        try {
          ok = inside(await fsp.realpath(full));
        } catch {
          // dangling: accept only when the lexical target stays inside
          const target = await fsp.readlink(full).catch(() => '/');
          ok = !path.isAbsolute(target) && inside(path.resolve(dir, target));
        }
        if (!ok) {
          await fsp.rm(full, { force: true });
          removed.push(path.relative(rootMachine, full));
        }
      } else if (st.isDirectory()) {
        if (st.mode & 0o7000) await fsp.chmod(full, st.mode & 0o777).catch(() => {});
        await walk(full);
      } else if (st.isFile()) {
        files++;
        bytes += st.size;
        if (st.mode & 0o7000) await fsp.chmod(full, st.mode & 0o777).catch(() => {});
      } else {
        await fsp.rm(full, { force: true });
        removed.push(path.relative(rootMachine, full));
      }
    }
  }
  await walk(rootMachine);
  return { removed, files, bytes };
}

// ---------------------------------------------------------------------------------------------
// Copy into the account home (as the account user in linux mode)
// ---------------------------------------------------------------------------------------------

export interface CopyItem {
  /** path relative to the staged homedir ('' = everything) */
  rel: string;
}

/**
 * Copy staged files (server path `stageHome`, owned by the account) into `<home>/<intoRel>`.
 * Runs `cp` as the account's uid/gid so a symlink planted in the home cannot be used to write elsewhere.
 */
export async function copyIntoHome(account: AccountRow, stageHome: string, items: CopyItem[], opts: { intoRel?: string; overwrite: boolean }): Promise<{ copied: number }> {
  const uid = account.uid ?? undefined;
  const gid = account.gid ?? undefined;
  const asUser = { accountId: account.id, uid, gid, timeoutMs: 6 * 3600_000 };
  const into = opts.intoRel ? path.posix.join(account.home_dir, opts.intoRel) : account.home_dir;
  let copied = 0;
  for (const it of items) {
    const src = it.rel ? path.posix.join(stageHome, it.rel) : stageHome;
    const dst = it.rel ? path.posix.join(into, it.rel) : into;
    const st = await fsp.lstat(sys.path(src)).catch(() => null);
    if (!st) continue;
    const isDir = st.isDirectory();
    await sys.exec('mkdir', ['-p', '--', isDir ? dst : path.posix.dirname(dst)], asUser);
    // -f: overwriting must also replace read-only files (dovecot-uidvalidity.* are 0444)
    const flags = opts.overwrite ? ['-a', '-f'] : ['-a', '--update=none'];
    await sys.exec('cp', [...flags, '--', isDir ? `${src}/.` : src, isDir ? `${dst}/` : dst], asUser);
    if (sys.isSim) await simCopy(sys.path(src), sys.path(dst), isDir, opts.overwrite);
    copied++;
  }
  await repairDocrootPerms(account);
  return { copied };
}

async function simCopy(src: string, dst: string, isDir: boolean, overwrite: boolean) {
  await fsp.mkdir(isDir ? dst : path.dirname(dst), { recursive: true });
  await fsp.cp(src, dst, { recursive: true, force: overwrite, errorOnExist: false, verbatimSymlinks: true });
}

/** Give the staged tree to the account (linux) so the account-user `cp` can read it. */
export async function handOverStage(account: AccountRow, stageHome: string): Promise<void> {
  if (account.uid === null || account.gid === null) return;
  await sys.exec('chown', ['-R', '-h', `${account.uid}:${account.gid}`, '--', stageHome], { accountId: account.id, allowFail: true });
}
