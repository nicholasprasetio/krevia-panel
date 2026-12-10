/**
 * The single gateway between Krevia Panel and the operating system.
 *
 * ALWAYS use `sys` for system work so the same code runs in both modes:
 *   - sim   : paths are mapped into data/sandbox, commands are recorded (not executed)
 *             and return `simulate()` output (or empty success).
 *   - linux : real files and real commands (the panel runs as root on the server).
 *
 * Paths given to sys.* are absolute POSIX paths as they exist on the real server,
 * e.g. sys.writeFile('/etc/nginx/sites-enabled/kp-site.conf', text).
 *
 *   await sys.exec('useradd', ['-m', 'bob'], { accountId })
 *   await sys.exec('nginx', ['-t'], { simulate: () => ({ stderr: 'syntax is ok' }) })
 *   await sys.writeFile('/home/bob/public_html/index.html', html, { owner: 'bob', mode: 0o644 })
 *   await sys.service('nginx', 'reload')
 */
import { execFile, type ExecFileOptions } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { promises as fs, constants as fsc, existsSync, type Stats } from 'node:fs';
import path from 'node:path';
import { config } from '../config.ts';
import { insert } from './db.ts';

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
  simulated: boolean;
}

export interface ExecOptions {
  /** data written to stdin */
  input?: string;
  /** working directory (real server path) */
  cwd?: string;
  env?: Record<string, string>;
  timeoutMs?: number;
  /** account this command belongs to (for the command log) */
  accountId?: number | null;
  /** run the command as this uid/gid (linux mode) */
  uid?: number;
  gid?: number;
  /** output returned in sim mode instead of an empty success */
  simulate?: () => Partial<Omit<ExecResult, 'simulated'>>;
  /** do not throw when the exit code is non-zero */
  allowFail?: boolean;
  /** do not store args/input/output in the command log (passwords etc.) */
  sensitive?: boolean;
}

export class SysError extends Error {
  command: string;
  exitCode: number;
  stdout: string;
  stderr: string;
  constructor(command: string, res: { code: number; stdout: string; stderr: string }) {
    super(`Command failed (${res.code}): ${command}${res.stderr ? ` — ${res.stderr.trim().slice(0, 500)}` : ''}`);
    this.command = command;
    this.exitCode = res.code;
    this.stdout = res.stdout;
    this.stderr = res.stderr;
  }
}

export type Owner = string | { uid: number; gid: number };

/** Executables the panel is allowed to run in linux mode. Modules may extend with allowCommands(). */
const allowed = new Set([
  'useradd', 'usermod', 'userdel', 'groupadd', 'groupdel', 'gpasswd', 'chpasswd', 'chage', 'id', 'getent', 'passwd',
  'chown', 'chmod', 'chattr', 'setquota', 'repquota', 'quota', 'quotaon', 'quotaoff', 'quotacheck', 'xfs_quota',
  'systemctl', 'journalctl', 'loginctl', 'hostnamectl', 'timedatectl',
  'nginx', 'php', 'php-fpm', 'named-checkzone', 'named-checkconf', 'rndc', 'dnssec-keygen', 'dnssec-signzone',
  'postmap', 'postfix', 'postqueue', 'postsuper', 'postcat', 'postconf', 'newaliases', 'sendmail', 'doveadm', 'doveconf',
  'opendkim-genkey', 'rspamadm', 'rspamc',
  'mysql', 'mariadb', 'mysqldump', 'mariadb-dump', 'mysqladmin', 'psql', 'pg_dump', 'pg_restore', 'createdb', 'dropdb',
  'createuser', 'dropuser', 'pure-pw', 'pure-ftpwho', 'crontab', 'tar', 'gzip', 'gunzip', 'zip', 'unzip', 'du', 'df',
  'find', 'git', 'acme.sh', 'certbot', 'openssl', 'ufw', 'nft', 'iptables', 'fail2ban-client', 'clamscan', 'clamdscan',
  'freshclam', 'tail', 'head', 'ss', 'ps', 'kill', 'pkill', 'uptime', 'free', 'lsblk', 'ip', 'apt-get', 'apt-cache',
  'dpkg-query', 'runuser', 'su', 'sudo', 'wp', 'composer', 'node', 'npm', 'npx', 'python3', 'pip3', 'pm2', 'curl', 'wget',
  'ln', 'cp', 'mv', 'rm', 'mkdir', 'touch', 'cat', 'stat', 'whoami', 'ssh-keygen', 'htpasswd', 'logrotate', 'goaccess',
  'redis-cli', 'mailq', 'nproc', 'lscpu', 'uname', 'hostname', 'date', 'sync', 'test', 'bash', 'sh',
]);

