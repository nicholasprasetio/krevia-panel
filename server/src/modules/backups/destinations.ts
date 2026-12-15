/**
 * Backup destinations: local path, SFTP/rsync over SSH (key based) and S3-compatible storage.
 * In sim mode remote destinations are emulated inside the sandbox (data/sandbox/var/lib/krevia/backup-remote/<type>-<id>)
 * so uploads, retention and restores work end to end; the ssh/rsync commands are still recorded in system_commands.
 * S3 endpoints on loopback (or KP_BACKUPS_NET=1) are contacted for real, even in sim mode (tests, MinIO on a dev box).
 */
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { isIP } from 'node:net';
import { z } from 'zod';
import { httpError } from '../../core/http.ts';
import { assertNotPlatformSsh } from '../../core/platform-ssh.ts';
import { allowCommands, sys } from '../../core/system.ts';
import { zPort } from '../../core/validators.ts';
import { REMOTE_SIM_DIR, WORK_DIR, m, seal, unseal, type DestinationRow } from './lib.ts';
import { S3Client, S3Error, type S3Config } from './s3.ts';
import { json } from '../../core/db.ts';

allowCommands(['ssh', 'scp', 'rsync', 'sftp', 'ssh-keyscan', 'ssh-keygen']);

export interface RemoteItem {
  key: string;
  size: number;
  modified: string;
}
export interface TestResult {
  ok: boolean;
  message: { id: string; en: string };
  fingerprint?: string;
  needs_host_key?: boolean;
  known_hosts?: string;
}
export interface Driver {
  test(opts?: { acceptHostKey?: boolean }): Promise<TestResult>;
  put(localMachine: string, key: string): Promise<void>;
  get(key: string, localMachine: string): Promise<void>;
  del(key: string): Promise<void>;
  list(prefix: string): Promise<RemoteItem[]>;
  /** config updates discovered while testing (e.g. pinned host key) */
  patch?: Record<string, unknown>;
}

export interface LocalConfig { path: string }
export interface SftpConfig { host: string; port: number; username: string; remote_dir: string; use_rsync: boolean; public_key?: string; known_hosts?: string; fingerprint?: string }
export interface S3PublicConfig { endpoint?: string; region: string; bucket: string; prefix?: string; access_key: string; path_style?: boolean }
export interface Secrets { secret_key?: string; private_key?: string }

// ---------------------------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------------------------

// system dirs + world-writable dirs (a local user could plant symlinks that root would then write through)
const DENY = ['/etc', '/usr', '/bin', '/sbin', '/lib', '/lib64', '/boot', '/proc', '/sys', '/dev', '/run', '/home', '/root', '/var/lib', '/var/www', '/var/log', '/var/spool', '/var/mail', '/tmp', '/var/tmp', '/snap', '/opt/krevia'];
const zLocalPath = z.string().trim().min(2).max(200).superRefine((v, ctx) => {
  const n = path.posix.normalize(v);
  const bad = !v.startsWith('/') || v.includes('\0') || /[\s\\*?"'`$;|&<>]/.test(v) || n === '/' || v.split('/').includes('..');
  const denied = DENY.some((d) => n === d || n.startsWith(`${d}/`));
  if (bad || denied) ctx.addIssue({ code: 'custom', message: 'Folder tujuan tidak valid atau dilarang (mis. /etc, /home, /usr). Gunakan mis. /mnt/backup atau /backup. / Invalid or forbidden folder (e.g. /etc, /home, /usr). Use e.g. /mnt/backup or /backup.' });
});
const zHost = z.string().trim().toLowerCase().max(253).refine((v) => !isBlockedHost(v), { message: 'Host ini tidak diizinkan. / This host is not allowed.' }).refine((v) => isIP(v) !== 0 || /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(v), { message: 'Host tidak valid. / Invalid host.' });
const zRemoteDir = z.string().trim().max(200).default('').refine((v) => /^[A-Za-z0-9._@+/~-]*$/.test(v) && !v.split('/').includes('..') && !v.startsWith('-'), { message: 'Folder jarak jauh tidak valid. / Invalid remote folder.' });
const zSshUser = z.string().trim().regex(/^[A-Za-z_][A-Za-z0-9_.-]{0,31}$/, 'Nama pengguna SSH tidak valid. / Invalid SSH username.');
const zPrivateKey = z.string().trim().min(40).max(8000).refine((v) => /^-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]+-----END [A-Z ]*PRIVATE KEY-----$/.test(v), { message: 'Kunci privat SSH tidak valid. / Invalid SSH private key.' });

