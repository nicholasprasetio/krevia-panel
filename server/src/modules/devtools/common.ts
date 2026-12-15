/** devtools — shared helpers: settings, path confinement, running commands as the account user. */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { isIP } from 'node:net';
import { promises as dns } from 'node:dns';
import { httpError, type Msg } from '../../core/http.ts';
import { assertNotPlatformSsh, isAuthorizedKeysPath, isPlatformSshPath } from '../../core/platform-ssh.ts';
import { registerSettingDefaults, getSetting } from '../../core/settings.ts';
import { sys, type ExecOptions, type ExecResult } from '../../core/system.ts';
import type { AccountRow } from '../../core/types.ts';

export interface DevtoolsSettings {
  port_min: number;
  port_max: number;
  terminal_idle_minutes: number;
  terminal_max_per_account: number;
  redis_max_mb: number;
  /** base URL external services (GitHub, GitLab) use to reach the panel, e.g. https://panel.example.com:2087 ; empty = https://<server hostname>:<panel port> */
  hook_public_url: string;
  /** base URL the on-server post-receive hook curls ; empty = http://127.0.0.1:<panel port> */
  hook_local_url: string;
  git_timeout_minutes: number;
  deploy_timeout_minutes: number;
  /** extra runtimes the admin installed by hand: { runtime, version, binary } */
  extra_runtimes: { runtime: 'node' | 'python' | 'ruby'; version: string; binary: string }[];
}

export const DEFAULT_SETTINGS: DevtoolsSettings = {
  port_min: 20000,
  port_max: 29999,
  terminal_idle_minutes: 30,
  terminal_max_per_account: 3,
  redis_max_mb: 512,
  hook_public_url: '',
  hook_local_url: '',
  git_timeout_minutes: 10,
  deploy_timeout_minutes: 15,
  extra_runtimes: [],
};

export function initSettings() {
  registerSettingDefaults('devtools', DEFAULT_SETTINGS);
}
export const settings = (): DevtoolsSettings => ({ ...DEFAULT_SETTINGS, ...getSetting<Partial<DevtoolsSettings>>('devtools', {}) });

export const KREVIA_ETC = '/etc/krevia';
/** Files an account's own processes must read (app wrapper scripts, redis configs). NOT under /etc/krevia, which is 0700 root. */
export const RUN_ETC = '/etc/krevia-run';
export const SYSTEMD_DIR = '/etc/systemd/system';

/** Top-level folders in a home that belong to the system / panel and may not be used as app or repo folders. */
const FORBIDDEN_TOP = new Set(['.ssh', '.krevia', '.gnupg', '.trash', 'mail', 'etc', 'logs', 'tmp', '.config', '.cache', '.local']);

export const bad = (id: string, en: string) => httpError.badRequest({ id, en });

/** Normalise a relative path inside the home. '' = home. Rejects absolute paths, '..', NUL, control chars, backslashes. */
export function cleanRel(input: unknown, opts: { allowEmpty?: boolean; forbidSystem?: boolean } = {}): string {
  if (typeof input !== 'string') throw bad('Jalur tidak valid.', 'Invalid path.');
  if (input.length > 1024) throw bad('Jalur terlalu panjang.', 'The path is too long.');
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\]/.test(input)) throw bad('Jalur mengandung karakter terlarang.', 'The path contains a forbidden character.');
  if (input.startsWith('/')) throw bad('Jalur harus relatif terhadap folder utama akun (tanpa awalan /).', 'The path must be relative to the account home (no leading /).');
  const parts: string[] = [];
  for (const seg of input.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') throw bad('Jalur tidak boleh memakai "..".', 'The path must not contain "..".');
    if (Buffer.byteLength(seg) > 255) throw bad('Nama folder terlalu panjang.', 'A folder name is too long.');
    parts.push(seg);
  }
  const rel = parts.join('/');
  if (!rel && !opts.allowEmpty) throw bad('Jalur tidak boleh kosong.', 'The path must not be empty.');
  if (opts.forbidSystem !== false && rel && FORBIDDEN_TOP.has(parts[0])) {
    throw bad(`Folder "${parts[0]}" dipakai oleh sistem dan tidak bisa dipilih.`, `The folder "${parts[0]}" is reserved by the system and cannot be used.`);
  }
  return rel;
}