export function allowCommands(cmds: string[]) {
  for (const c of cmds) allowed.add(c);
}

/** Commands that also really run in sim mode (safe, local, sandbox-confined). */
const localAllowed = new Set(['git', 'ssh-keygen']);

function assertAbsolute(p: string): string {
  if (typeof p !== 'string' || !p.startsWith('/')) throw new Error(`System paths must be absolute POSIX paths, got: ${p}`);
  const norm = path.posix.normalize(p);
  if (norm.includes('\0')) throw new Error('Invalid path');
  return norm;
}

/** Map a real server path to the path on this machine (sandbox in sim mode). */
function realPath(p: string): string {
  const norm = assertAbsolute(p);
  if (config.mode === 'linux') return norm;
  const mapped = path.join(config.sandboxDir, ...norm.split('/').filter(Boolean));
  const rel = path.relative(config.sandboxDir, mapped);
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error(`Path escapes sandbox: ${p}`);
  return mapped;
}

/** Reverse of realPath for sim mode (machine path -> server path). */
function serverPath(machinePath: string): string {
  if (config.mode === 'linux') return machinePath;
  const rel = path.relative(config.sandboxDir, machinePath);
  return '/' + rel.split(path.sep).join('/');
}

const ownerCache = new Map<string, { uid: number; gid: number }>();
async function resolveOwner(owner: Owner): Promise<{ uid: number; gid: number }> {
  if (typeof owner !== 'string') return owner;
  const cached = ownerCache.get(owner);
  if (cached) return cached;
  const uid = Number((await rawExec('id', ['-u', owner])).stdout.trim());
  const gid = Number((await rawExec('id', ['-g', owner])).stdout.trim());
  if (!Number.isFinite(uid) || !Number.isFinite(gid)) throw new Error(`Unknown system user ${owner}`);
  const ids = { uid, gid };
  ownerCache.set(owner, ids);
  return ids;
}

// ---------------------------------------------------------------------------------------------
// Tenant trees (N17). Everything at least two levels below the homes base (`/home/<user>/...`) belongs to a hosting
// account, which can swap any folder for a symlink at any moment (cron, SSH, git deploy, an app, an archive). The
// root-run panel must never follow such a link out of the home. Missing folders are created with the account's own
// uid/gid. Every other root step starts from an O_PATH handle: taking one grants no read or write access and runs no
// open handler, so no device, FIFO or socket is ever opened through a swapped link. The handle's real location (as the
// kernel reports it in /proc/self/fd) must lie inside that account's home; only then does the panel act on
// /proc/self/fd/<n>, which names exactly that inode: fstat, readdir, chmod and chown use it, reads reopen it, and new
// files are created O_CREAT|O_EXCL|O_NOFOLLOW under a random name inside a verified folder handle and renamed within
// it. A link inside the home stays usable (the handle then still points at the tenant's own inode); a link leading out
// of the home is refused with UnsafeTenantPathError, and exists/stat/readDir report such a path as missing.
// ---------------------------------------------------------------------------------------------
const O_NOFOLLOW = fsc.O_NOFOLLOW ?? 0;
const O_DIRECTORY = fsc.O_DIRECTORY ?? 0;
/** Linux O_PATH (fs.constants does not export it); 0o10000000 on every Linux architecture Node.js supports. */
const O_PATH = process.platform === 'linux' ? 0o10000000 : 0;

type Handle = Awaited<ReturnType<typeof fs.open>>;

export class UnsafeTenantPathError extends Error {
  readonly code = 'KP_TENANT_SYMLINK';
  constructor(p: string) {
    super(`Refusing a root-run file operation through a symbolic link out of the account home: ${p}`);
  }
}