export const localInput = z.object({ path: zLocalPath });
export const sftpInput = z.object({
  host: zHost,
  port: zPort.default(22),
  username: zSshUser,
  remote_dir: zRemoteDir,
  use_rsync: z.boolean().default(true),
  private_key: zPrivateKey.optional(),
  generate_key: z.boolean().optional(),
});
export const s3Input = z.object({
  endpoint: z.string().trim().max(300).optional().or(z.literal('')),
  region: z.string().trim().regex(/^[a-z0-9-]{2,40}$/i, 'Region tidak valid. / Invalid region.').default('us-east-1'),
  bucket: z.string().trim().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/, 'Nama bucket tidak valid. / Invalid bucket name.'),
  prefix: z.string().trim().max(200).regex(/^[A-Za-z0-9._/-]*$/, 'Prefix tidak valid. / Invalid prefix.').default(''),
  access_key: z.string().trim().min(3).max(200),
  secret_key: z.string().min(3).max(300).optional(),
  path_style: z.boolean().optional(),
});

/** Cloud metadata / link-local targets are never valid storage endpoints (SSRF). */
function isBlockedHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  return /^169\.254\./.test(h) || /^fe[89ab][0-9a-f]:/.test(h) || h === 'fd00:ec2::254' || h === '100.100.100.200' || h === 'metadata.google.internal' || h === 'metadata' || h === '0.0.0.0' || h === '::' || /^::ffff:(169\.254\.|a9fe:)/.test(h);
}
function checkEndpoint(endpoint: string): string {
  let u: URL;
  try {
    u = new URL(endpoint);
  } catch {
    throw httpError.badRequest(m('Endpoint S3 tidak valid.', 'Invalid S3 endpoint.'), { field: 'endpoint' });
  }
  if (!['http:', 'https:'].includes(u.protocol) || isBlockedHost(u.hostname)) throw httpError.badRequest(m('Endpoint S3 tidak diizinkan.', 'This S3 endpoint is not allowed.'), { field: 'endpoint' });
  return u.origin;
}
const isLoopback = (endpoint?: string) => {
  if (!endpoint) return false;
  try {
    const h = new URL(endpoint).hostname;
    return h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '::1';
  } catch {
    return false;
  }
};

// ---------------------------------------------------------------------------------------------
// Key handling
// ---------------------------------------------------------------------------------------------

/** Validate a remote object key (relative, no traversal). */
export function cleanKey(key: string): string {
  const segs = key.split('/');
  if (!key || key.startsWith('/') || key.includes('\0') || key.includes('\\') || segs.some((s) => !s || s === '.' || s === '..' || s.length > 255)) {
    throw httpError.badRequest(m('Nama objek tujuan tidak valid.', 'Invalid destination object name.'));
  }
  return key;
}

/** OpenSSH public key text from a raw ed25519 public key. */
function opensshEd25519(raw: Buffer, comment: string): string {
  const name = Buffer.from('ssh-ed25519');
  const len = (n: number) => {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(n);
    return b;
  };
  const blob = Buffer.concat([len(name.length), name, len(raw.length), raw]);
  return `ssh-ed25519 ${blob.toString('base64')} ${comment}`;
}