/** A file path relative to an app root (startup file etc.) — conservative character set, no leading dash. */
export function cleanFileRel(input: string): string {
  const rel = cleanRel(input, { forbidSystem: false });
  if (!/^[A-Za-z0-9_./@+-]+$/.test(rel) || rel.startsWith('-')) {
    throw bad('Nama file hanya boleh berisi huruf, angka, titik, garis bawah, strip, @ dan +.', 'The file name may only contain letters, digits, dot, underscore, dash, @ and +.');
  }
  return rel;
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

/** Server path of a relative path in the account home, verified not to escape through symlinks. */
export async function resolveInHome(account: AccountRow, rel: string): Promise<string> {
  const abs = rel ? path.posix.join(account.home_dir, rel) : account.home_dir;
  const realHome = await realpathNearest(sys.path(account.home_dir));
  const realTarget = await realpathNearest(sys.path(abs));
  if (!inside(realHome, realTarget)) {
    throw httpError.forbidden({
      id: 'Jalur ini melewati tautan simbolis yang mengarah ke luar folder akun Anda, sehingga ditolak demi keamanan.',
      en: 'This path goes through a symbolic link that leaves your account folder, so it was refused for security.',
    });
  }
  return abs;
}

/** Environment given to commands that run as the account user. */
export function userEnv(account: AccountRow, extra: Record<string, string> = {}): Record<string, string> {
  return {
    HOME: account.home_dir,
    USER: account.username,
    LOGNAME: account.username,
    PATH: '/usr/local/bin:/usr/bin:/bin',
    LANG: 'C.UTF-8',
    ...extra,
  };
}

/**
 * Run a command as the account's Linux user (`runuser -u <user> -- cmd …`). In sim mode the call is only recorded.
 * Never goes through a shell: args are passed as an array.
 */
export async function asUser(account: AccountRow, cmd: string, args: string[], opts: ExecOptions = {}): Promise<ExecResult> {
  // `env -i` guarantees the panel's own environment (secrets) never leaks into the user's process.
  const env = userEnv(account, opts.env ?? {});
  const { env: _ignored, ...rest } = opts;
  return sys.exec('runuser', ['-u', account.username, '--', 'env', '-i', ...Object.entries(env).map(([k, v]) => `${k}=${v}`), cmd, ...args], {
    accountId: account.id,
    cwd: opts.cwd ?? account.home_dir,
    ...rest,
  });
}

/** Relative path of a server path inside the account home (throws for anything outside: programming error). */
function homeRel(account: AccountRow, serverPath: string): string {
  const home = account.home_dir.replace(/\/+$/, '');
  const norm = path.posix.normalize(serverPath);
  if (norm === home) return '';
  if (!norm.startsWith(`${home}/`)) throw new Error(`devtools: ${serverPath} is outside the home of ${account.username}`);
  return norm.slice(home.length + 1);
}

/** Verify (realpath) that a server path inside the home does not escape it through symlinks. */
export async function assertInHome(account: AccountRow, serverPath: string): Promise<string> {
  return resolveInHome(account, homeRel(account, serverPath));
}

/**
 * Create a folder inside the home. linux: `mkdir -p` runs AS THE ACCOUNT USER, so a symlink planted by the user can never
 * make root create/chown/chmod something outside the home. `mode` is applied only when given (also to an existing folder).
 */
export async function mkdirUser(account: AccountRow, serverPath: string, mode?: number) {
  await assertInHome(account, serverPath);
  if (sys.isLinux) {
    await asUser(account, 'mkdir', ['-p', '--', serverPath]);
    if (mode !== undefined) await asUser(account, 'chmod', [mode.toString(8), '--', serverPath]);
    return;
  }
  await sys.mkdir(serverPath, mode !== undefined ? { mode } : {});
}

/** Write a file inside the home. linux: written by the account user (`tee`), never by root. Content is not logged. */
export async function writeUserFile(account: AccountRow, serverPath: string, content: string, mode = 0o644) {
  // `tee` without -a truncates. Never point it at authorized_keys or the platform key directory.
  assertNotPlatformSsh(serverPath);
  if (isAuthorizedKeysPath(serverPath)) throw new Error(`Refusing to overwrite ${serverPath}: authorized_keys is append-only`);
  await assertInHome(account, serverPath);
  if (sys.isLinux) {
    await mkdirUser(account, path.posix.dirname(serverPath));
    await asUser(account, 'tee', ['--', serverPath], { input: content, sensitive: true });
    await asUser(account, 'chmod', [mode.toString(8), '--', serverPath]);
    return;
  }
  await sys.writeFile(serverPath, content, { mode, mkdir: true });
}

/** Read a file inside the home (at most `maxBytes`, the tail). linux: read by the account user. null = missing/refused. */
export async function readUserFile(account: AccountRow, serverPath: string, maxBytes = 1024 * 1024): Promise<string | null> {
  try {
    await assertInHome(account, serverPath);
  } catch {
    return null;
  }
  if (sys.isLinux) {
    const r = await asUser(account, 'tail', ['-c', String(maxBytes), '--', serverPath], { allowFail: true, sensitive: true, timeoutMs: 20_000 });
    return r.code === 0 ? r.stdout : null;
  }
  const text = await sys.readFile(serverPath);
  return text === null ? null : text.length > maxBytes ? text.slice(-maxBytes) : text;
}

/** Remove a file/folder inside the home. linux: `rm` runs as the account user. Paths escaping the home are ignored. */
export async function removeInHome(account: AccountRow, serverPath: string, opts: { recursive?: boolean } = {}) {
  if (isPlatformSshPath(serverPath) || isAuthorizedKeysPath(serverPath)) {
    throw new Error(`Refusing to remove ${serverPath}`);
  }
  let rel: string;
  try {
    rel = homeRel(account, serverPath);
    await resolveInHome(account, rel);
  } catch {
    return;
  }
  if (!rel) return; // never the home itself
  if (sys.isLinux) {
    await asUser(account, 'rm', [opts.recursive ? '-rf' : '-f', '--', serverPath], { allowFail: true });
    return;
  }
  await sys.remove(serverPath, opts).catch(() => {});
}

// ------------------------------------------------------------------ sim-mode git safety
/*
 * In sim mode `git` really runs on the panel host (sys.runLocal) inside the sandbox. A repository config or a global
 * ~/.gitconfig written by a demo user (file manager, emulated shell) could otherwise make git execute programs
 * (core.fsmonitor, filter.*.clean, diff.*.textconv, diff.external, include.path, ...). Linux mode runs git as the
 * account user, so none of this applies there.
 */
const DANGEROUS_GIT_SECTION = /^\s*\[\s*(filter|diff|merge|include|includeif|alias|credential|difftool|mergetool|uploadpack|gpg|sequence|interactive|pager|instaweb|sendemail|web|browser|man|guitool|submodule|url)\b/im;
const DANGEROUS_GIT_KEY = /^\s*(fsmonitor|hookspath|pager|editor|sshcommand|askpass|external|textconv|gitproxy|worktree|attributesfile|excludesfile|helper|program|command|cmd|tool|templatedir)\s*=/im;

let simGitBase: { config: string; hooks: string } | null = null;
async function simGitFiles() {
  if (!simGitBase) {
    const config = `${KREVIA_ETC}/sim-git/empty.gitconfig`;
    const hooks = `${KREVIA_ETC}/sim-git/hooks`;
    if ((await sys.readFile(config)) === null) await sys.writeFile(config, '', { mkdir: true });
    await sys.mkdir(hooks);
    simGitBase = { config: sys.path(config), hooks: sys.path(hooks) };
  }
  return simGitBase;
}

export class UnsafeGitRepo extends Error {}

/** Refuse repositories whose config could run programs; walks up from `cwd` to `stopAt` like git's discovery. */
export async function assertSafeSimRepo(cwd: string, stopAt: string) {
  let dir = path.posix.normalize(cwd);
  for (;;) {
    const g = `${dir === '/' ? '' : dir}/.git`;
    let st: Awaited<ReturnType<typeof fs.lstat>> | null = null;
    try {
      st = await fs.lstat(sys.path(g));
    } catch {
      st = null;
    }
    if (st) {
      if (!st.isDirectory()) throw new UnsafeGitRepo('.git is not a plain folder');
      if (await sys.exists(`${g}/commondir`)) throw new UnsafeGitRepo('linked worktree');
      for (const f of ['config', 'config.worktree']) {
        const text = (await sys.readFile(`${g}/${f}`)) ?? '';
        if (DANGEROUS_GIT_SECTION.test(text) || DANGEROUS_GIT_KEY.test(text)) throw new UnsafeGitRepo(`unsafe setting in .git/${f}`);
      }
      return;
    }
    if (dir === stopAt || dir === '/' || !dir.startsWith(stopAt === '/' ? '/' : `${stopAt}/`)) return;
    dir = path.posix.dirname(dir);
  }
}

/** Extra `-c` options + environment that neutralise every program-running git setting (sim mode). */
export async function simGitHardening(stopAt: string): Promise<{ args: string[]; env: Record<string, string> }> {
  const f = await simGitFiles();
  const env: Record<string, string> = {
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: f.config,
    GIT_ATTR_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
  };
  if (stopAt !== '/') env.GIT_CEILING_DIRECTORIES = sys.path(path.posix.dirname(stopAt));
  return {
    args: [
      '-c', 'core.fsmonitor=false', '-c', `core.hooksPath=${f.hooks}`, '-c', 'diff.external=', '-c', 'core.pager=cat',
      '-c', `core.attributesFile=${f.config}`, '-c', 'protocol.allow=never', '-c', 'core.sshCommand=false', '-c', 'credential.helper=',
    ],
    env,
  };
}

/** Hosts a panel-side `git clone` must never contact (SSRF protection). */
export function isPrivateHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;
  const v = isIP(h);
  if (v === 4) {
    const [a, b] = h.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  if (v === 6) return h === '::1' || h === '::' || h.startsWith('fe80') || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('::ffff:');
  return false;
}

export interface ParsedGitUrl {
  kind: 'https' | 'ssh';
  host: string;
  url: string;
}

/** Accepts https://host/path(.git) and ssh forms (git@host:owner/repo.git, ssh://git@host/owner/repo.git). */
export function parseGitUrl(input: string): ParsedGitUrl {
  const url = input.trim();
  // eslint-disable-next-line no-control-regex
  if (!url || url.length > 500 || /[\u0000- \u007f"'`\\;|&$<>(){}*?!]/.test(url) || url.startsWith('-')) {
    throw bad('URL repositori tidak valid.', 'The repository URL is not valid.');
  }
  let m = /^https:\/\/([A-Za-z0-9][A-Za-z0-9.-]*)(?::(\d{1,5}))?\/([A-Za-z0-9._~/%+@-]+)$/.exec(url);
  if (m) {
    if (isPrivateHost(m[1])) throw bad('Alamat repositori mengarah ke jaringan internal dan tidak diizinkan.', 'The repository address points to an internal network and is not allowed.');
    return { kind: 'https', host: m[1].toLowerCase(), url };
  }
  m = /^(?:ssh:\/\/)?([A-Za-z0-9._-]{1,32})@([A-Za-z0-9][A-Za-z0-9.-]*)(?::(\d{1,5}))?[:/]([A-Za-z0-9._~/+@-]+)$/.exec(url);
  if (m) {
    if (isPrivateHost(m[2])) throw bad('Alamat repositori mengarah ke jaringan internal dan tidak diizinkan.', 'The repository address points to an internal network and is not allowed.');
    return { kind: 'ssh', host: m[2].toLowerCase(), url };
  }
  if (/^https?:\/\/[^/]*@/.test(url)) {
    throw bad('Jangan menaruh kata sandi/token di URL. Gunakan URL SSH dengan deploy key.', 'Do not put passwords/tokens in the URL. Use an SSH URL with a deploy key.');
  }
  throw bad('Gunakan URL https:// atau SSH (git@host:pemilik/repo.git).', 'Use an https:// or SSH URL (git@host:owner/repo.git).');
}

/** linux: refuse clone hosts whose DNS answers point into private/loopback networks (sim mode never touches the network). */
export async function assertPublicGitHost(host: string) {
  if (!sys.isLinux) return;
  let addrs: { address: string }[] = [];
  try {
    addrs = await dns.lookup(host, { all: true });
  } catch {
    return; // unresolvable: git itself reports the connection error
  }
  if (addrs.some((a) => isPrivateHost(a.address))) {
    throw bad('Alamat repositori mengarah ke jaringan internal dan tidak diizinkan.', 'The repository address points to an internal network and is not allowed.');
  }
}

export const BRANCH_RE = /^(?!-)(?!.*\.\.)(?!.*\/\/)[A-Za-z0-9._/-]{1,100}$/;
export function cleanBranch(b: string): string {
  if (!BRANCH_RE.test(b) || b.endsWith('/') || b.endsWith('.lock') || b.endsWith('.')) {
    throw bad('Nama branch tidak valid.', 'Invalid branch name.');
  }
  return b;
}

export const lines = (s: string) => s.split(/\r?\n/);
export const truncate = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}\n… (dipotong / truncated)` : s);

export function msg(id: string, en: string): Msg {
  return { id, en };
}

/** Last N lines of a text. */
export function tailLines(text: string, n: number): string[] {
  const l = text.split(/\r?\n/);
  if (l.length && l[l.length - 1] === '') l.pop();
  return l.slice(-n);
}