/** linux: the home (server path) whose tree `target` lies in (at least one level below it), else null. */
function tenantHomeOf(target: string): string | null {
  if (config.mode !== 'linux') return null;
  const base = path.posix.normalize(config.homeBase).replace(/\/+$/, '');
  if (!base) return null;
  if (!target.startsWith(base + '/')) return null;
  const segs = target.slice(base.length + 1).split('/').filter(Boolean);
  return segs.length >= 2 ? `${base}/${segs[0]}` : null;
}

/** `/proc/self/fd/<n>`: the inode behind a handle, reached without resolving any path again. */
const fdPath = (fh: Handle) => `/proc/self/fd/${fh.fd}`;

interface HandleOpts {
  /** follow a final symlink (otherwise it is refused, also one that points inside the home) */
  followLast?: boolean;
  /** the target must be a folder (O_DIRECTORY) */
  directory?: boolean;
}

/**
 * Take an O_PATH handle on `p` and verify that it lies inside `home`. The location checked is the kernel's own path of
 * the opened inode (readlink of /proc/self/fd/<n>), compared as is: nothing is resolved a second time.
 */
async function pathInHome(p: string, home: string, opts: HandleOpts = {}): Promise<Handle> {
  if (!O_PATH) throw new Error('Tenant file operations need Linux (O_PATH and /proc/self/fd)');
  const realHome = await fs.realpath(home);
  let fh: Handle;
  try {
    fh = await fs.open(p, O_PATH | (opts.followLast ? 0 : O_NOFOLLOW) | (opts.directory ? O_DIRECTORY : 0));
  } catch (err: any) {
    if (err?.code === 'ELOOP') throw new UnsafeTenantPathError(p);
    throw err;
  }
  try {
    const real = await fs.readlink(fdPath(fh));
    if (real !== realHome && !real.startsWith(realHome + '/')) throw new UnsafeTenantPathError(p);
    // O_PATH|O_NOFOLLOW hands out a final symlink itself where a plain open fails with ELOOP: refuse it the same way
    if (!opts.followLast && (await fh.stat()).isSymbolicLink()) throw new UnsafeTenantPathError(p);
    return fh;
  } catch (err) {
    await fh.close().catch(() => {});
    throw err;
  }
}

/** Run `fn` with a verified O_PATH handle on `p` (see pathInHome) and close the handle afterwards. */
async function withPathInHome<T>(p: string, home: string, opts: HandleOpts, fn: (fh: Handle) => Promise<T>): Promise<T> {
  const fh = await pathInHome(p, home, opts);
  try {
    return await fn(fh);
  } finally {
    await fh.close().catch(() => {});
  }
}

/** fstat through a verified handle (links inside the home followed); null when missing or when a link leads out of the home. */
function statInHome(p: string, home: string): Promise<Stats | null> {
  return withPathInHome(p, home, { followLast: true }, (fh) => fh.stat()).catch(() => null);
}

/**
 * Open `p` with real access (`flags`) only once its O_PATH handle is verified: the reopen goes through
 * /proc/self/fd/<n> and so reaches exactly the verified inode. Only regular files and folders are ever reopened.
 */
function openInHome(p: string, home: string, flags: number, followLast = false): Promise<Handle> {
  return withPathInHome(p, home, { followLast, directory: (flags & O_DIRECTORY) !== 0 }, async (fh) => {
    const st = await fh.stat();
    if (!st.isFile() && !st.isDirectory()) throw Object.assign(new Error(`Not a regular file or folder: ${p}`), { code: 'KP_TENANT_FILETYPE' });
    // the magic link is the final component, so O_NOFOLLOW would refuse it; O_CREAT/O_EXCL make no sense on an existing inode
    return fs.open(fdPath(fh), flags & ~(O_NOFOLLOW | fsc.O_CREAT | fsc.O_EXCL));
  });
}

/**
 * Run `fn` with `/proc/self/fd/<dir>/<name>` for `p`, where <dir> is a verified handle on the folder of `p` (links
 * inside the home followed): whatever `fn` creates, renames or removes there provably sits in the account home.
 * `fn` must not follow the last component itself (O_CREAT|O_EXCL|O_NOFOLLOW, rename and unlink never do).
 */
function inHomeDir<T>(p: string, home: string, fn: (entry: string) => Promise<T>): Promise<T> {
  return withPathInHome(path.posix.dirname(p), home, { followLast: true, directory: true }, (dir) => fn(`${fdPath(dir)}/${path.posix.basename(p)}`));
}