export async function generateSshKey(comment: string): Promise<{ private_key: string; public_key: string }> {
  const safeComment = comment.replace(/[^A-Za-z0-9._@-]/g, '-').slice(0, 60) || 'krevia-backup';
  if (sys.isLinux) {
    const dir = `${WORK_DIR}/keys`;
    await sys.mkdir(dir, { mode: 0o700 });
    const file = `${dir}/gen-${randomBytes(6).toString('hex')}`;
    assertNotPlatformSsh(file);
    assertNotPlatformSsh(`${file}.pub`);
    try {
      await sys.exec('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', safeComment, '-f', file], { timeoutMs: 30_000 });
      const priv = (await sys.readFile(file)) ?? '';
      const pub = ((await sys.readFile(`${file}.pub`)) ?? '').trim();
      return { private_key: priv.trim(), public_key: pub };
    } finally {
      await sys.remove(file).catch(() => {});
      await sys.remove(`${file}.pub`).catch(() => {});
    }
  }
  const simFile = `${WORK_DIR}/keys/gen`;
  assertNotPlatformSsh(simFile);
  await sys.exec('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', safeComment, '-f', simFile], { simulate: () => ({ stdout: '' }) });
  const kp = generateKeyPairSync('ed25519');
  const jwk = kp.publicKey.export({ format: 'jwk' }) as { x: string };
  return {
    private_key: (kp.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string).trim(),
    public_key: opensshEd25519(Buffer.from(jwk.x, 'base64url'), safeComment),
  };
}

// ---------------------------------------------------------------------------------------------
// Create / update: validate input, split public config and secrets
// ---------------------------------------------------------------------------------------------

export async function buildConfig(type: DestinationRow['type'], body: unknown, existing: DestinationRow | undefined, name: string, req?: any): Promise<{ config: Record<string, unknown>; secrets: string; generated_public_key?: string }> {
  const { parse } = await import('../../core/http.ts');
  const old = existing ? json<Record<string, any>>(existing.config, {}) : {};
  const oldSecrets = existing ? unseal<Secrets>(existing.secrets, {}) : {};
  if (type === 'local') {
    const c = parse(localInput, body, req);
    return { config: { path: path.posix.normalize(c.path).replace(/\/+$/, '') }, secrets: '' };
  }
  if (type === 'sftp') {
    const c = parse(sftpInput, body, req);
    let priv = c.private_key ?? oldSecrets.private_key;
    let pub = old.public_key as string | undefined;
    let generated: string | undefined;
    if (c.generate_key || !priv) {
      const k = await generateSshKey(`krevia-backup-${name}`);
      priv = k.private_key;
      pub = k.public_key;
      generated = pub;
    } else if (c.private_key) {
      pub = undefined; // supplied by the admin; the matching public key is not derivable here
    }
    const hostChanged = existing && (old.host !== c.host || old.port !== c.port);
    return {
      config: { host: c.host, port: c.port, username: c.username, remote_dir: c.remote_dir.replace(/\/+$/, ''), use_rsync: c.use_rsync, public_key: pub, known_hosts: hostChanged ? undefined : old.known_hosts, fingerprint: hostChanged ? undefined : old.fingerprint },
      secrets: seal({ private_key: priv } satisfies Secrets),
      generated_public_key: generated,
    };
  }
  const c = parse(s3Input, body, req);
  const secret = c.secret_key || oldSecrets.secret_key;
  if (!secret) throw httpError.badRequest(m('Secret key S3 wajib diisi.', 'The S3 secret key is required.'), { field: 'secret_key' });
  const endpoint = c.endpoint ? checkEndpoint(c.endpoint) : undefined;
  return {
    config: { endpoint, region: c.region, bucket: c.bucket, prefix: c.prefix.replace(/^\/+|\/+$/g, ''), access_key: c.access_key, path_style: c.path_style ?? !!endpoint },
    secrets: seal({ secret_key: secret } satisfies Secrets),
  };
}