/** uid/gid of the account owning `home` (the home's parent belongs to root, so the tenant cannot swap the home itself). */
async function homeOwner(home: string): Promise<{ uid: number; gid: number }> {
  const st = await fs.lstat(home);
  if (!st.isDirectory() || st.uid < 1000) throw new UnsafeTenantPathError(home);
  return { uid: st.uid, gid: st.gid };
}

/** Create the missing folders of `dir` (inside `home`) with the account's own privileges, never as root through a link. */
async function ensureTenantDir(dir: string, home: string, mode?: number): Promise<void> {
  // an existing folder (also one reached through a link inside the home) is used as is: every later root step is handle-verified
  const st = await statInHome(dir, home);
  if (st?.isDirectory()) return;
  if (st) throw new UnsafeTenantPathError(dir); // a file sits where the folder should be
  if ((await fs.lstat(dir).catch(() => null))?.isSymbolicLink()) throw new UnsafeTenantPathError(dir); // dangling link, or a link out of the home
  // always as the home's own uid:gid (no extra group such as www-data); the caller's owner is applied afterwards via a verified handle
  const run = await homeOwner(home);
  const args = mode !== undefined ? ['-p', '-m', (mode & 0o7777).toString(8), '--', dir] : ['-p', '--', dir];
  const res = await rawExec('mkdir', args, { uid: run.uid, gid: run.gid });
  if (res.code !== 0) throw new SysError(describe('mkdir', args), res);
}

/**
 * Replace `target` atomically: a fresh temp file (O_EXCL|O_NOFOLLOW, random name) gets the content, mode and owner
 * through its fd, then rename() puts it in place. `target` is a plain path or `/proc/self/fd/<dir>/<name>`.
 */
async function writeAtomic(target: string, content: string | Buffer, mode: number | undefined, owner: { uid: number; gid: number } | null) {
  const tmp = `${target}.kp-tmp-${randomBytes(8).toString('hex')}`;
  const fh = await fs.open(tmp, fsc.O_WRONLY | fsc.O_CREAT | fsc.O_EXCL | O_NOFOLLOW, mode ?? 0o644);
  try {
    await fh.writeFile(content);
    if (config.mode === 'linux') {
      if (mode !== undefined) await fh.chmod(mode);
      if (owner) await fh.chown(owner.uid, owner.gid);
    }
    await fh.close();
    await fs.rename(tmp, target);
  } catch (err) {
    await fh.close().catch(() => {});
    await fs.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

function rawExec(cmd: string, args: string[], opts: ExecOptions = {}): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const execOpts: ExecFileOptions = {
      cwd: opts.cwd,
      env: { ...process.env, LC_ALL: 'C', ...(opts.env ?? {}) },
      timeout: opts.timeoutMs ?? 120_000,
      maxBuffer: 64 * 1024 * 1024,
      windowsHide: true,
    };
    if (opts.uid !== undefined) (execOpts as any).uid = opts.uid;
    if (opts.gid !== undefined) (execOpts as any).gid = opts.gid;
    const child = execFile(cmd, args, execOpts, (error, stdout, stderr) => {
      const code = error ? (typeof (error as any).code === 'number' ? (error as any).code : 1) : 0;
      resolve({ code, stdout: String(stdout ?? ''), stderr: String(stderr ?? (error ? error.message : '')) });
    });
    // always close stdin: a command that reads it (a prompt, `mysql` without -e, unzip overwrite question) must see EOF, not hang until the timeout
    child.stdin?.on('error', () => {});
    child.stdin?.end(opts.input);
  });
}

function logCommand(cmd: string, args: string[], res: { code: number; stdout: string; stderr: string }, simulated: boolean, ms: number, opts: ExecOptions) {
  try {
    insert('system_commands', {
      account_id: opts.accountId ?? null,
      command: cmd,
      args: opts.sensitive ? ['[redacted]'] : args,
      exit_code: res.code,
      output: opts.sensitive ? null : `${res.stdout}${res.stderr ? `\n${res.stderr}` : ''}`.slice(0, 4000),
      simulated: simulated ? 1 : 0,
      duration_ms: ms,
    });
  } catch {
    /* logging must never break provisioning */
  }
}

function describe(cmd: string, args: string[]) {
  return [cmd, ...args.map((a) => (/[\s"']/.test(a) ? JSON.stringify(a) : a))].join(' ');
}

export const sys = {
  get mode() {
    return config.mode;
  },
  get isSim() {
    return config.mode === 'sim';
  },
  get isLinux() {
    return config.mode === 'linux';
  },
  get isRoot() {
    return typeof process.getuid === 'function' && process.getuid() === 0;
  },

  /** Machine path for a server path (sandbox-mapped in sim mode). */
  path: realPath,
  /** Server path for a machine path. */
  serverPath,

  /** Home directory (server path) of a system user. */
  homeOf(username: string): string {
    return path.posix.join(config.homeBase, username);
  },

  /**
   * Run a system command. In sim mode it is only recorded and `simulate()` output is returned.
   * Throws SysError on non-zero exit unless allowFail is set.
   */
  async exec(cmd: string, args: string[] = [], opts: ExecOptions = {}): Promise<ExecResult> {
    const started = Date.now();
    if (config.mode === 'sim') {
      const sim = opts.simulate?.() ?? {};
      const res = { code: sim.code ?? 0, stdout: sim.stdout ?? '', stderr: sim.stderr ?? '' };
      logCommand(cmd, args, res, true, 0, opts);
      if (res.code !== 0 && !opts.allowFail) throw new SysError(describe(cmd, args), res);
      return { ...res, simulated: true };
    }
    if (!allowed.has(cmd)) throw new Error(`Command not allowed by Krevia Panel: ${cmd}`);
    const res = await rawExec(cmd, args, opts);
    logCommand(cmd, args, res, false, Date.now() - started, opts);
    if (res.code !== 0 && !opts.allowFail) throw new SysError(describe(cmd, args), res);
    return { ...res, simulated: false };
  },

  /**
   * Run a command for real even in sim mode (git, ssh-keygen). cwd must be a server path;
   * in sim mode it is mapped into the sandbox.
   */
  async runLocal(cmd: string, args: string[] = [], opts: ExecOptions = {}): Promise<ExecResult> {
    if (config.mode === 'linux') return sys.exec(cmd, args, opts);
    if (!localAllowed.has(cmd)) throw new Error(`runLocal does not allow: ${cmd}`);
    const started = Date.now();
    const res = await rawExec(cmd, args, { ...opts, cwd: opts.cwd ? realPath(opts.cwd) : undefined, uid: undefined, gid: undefined });
    logCommand(cmd, args, res, false, Date.now() - started, opts);
    if (res.code !== 0 && !opts.allowFail) throw new SysError(describe(cmd, args), res);
    return { ...res, simulated: false };
  },

  /**
   * Run a file command with the privileges of a hosting account (`runuser -u <user> --`) instead of root, so a tenant-planted
   * symlink or a rename race can never make the root-run panel touch files outside the account. Only a fixed set of
   * file commands is accepted and the user must be a regular account (uid >= 1000). Returns false in sim mode (nothing
   * was run: the caller keeps its in-process sandbox operation); in linux mode it throws SysError on failure.
   */
  async execAs(username: string, cmd: 'rm' | 'mv' | 'cp' | 'chmod' | 'mkdir', args: string[], opts: ExecOptions = {}): Promise<boolean> {
    if (!/^[a-z_][a-z0-9_-]{0,31}$/.test(username)) throw new Error(`Invalid account name for execAs: ${username}`);
    if (!['rm', 'mv', 'cp', 'chmod', 'mkdir'].includes(cmd)) throw new Error(`execAs does not allow: ${cmd}`);
    for (const a of args) if (a.includes('\0')) throw new Error('Invalid argument');
    if (config.mode !== 'linux') return false;
    const ids = await resolveOwner(username);
    if (ids.uid < 1000) throw new Error(`execAs refuses system user ${username}`);
    // "--" ends runuser's own options; the target command gets its arguments after its own "--" supplied by the caller.
    await sys.exec('runuser', ['-u', username, '--', cmd, ...args], opts);
    return true;
  },

  /**
   * Stream `source` into the file `target` (an absolute server path) with the privileges of a hosting account
   * (`runuser -u <user> -- tee -- <target>`), so the root-run panel never opens tenant paths for writing itself.
   * Resolves to the number of bytes written, or false in sim mode (nothing was run: the caller writes in-process).
   * `transform` (for example a quota counter) sits between the source and the child; when it fails the child is
   * killed and the error is rethrown (the caller removes the partial file).
   */
  async writeAs(
    username: string,
    target: string,
    source: Buffer | NodeJS.ReadableStream,
    opts: { accountId?: number | null; transform?: NodeJS.ReadWriteStream; timeoutMs?: number } = {},
  ): Promise<number | false> {
    if (!/^[a-z_][a-z0-9_-]{0,31}$/.test(username)) throw new Error(`Invalid account name for writeAs: ${username}`);
    if (target.includes('\0') || !target.startsWith('/')) throw new Error('Invalid target for writeAs');
    if (config.mode !== 'linux') return false;
    const ids = await resolveOwner(username);
    if (ids.uid < 1000) throw new Error(`writeAs refuses system user ${username}`);
    const { spawn } = await import('node:child_process');
    const { Readable, PassThrough } = await import('node:stream');
    const { pipeline } = await import('node:stream/promises');
    const started = Date.now();
    const args = ['-u', username, '--', 'tee', '--', target];
    const child = spawn('runuser', args, { stdio: ['pipe', 'ignore', 'pipe'], env: { ...process.env, LC_ALL: 'C' }, windowsHide: true });
    let stderr = '';
    child.stderr?.on('data', (d: Buffer) => {
      if (stderr.length < 4000) stderr += d.toString();
    });
    const exited = new Promise<number>((resolve) => {
      child.on('error', (e) => {
        stderr += String(e?.message ?? e);
        resolve(127);
      });
      child.on('close', (code) => resolve(typeof code === 'number' ? code : 1));
    });
    const timer = setTimeout(() => child.kill('SIGKILL'), opts.timeoutMs ?? 3_600_000);
    let bytes = 0;
    const meter = new PassThrough();
    meter.on('data', (c: Buffer) => (bytes += c.length));
    try {
      const src = Buffer.isBuffer(source) ? Readable.from([source]) : (source as NodeJS.ReadableStream);
      const stages: any[] = [src, ...(opts.transform ? [opts.transform] : []), meter, child.stdin!];
      await pipeline(stages as any);
    } catch (err) {
      child.kill('SIGKILL');
      await exited;
      clearTimeout(timer);
      logCommand('runuser', args, { code: -1, stdout: '', stderr: String((err as Error)?.message ?? err) }, false, Date.now() - started, { accountId: opts.accountId });
      throw err;
    }
    const code = await exited;
    clearTimeout(timer);
    const res = { code, stdout: '', stderr };
    logCommand('runuser', args, res, false, Date.now() - started, { accountId: opts.accountId });
    if (code !== 0) throw new SysError(describe('runuser', args), res);
    return bytes;
  },

  /** Is a binary available on the server? (always true in sim mode) */
  async which(cmd: string): Promise<boolean> {
    if (config.mode === 'sim') return true;
    const res = await rawExec('sh', ['-c', `command -v ${cmd.replace(/[^a-zA-Z0-9._+-]/g, '')}`]);
    return res.code === 0 && res.stdout.trim().length > 0;
  },

  async service(name: string, action: 'start' | 'stop' | 'restart' | 'reload' | 'enable' | 'disable' | 'is-active', opts: ExecOptions = {}) {
    if (action === 'reload') {
      const r = await sys.exec('systemctl', ['reload', name], { ...opts, allowFail: true });
      if (r.code === 0) return r;
      return sys.exec('systemctl', ['restart', name], opts);
    }
    return sys.exec('systemctl', [action, name], {
      ...opts,
      allowFail: action === 'is-active' ? true : opts.allowFail,
      simulate: action === 'is-active' ? () => ({ stdout: 'active\n' }) : opts.simulate,
    });
  },

  /** In a tenant tree (N17) the path is resolved through a verified handle: a link out of the account home reads as missing. */
  async exists(p: string): Promise<boolean> {
    const target = realPath(p);
    const home = tenantHomeOf(target);
    return home ? (await statInHome(target, home)) !== null : existsSync(target);
  },

  /** True when anything sits at the path itself, a dangling link or a link out of a tenant home included (lstat). */
  async lexists(p: string): Promise<boolean> {
    return (await fs.lstat(realPath(p)).catch(() => null)) !== null;
  },

  /** stat() following links; in a tenant tree (N17) a link out of the account home reads as missing (null). */
  async stat(p: string): Promise<Stats | null> {
    try {
      const target = realPath(p);
      const home = tenantHomeOf(target);
      return home ? await statInHome(target, home) : await fs.stat(target);
    } catch {
      return null;
    }
  },

  async readFile(p: string): Promise<string | null> {
    try {
      const target = realPath(p);
      const home = tenantHomeOf(target);
      if (!home) return await fs.readFile(target, 'utf8');
      // tenant tree: never read root-only files through a link the tenant swapped in (N17); a final link is refused
      const fh = await openInHome(target, home, fsc.O_RDONLY);
      try {
        return await fh.readFile('utf8');
      } finally {
        await fh.close().catch(() => {});
      }
    } catch {
      return null;
    }
  },

  /**
   * The last `maxBytes` of a regular file plus its full size (null when missing or not a regular file). In a tenant tree
   * (N17) the read goes through a verified handle, so stat and read reach the same inode and a final link is refused.
   */
  async readFileTail(p: string, maxBytes: number): Promise<{ text: string; size: number } | null> {
    let fh: Handle | null = null;
    try {
      const target = realPath(p);
      const home = tenantHomeOf(target);
      fh = home ? await openInHome(target, home, fsc.O_RDONLY) : await fs.open(target, 'r');
      const st = await fh.stat();
      if (!st.isFile()) return null;
      const len = Math.max(0, Math.min(st.size, maxBytes));
      const buf = Buffer.alloc(len);
      const { bytesRead } = await fh.read(buf, 0, len, st.size - len);
      return { text: buf.subarray(0, bytesRead).toString('utf8'), size: st.size };
    } catch {
      return null;
    } finally {
      await fh?.close().catch(() => {});
    }
  },

  /** Names in a folder; in a tenant tree (N17) a link out of the account home reads as missing ([]). */
  async readDir(p: string): Promise<string[]> {
    try {
      const target = realPath(p);
      const home = tenantHomeOf(target);
      if (!home) return await fs.readdir(target);
      // list the verified folder handle itself, never a path that a swapped link could redirect
      return await withPathInHome(target, home, { followLast: true, directory: true }, (fh) => fs.readdir(fdPath(fh)));
    } catch {
      return [];
    }
  },

  /**
   * Atomically write a file: a fresh temp file (O_EXCL|O_NOFOLLOW, random name) gets the content, mode and owner through
   * its fd, then replaces the target with rename(). Nothing is ever followed: a symlink at the target is replaced, not
   * written through. In a tenant tree (N17) the temp file is created, and renamed, inside a verified handle on the
   * folder, so neither step can land outside the account home.
   */
  async writeFile(p: string, content: string | Buffer, opts: { mode?: number; owner?: Owner; mkdir?: boolean } = {}) {
    const target = realPath(p);
    const home = tenantHomeOf(target);
    const owner = config.mode === 'linux' && opts.owner !== undefined ? await resolveOwner(opts.owner) : null;
    if (opts.mkdir !== false) {
      if (home) await ensureTenantDir(path.posix.dirname(target), home);
      else await fs.mkdir(path.dirname(target), { recursive: true });
    }
    if (home) return inHomeDir(target, home, (entry) => writeAtomic(entry, content, opts.mode, owner));
    await writeAtomic(target, content, opts.mode, owner);
  },

  async appendFile(p: string, content: string) {
    const target = realPath(p);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.appendFile(target, content);
  },

  async mkdir(p: string, opts: { mode?: number; owner?: Owner } = {}) {
    const target = realPath(p);
    const home = tenantHomeOf(target);
    if (home) {
      // tenant tree (N17): create as the account, then chmod/chown through a verified handle (never a followed link)
      const owner = opts.owner !== undefined ? await resolveOwner(opts.owner) : null;
      await ensureTenantDir(target, home, opts.mode);
      if (opts.mode === undefined && !owner) return;
      await withPathInHome(target, home, { followLast: true, directory: true }, async (fh) => {
        if (opts.mode !== undefined) await fs.chmod(fdPath(fh), opts.mode);
        if (owner) await fs.chown(fdPath(fh), owner.uid, owner.gid);
      });
      return;
    }
    await fs.mkdir(target, { recursive: true, mode: opts.mode });
    if (config.mode === 'linux') {
      if (opts.mode !== undefined) await fs.chmod(target, opts.mode);
      if (opts.owner !== undefined) {
        const { uid, gid } = await resolveOwner(opts.owner);
        await fs.chown(target, uid, gid);
      }
    }
  },

  async remove(p: string, opts: { recursive?: boolean } = {}) {
    const target = realPath(p);
    // never allow removing top-level system directories
    const norm = assertAbsolute(p);
    if (norm.split('/').filter(Boolean).length < 2) throw new Error(`Refusing to remove ${p}`);
    const home = tenantHomeOf(target);
    if (home) {
      // tenant tree (N17): the account removes it itself, so a swapped-in link only reaches what the tenant may delete anyway
      const run = await homeOwner(home);
      const args = [opts.recursive ? '-rf' : '-f', '--', target];
      const res = await rawExec('rm', args, { uid: run.uid, gid: run.gid });
      if (res.code !== 0) throw new SysError(describe('rm', args), res);
      return;
    }
    await fs.rm(target, { recursive: !!opts.recursive, force: true });
  },

  async rename(from: string, to: string) {
    const src = realPath(from);
    const dst = realPath(to);
    const srcHome = tenantHomeOf(src);
    const dstHome = tenantHomeOf(dst);
    if (dstHome) await ensureTenantDir(path.posix.dirname(dst), dstHome);
    else await fs.mkdir(path.dirname(dst), { recursive: true });
    // tenant tree (N17): a side inside a home is reached through a verified folder handle; rename(2) never follows the last component
    const via = (p: string, home: string | null, fn: (q: string) => Promise<void>) => (home ? inHomeDir(p, home, fn) : fn(p));
    await via(src, srcHome, (a) => via(dst, dstHome, (b) => fs.rename(a, b)));
  },

  async copyFile(from: string, to: string) {
    await fs.mkdir(path.dirname(realPath(to)), { recursive: true });
    await fs.cp(realPath(from), realPath(to), { recursive: true });
  },

  async chown(p: string, owner: Owner, opts: { recursive?: boolean } = {}) {
    if (config.mode !== 'linux') return;
    const { uid, gid } = await resolveOwner(owner);
    const target = realPath(p);
    const home = tenantHomeOf(target);
    if (opts.recursive) {
      // -R without -H/-L never traverses symlinks and changes the links themselves
      if (!home) return void (await sys.exec('chown', ['-R', `${uid}:${gid}`, p]));
      // tenant tree (N17): the walk starts at the verified handle (the command's working folder), not at a path that a
      // link swapped in above it could redirect; a final symlink is refused
      return withPathInHome(target, home, {}, async (fh) => {
        if (!(await fh.stat()).isDirectory()) return void (await fs.chown(fdPath(fh), uid, gid));
        await sys.exec('chown', ['-R', `${uid}:${gid}`, '.'], { cwd: fdPath(fh) });
      });
    }
    if (!home) return void (await fs.chown(target, uid, gid));
    // tenant tree (N17): chown(2) of /proc/self/fd/<n> changes exactly the verified inode and opens nothing
    await withPathInHome(target, home, {}, (fh) => fs.chown(fdPath(fh), uid, gid));
  },

  async chmod(p: string, mode: number) {
    if (config.mode !== 'linux') return;
    const target = realPath(p);
    const home = tenantHomeOf(target);
    if (!home) return void (await fs.chmod(target, mode));
    // tenant tree (N17): chmod(2) of /proc/self/fd/<n> changes exactly the verified inode and opens nothing
    await withPathInHome(target, home, {}, (fh) => fs.chmod(fdPath(fh), mode));
  },

  /** Resolve uid/gid of a system user (linux) — sim mode returns fake ids. */
  async ids(username: string): Promise<{ uid: number; gid: number }> {
    if (config.mode !== 'linux') return { uid: 0, gid: 0 };
    return resolveOwner(username);
  },

  forgetOwner(username: string) {
    ownerCache.delete(username);
  },
};

export type Sys = typeof sys;