/** Public view (never contains secrets). */
export function publicDestination(d: DestinationRow) {
  const cfg = json<Record<string, any>>(d.config, {});
  const secrets = unseal<Secrets>(d.secrets, {});
  return {
    id: d.id,
    name: d.name,
    type: d.type,
    config: cfg,
    has_secret: !!(secrets.secret_key || secrets.private_key),
    enabled: !!d.enabled,
    reseller_visible: !!d.reseller_visible,
    last_test_at: d.last_test_at,
    last_test_ok: d.last_test_ok === null ? null : !!d.last_test_ok,
    last_test_message: d.last_test_message,
    created_at: d.created_at,
    updated_at: d.updated_at,
  };
}

// ---------------------------------------------------------------------------------------------
// Drivers
// ---------------------------------------------------------------------------------------------

async function walk(root: string, prefix: string): Promise<RemoteItem[]> {
  const out: RemoteItem[] = [];
  async function rec(dir: string, rel: string) {
    let names: fs.Dirent[];
    try {
      names = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const n of names) {
      const r = rel ? `${rel}/${n.name}` : n.name;
      if (n.isDirectory()) await rec(path.join(dir, n.name), r);
      else if (n.isFile() && r.startsWith(prefix.replace(/^\/+/, ''))) {
        const st = await fsp.stat(path.join(dir, n.name));
        out.push({ key: r, size: st.size, modified: st.mtime.toISOString() });
      }
    }
  }
  await rec(root, '');
  return out;
}

/** Plain directory store used by the `local` type and as the sandbox emulation of remote types. */
class DirDriver implements Driver {
  root: () => string;
  label: { id: string; en: string };
  constructor(root: () => string, label: { id: string; en: string }) {
    this.root = root;
    this.label = label;
  }
  private file(key: string) {
    const root = this.root();
    const f = path.resolve(root, cleanKey(key));
    if (!f.startsWith(root + path.sep)) throw httpError.badRequest(m('Nama objek tujuan tidak valid.', 'Invalid destination object name.'));
    return f;
  }
  async test(): Promise<TestResult> {
    const key = `.krevia-test-${randomBytes(4).toString('hex')}`;
    const tmp = path.join(this.root(), key);
    try {
      await fsp.mkdir(this.root(), { recursive: true, mode: 0o700 });
      await fsp.writeFile(tmp, 'krevia');
      const ok = (await fsp.readFile(tmp, 'utf8')) === 'krevia';
      await fsp.rm(tmp, { force: true });
      return ok ? { ok: true, message: this.label } : { ok: false, message: m('Folder tujuan tidak dapat dibaca kembali.', 'The destination folder could not be read back.') };
    } catch (e: any) {
      return { ok: false, message: m(`Folder tujuan tidak dapat ditulis: ${e?.code ?? e?.message}.`, `The destination folder is not writable: ${e?.code ?? e?.message}.`) };
    }
  }
  async put(local: string, key: string) {
    const f = this.file(key);
    await fsp.mkdir(path.dirname(f), { recursive: true, mode: 0o700 });
    await fsp.copyFile(local, `${f}.partial`);
    await fsp.rename(`${f}.partial`, f);
  }
  async get(key: string, local: string) {
    await fsp.mkdir(path.dirname(local), { recursive: true });
    await fsp.copyFile(this.file(key), local);
  }
  async del(key: string) {
    await fsp.rm(this.file(key), { force: true });
  }
  async list(prefix: string) {
    return walk(this.root(), prefix);
  }
}

const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

class SftpDriver implements Driver {
  d: DestinationRow;
  cfg: SftpConfig;
  secrets: Secrets;
  sim: DirDriver;
  patch: Record<string, unknown> = {};
  constructor(d: DestinationRow) {
    this.d = d;
    this.cfg = json<SftpConfig>(d.config, {} as SftpConfig);
    this.secrets = unseal<Secrets>(d.secrets, {});
    this.sim = new DirDriver(() => sys.path(`${REMOTE_SIM_DIR}/sftp-${d.id}`), m('Server SFTP (simulasi) dapat ditulis.', 'SFTP server (simulated) is writable.'));
  }
  private remote(key: string) {
    const dir = this.cfg.remote_dir.replace(/\/+$/, '');
    return dir ? `${dir}/${cleanKey(key)}` : cleanKey(key);
  }
  private async withSsh<T>(fn: (c: { opts: string[]; sshArgs: string[]; target: string }) => Promise<T>, knownHosts = this.cfg.known_hosts): Promise<T> {
    const dir = `${WORK_DIR}/keys`;
    await sys.mkdir(dir, { mode: 0o700 });
    const base = `${dir}/${this.d.id}-${randomBytes(5).toString('hex')}`;
    const keyFile = `${base}.key`;
    const khFile = `${base}.kh`;
    await sys.writeFile(keyFile, `${(this.secrets.private_key ?? '').trim()}\n`, { mode: 0o600 });
    await sys.writeFile(khFile, knownHosts ? `${knownHosts.trim()}\n` : '', { mode: 0o600 });
    const opts = ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', `UserKnownHostsFile=${khFile}`, '-o', 'IdentitiesOnly=yes', '-o', 'ConnectTimeout=15', '-o', 'ServerAliveInterval=30', '-i', keyFile];
    try {
      return await fn({ opts, sshArgs: ['-p', String(this.cfg.port), ...opts], target: `${this.cfg.username}@${this.cfg.host}` });
    } finally {
      await sys.remove(keyFile).catch(() => {});
      await sys.remove(khFile).catch(() => {});
    }
  }
  private fail(e: any): never {
    const detail = String(e?.stderr || e?.message || e).split('\n').filter(Boolean).slice(-2).join(' ').slice(0, 300);
    throw new Error(`SFTP: ${detail}`);
  }
  async test(o: { acceptHostKey?: boolean } = {}): Promise<TestResult> {
    if (!this.cfg.known_hosts) {
      const scan = await sys.exec('ssh-keyscan', ['-T', '10', '-t', 'ed25519,ecdsa,rsa', '-p', String(this.cfg.port), '--', this.cfg.host], {
        allowFail: true,
        timeoutMs: 30_000,
        simulate: () => ({ stdout: `${this.cfg.host} ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIsimulatedhostkey\n` }),
      });
      const kh = scan.stdout.split('\n').filter((l) => l && !l.startsWith('#')).join('\n');
      if (!kh) return { ok: false, message: m(`Tidak dapat terhubung ke ${this.cfg.host}:${this.cfg.port}. Periksa host, port, dan firewall.`, `Cannot connect to ${this.cfg.host}:${this.cfg.port}. Check host, port and firewall.`) };
      let fp = 'SHA256:simulated';
      const fpRes = await sys.exec('ssh-keygen', ['-lf', '/dev/stdin'], { input: `${kh}\n`, allowFail: true, simulate: () => ({ stdout: '256 SHA256:simulatedFingerprint host (ED25519)\n' }) });
      const mt = /SHA256:\S+/.exec(fpRes.stdout);
      if (mt) fp = mt[0];
      if (!o.acceptHostKey) {
        return { ok: false, needs_host_key: true, fingerprint: fp, message: m(`Sidik jari server ${fp}. Pastikan cocok dengan server tujuan, lalu konfirmasi untuk mempercayainya.`, `Server fingerprint ${fp}. Verify it matches the destination server, then confirm to trust it.`) };
      }
      this.cfg.known_hosts = kh;
      this.cfg.fingerprint = fp;
      this.patch = { known_hosts: kh, fingerprint: fp };
    }
    try {
      await this.withSsh(async (c) => {
        const dir = this.cfg.remote_dir.replace(/\/+$/, '') || '.';
        const probe = `${dir}/.krevia-test-${randomBytes(3).toString('hex')}`;
        await sys.exec('ssh', [...c.sshArgs, c.target, `mkdir -p -- ${shq(dir)} && echo ok > ${shq(probe)} && rm -f -- ${shq(probe)}`], { timeoutMs: 60_000 });
      });
      if (sys.isSim) await this.sim.test();
      return { ok: true, fingerprint: this.cfg.fingerprint, message: m('Koneksi SFTP berhasil dan folder tujuan dapat ditulis.', 'SFTP connection succeeded and the destination folder is writable.') };
    } catch (e: any) {
      const text = String(e?.stderr || e?.message || '');
      if (/permission denied/i.test(text)) return { ok: false, message: m('Login SSH ditolak. Pasang kunci publik pada authorized_keys server tujuan.', 'SSH login was refused. Add the public key to authorized_keys on the destination server.') };
      if (/host key verification failed|REMOTE HOST IDENTIFICATION/i.test(text)) return { ok: false, message: m('Sidik jari server berubah. Ulangi pengujian dan konfirmasi sidik jari baru.', 'The server fingerprint changed. Re-run the test and confirm the new fingerprint.') };
      return { ok: false, message: m(`Koneksi SFTP gagal: ${text.split('\n').filter(Boolean).slice(-1)[0] ?? 'tidak diketahui'}`, `SFTP connection failed: ${text.split('\n').filter(Boolean).slice(-1)[0] ?? 'unknown'}`) };
    }
  }
  async put(local: string, key: string) {
    const remote = this.remote(key);
    try {
      await this.withSsh(async (c) => {
        await sys.exec('ssh', [...c.sshArgs, c.target, `mkdir -p -- ${shq(path.posix.dirname(remote))}`], { timeoutMs: 60_000 });
        if (this.cfg.use_rsync) {
          await sys.exec('rsync', ['-e', `ssh ${c.sshArgs.join(' ')}`, '--partial', '--chmod=F600', '--', local, `${c.target}:${remote}`], { timeoutMs: 6 * 3600_000 });
        } else {
          await sys.exec('scp', ['-q', '-P', String(this.cfg.port), ...c.opts, '--', local, `${c.target}:${remote}`], { timeoutMs: 6 * 3600_000 });
        }
      });
    } catch (e) {
      this.fail(e);
    }
    if (sys.isSim) await this.sim.put(local, key);
  }
  async get(key: string, local: string) {
    const remote = this.remote(key);
    await fsp.mkdir(path.dirname(local), { recursive: true });
    try {
      await this.withSsh(async (c) => {
        if (this.cfg.use_rsync) await sys.exec('rsync', ['-e', `ssh ${c.sshArgs.join(' ')}`, '--', `${c.target}:${remote}`, local], { timeoutMs: 6 * 3600_000 });
        else await sys.exec('scp', ['-q', '-P', String(this.cfg.port), ...c.opts, '--', `${c.target}:${remote}`, local], { timeoutMs: 6 * 3600_000 });
      });
    } catch (e) {
      this.fail(e);
    }
    if (sys.isSim) await this.sim.get(key, local);
  }
  async del(key: string) {
    const remote = this.remote(key);
    try {
      await this.withSsh((c) => sys.exec('ssh', [...c.sshArgs, c.target, `rm -f -- ${shq(remote)}`], { timeoutMs: 60_000 }));
    } catch (e) {
      this.fail(e);
    }
    if (sys.isSim) await this.sim.del(key);
  }
  async list(prefix: string): Promise<RemoteItem[]> {
    if (sys.isSim) return this.sim.list(prefix);
    const dir = this.cfg.remote_dir.replace(/\/+$/, '') || '.';
    try {
      const out = await this.withSsh((c) => sys.exec('ssh', [...c.sshArgs, c.target, `find ${shq(dir)} -type f -printf '%P\\t%s\\t%T@\\n'`], { timeoutMs: 120_000 }));
      return out.stdout.split('\n').filter(Boolean).map((l) => {
        const [key, size, t] = l.split('\t');
        return { key, size: Number(size) || 0, modified: new Date(Number(t) * 1000).toISOString() };
      }).filter((i) => i.key.startsWith(prefix.replace(/^\/+/, '')));
    } catch (e) {
      this.fail(e);
    }
  }
}

class S3Driver implements Driver {
  d: DestinationRow;
  cfg: S3PublicConfig;
  client: S3Client;
  sim: DirDriver | null;
  constructor(d: DestinationRow) {
    this.d = d;
    this.cfg = json<S3PublicConfig>(d.config, {} as S3PublicConfig);
    const secrets = unseal<Secrets>(d.secrets, {});
    const full: S3Config = { ...this.cfg, secret_key: secrets.secret_key ?? '' };
    this.client = new S3Client(full);
    const real = !sys.isSim || isLoopback(this.cfg.endpoint) || process.env.KP_BACKUPS_NET === '1';
    this.sim = real ? null : new DirDriver(() => sys.path(`${REMOTE_SIM_DIR}/s3-${d.id}`), m('Bucket S3 (simulasi) dapat ditulis.', 'S3 bucket (simulated) is writable.'));
  }
  private explain(e: any): { id: string; en: string } {
    if (e instanceof S3Error) {
      if (e.code === 'InvalidAccessKeyId' || e.code === 'SignatureDoesNotMatch' || e.status === 403) return m('Kredensial S3 ditolak (access key/secret key salah atau tidak punya izin).', 'S3 credentials were rejected (wrong access key/secret key or no permission).');
      if (e.code === 'NoSuchBucket' || e.status === 404) return m('Bucket S3 tidak ditemukan. Periksa nama bucket, region, dan endpoint.', 'The S3 bucket was not found. Check bucket name, region and endpoint.');
      return m(`Penyimpanan S3 menolak permintaan: ${e.message}`, `The S3 storage refused the request: ${e.message}`);
    }
    return m(`Tidak dapat terhubung ke penyimpanan S3: ${e?.cause?.code ?? e?.message ?? e}`, `Cannot reach the S3 storage: ${e?.cause?.code ?? e?.message ?? e}`);
  }
  async test(): Promise<TestResult> {
    if (this.sim) return this.sim.test();
    const key = `.krevia-test-${randomBytes(4).toString('hex')}`;
    const tmp = path.posix.join(WORK_DIR, `s3test-${randomBytes(4).toString('hex')}`);
    try {
      await this.client.head();
      const f = sys.path(tmp);
      await fsp.mkdir(path.dirname(f), { recursive: true });
      await fsp.writeFile(f, 'krevia');
      await this.client.putFile(f, key);
      await this.client.getFile(key, `${f}.back`);
      await this.client.deleteObject(key);
      await fsp.rm(f, { force: true });
      await fsp.rm(`${f}.back`, { force: true });
      return { ok: true, message: m('Koneksi S3 berhasil: bucket dapat dibaca dan ditulis.', 'S3 connection succeeded: the bucket is readable and writable.') };
    } catch (e: any) {
      await this.client.deleteObject(key).catch(() => {});
      return { ok: false, message: this.explain(e) };
    }
  }
  put(local: string, key: string) {
    cleanKey(key);
    return this.sim ? this.sim.put(local, key) : this.client.putFile(local, key);
  }
  get(key: string, local: string) {
    cleanKey(key);
    return this.sim ? this.sim.get(key, local) : this.client.getFile(key, local);
  }
  del(key: string) {
    cleanKey(key);
    return this.sim ? this.sim.del(key) : this.client.deleteObject(key);
  }
  list(prefix: string) {
    return this.sim ? this.sim.list(prefix) : this.client.list(prefix);
  }
}

export function getDriver(d: DestinationRow): Driver {
  if (d.type === 'local') {
    const cfg = json<LocalConfig>(d.config, { path: '' });
    return new DirDriver(() => path.resolve(sys.path(cfg.path)), m('Folder lokal dapat ditulis.', 'The local folder is writable.'));
  }
  return d.type === 'sftp' ? new SftpDriver(d) : new S3Driver(d);
}

export const errText = (e: any): string => {
  if (e?.message && typeof e.message === 'string') return e.message;
  return String(e);
};
