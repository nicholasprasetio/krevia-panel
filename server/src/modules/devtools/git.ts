/** devtools — Git version control: deploy keys, repositories, clone/pull, .kpanel.yml deployments, push-to-deploy hooks. */
import path from 'node:path';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { all, get, insert, json, run, scalar, update } from '../../core/db.ts';
import { auditSystem } from '../../core/audit.ts';
import { config } from '../../config.ts';
import { httpError, type Msg } from '../../core/http.ts';
import { notify } from '../../core/notify.ts';
import { getSetting } from '../../core/settings.ts';
import { sys, type ExecResult } from '../../core/system.ts';
import type { AccountRow } from '../../core/types.ts';
import { assertNotPlatformSsh } from '../../core/platform-ssh.ts';
import { randomAlnum, randomToken, sha256, sqlDate } from '../../core/util.ts';
import {
  asUser, assertSafeSimRepo, bad, cleanBranch, mkdirUser, readUserFile, removeInHome, resolveInHome, settings, simGitHardening, tailLines, truncate,
  UnsafeGitRepo, writeUserFile,
} from './common.ts';
import { shq } from './apps.ts';
import { SimShell } from './simshell.ts';

export interface KeyRow {
  id: number;
  account_id: number;
  name: string;
  public_key: string;
  fingerprint: string;
  key_path: string;
  created_at: string;
}

export interface RepoRow {
  id: number;
  account_id: number;
  name: string;
  path: string;
  remote_url: string | null;
  branch: string;
  key_id: number | null;
  auto_deploy: number;
  hook_token_hash: string | null;
  status: 'cloning' | 'ready' | 'error';
  error: string | null;
  head_sha: string | null;
  head_subject: string | null;
  last_deploy_at: string | null;
  last_deploy_status: string | null;
  created_at: string;
  updated_at: string;
}

export interface DeploymentRow {
  id: number;
  repo_id: number;
  account_id: number;
  trigger: string;
  status: 'running' | 'success' | 'failed';
  from_sha: string | null;
  to_sha: string | null;
  branch: string | null;
  commit_subject: string | null;
  tasks_run: number;
  log: string;
  user_id: number | null;
  started_at: string;
  finished_at: string | null;
}

export interface CommitInfo {
  sha: string;
  short: string;
  author: string;
  date: string;
  subject: string;
}

type Log = (line: string) => void;
const GIT_IDENTITY = ['-c', 'user.name=Krevia Panel', '-c', 'user.email=panel@krevia.local'];
const keyDir = (account: AccountRow) => `${account.home_dir}/.ssh`;
const hookFile = (repoAbs: string) => `${repoAbs}/.git/hooks/post-receive`;

// ------------------------------------------------------------------ errors
export function gitFailure(stderr: string, what: 'clone' | 'pull' | 'other' = 'other'): ReturnType<typeof httpError.conflict> {
  const s = stderr || '';
  const m = (id: string, en: string) => httpError.conflict({ id, en });
  if (/Permission denied \(publickey|Host key verification failed|publickey/i.test(s)) {
    return m('Akses ditolak oleh server Git. Tambahkan kunci publik (deploy key) ke repositori Anda, lalu coba lagi.', 'Access was denied by the Git server. Add the public key (deploy key) to your repository, then try again.');
  }
  if (/terminal prompts disabled|Authentication failed|could not read (Username|Password)/i.test(s)) {
    return m('Repositori ini membutuhkan login. Gunakan URL SSH (git@host:pemilik/repo.git) dengan deploy key.', 'This repository requires a login. Use an SSH URL (git@host:owner/repo.git) with a deploy key.');
  }
  if (/couldn't find remote ref|Remote branch .* not found/i.test(s)) {
    return m('Branch tersebut tidak ditemukan di repositori remote.', 'That branch does not exist on the remote repository.');
  }
  if (/Repository not found|repository .* not found|does not appear to be a git repository|not found|returned error: 404/i.test(s)) {
    return m('Repositori tidak ditemukan. Periksa URL-nya. Jika repositori ini privat, gunakan URL SSH dengan deploy key.', 'The repository was not found. Check the URL. If it is private, use an SSH URL with a deploy key.');
  }
  if (/Could not resolve host|timed out|Connection refused|unable to access|Network is unreachable|Could not read from remote/i.test(s)) {
    return m('Tidak bisa terhubung ke server Git. Periksa alamatnya atau coba lagi beberapa saat lagi.', 'Could not connect to the Git server. Check the address or try again in a moment.');
  }
  if (/not possible to fast-forward|diverged|Not possible to fast-forward/i.test(s)) {
    return m('Cabang di server ini sudah berbeda dengan remote sehingga tidak bisa diperbarui otomatis. Selesaikan di terminal (git pull/rebase) atau clone ulang.', 'The branch on this server has diverged from the remote and cannot be updated automatically. Resolve it in the terminal (git pull/rebase) or clone again.');
  }
  if (/would be overwritten|local changes|uncommitted/i.test(s)) {
    return m('Ada perubahan lokal yang belum di-commit sehingga pembaruan dibatalkan. Commit atau buang perubahan itu terlebih dahulu.', 'There are uncommitted local changes, so the update was cancelled. Commit or discard them first.');
  }
  const detail = truncate(s.trim().split('\n').slice(-3).join(' '), 300);
  return m(`Perintah Git gagal${what === 'clone' ? ' saat clone' : what === 'pull' ? ' saat memperbarui' : ''}: ${detail}`, `The Git command failed${what === 'clone' ? ' while cloning' : what === 'pull' ? ' while updating' : ''}: ${detail}`);
}

// ------------------------------------------------------------------ running git
export async function runGit(
  account: AccountRow,
  cwd: string,
  args: string[],
  opts: { key?: KeyRow | null; allowFail?: boolean; timeoutMs?: number } = {},
): Promise<ExecResult> {
  const env: Record<string, string> = { GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: 'https:ssh', GIT_CONFIG_NOSYSTEM: '1' };
  const ssh = ['ssh', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=accept-new', '-o', 'ConnectTimeout=20'];
  if (opts.key) ssh.push('-i', opts.key.key_path, '-o', 'IdentitiesOnly=yes');
  env.GIT_SSH_COMMAND = ssh.map((a) => (/^[A-Za-z0-9=_./:@-]+$/.test(a) ? a : shq(a))).join(' ');
  const timeoutMs = opts.timeoutMs ?? settings().git_timeout_minutes * 60_000;
  const base = ['-c', 'core.fsmonitor=false', '-c', 'core.quotepath=false'];
  if (sys.isSim) {
    // git really runs on the panel host in sim mode: refuse configs that could run programs, neutralise the rest
    try {
      await assertSafeSimRepo(cwd, account.home_dir);
    } catch (err) {
      if (err instanceof UnsafeGitRepo) {
        throw httpError.conflict({
          id: 'Konfigurasi Git repositori ini memuat pengaturan yang menjalankan program, sehingga ditolak di mode demo.',
          en: 'The Git configuration of this repository contains settings that run programs, so it is refused in demo mode.',
        });
      }
      throw err;
    }
    const hard = await simGitHardening(account.home_dir);
    env.HOME = sys.path(account.home_dir);
    return sys.runLocal('git', [...base, ...hard.args, '-c', 'init.defaultBranch=main', '-c', 'safe.directory=*', ...GIT_IDENTITY, ...args], {
      accountId: account.id,
      cwd,
      env: { ...env, ...hard.env },
      allowFail: opts.allowFail,
      timeoutMs,
    });
  }
  return asUser(account, 'git', [...base, '-c', 'safe.directory=*', ...GIT_IDENTITY, ...args], { cwd, env, allowFail: opts.allowFail, timeoutMs });
}

export const repoAbs = (account: AccountRow, repo: Pick<RepoRow, 'path'>) => resolveInHome(account, repo.path);

async function repoExists(account: AccountRow, repo: Pick<RepoRow, 'path'>): Promise<boolean> {
  return sys.exists(`${await repoAbs(account, repo)}/.git`);
}

export async function headCommit(account: AccountRow, repo: RepoRow): Promise<CommitInfo | null> {
  const commits = await listCommits(account, repo, 1);
  return commits[0] ?? null;
}

export async function listCommits(account: AccountRow, repo: RepoRow, limit = 20): Promise<CommitInfo[]> {
  const dir = await repoAbs(account, repo);
  if (!(await sys.exists(`${dir}/.git`))) return [];
  const r = await runGit(account, dir, ['log', `-n${Math.min(200, Math.max(1, limit))}`, '--format=%H%x1f%an%x1f%aI%x1f%s'], { allowFail: true });
  if (r.code !== 0) return [];
  return r.stdout
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [sha, author, date, subject] = l.split('\x1f');
      return { sha, short: sha.slice(0, 7), author, date, subject: subject ?? '' };
    });
}

export async function currentBranch(account: AccountRow, repo: RepoRow): Promise<string | null> {
  const dir = await repoAbs(account, repo);
  const r = await runGit(account, dir, ['symbolic-ref', '--short', '-q', 'HEAD'], { allowFail: true });
  return r.code === 0 ? r.stdout.trim() : null;
}

export async function listBranches(account: AccountRow, repo: RepoRow): Promise<{ local: string[]; remote: string[] }> {
  const dir = await repoAbs(account, repo);
  const r = await runGit(account, dir, ['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes/origin'], { allowFail: true });
  const local: string[] = [];
  const remote: string[] = [];
  for (const ref of r.stdout.split('\n').filter(Boolean)) {
    if (ref.startsWith('refs/heads/')) local.push(ref.slice(11));
    else if (ref.startsWith('refs/remotes/origin/') && !ref.endsWith('/HEAD')) remote.push(ref.slice(20));
  }
  return { local, remote };
}

export async function dirtyCount(account: AccountRow, repo: RepoRow, tracked = false): Promise<number> {
  const dir = await repoAbs(account, repo);
  const r = await runGit(account, dir, ['status', '--porcelain', ...(tracked ? ['--untracked-files=no'] : [])], { allowFail: true });
  return r.stdout.split('\n').filter(Boolean).length;
}

async function refreshHead(account: AccountRow, repo: RepoRow) {
  const head = await headCommit(account, repo);
  update('devtools_repos', repo.id, { head_sha: head?.sha ?? null, head_subject: head?.subject ?? null, updated_at: sqlDate() });
  return head;
}

// ------------------------------------------------------------------ .kpanel.yml
export const DEPLOY_FILES = ['.kpanel.yml', '.cpanel.yml'];

/** Minimal parser for the `deployment: tasks:` list used by cPanel and Krevia (no YAML library needed). */
export function parseDeployConfig(text: string): { tasks: string[]; errors: Msg[] } {
  const tasks: string[] = [];
  const errors: Msg[] = [];
  const rows = text.replace(/^﻿/, '').split(/\r?\n/);
  let inDeployment = false;
  let inTasks = false;
  let found = false;
  for (const raw of rows) {
    if (!raw.trim() || raw.trim().startsWith('#') || raw.trim() === '---') continue;
    const indent = raw.length - raw.trimStart().length;
    const line = raw.trim();
    if (indent === 0) {
      inDeployment = /^deployment:\s*(#.*)?$/.test(line);
      inTasks = false;
      continue;
    }
    if (inDeployment && /^tasks:\s*(#.*)?$/.test(line)) {
      inTasks = true;
      found = true;
      continue;
    }
    if (inDeployment && inTasks && line.startsWith('-')) {
      let cmd = line.slice(1).trim();
      if ((cmd.startsWith('"') && cmd.endsWith('"') && cmd.length > 1) || (cmd.startsWith("'") && cmd.endsWith("'") && cmd.length > 1)) {
        const q = cmd[0];
        cmd = cmd.slice(1, -1);
        cmd = q === '"' ? cmd.replace(/\\"/g, '"').replace(/\\\\/g, '\\') : cmd.replace(/''/g, "'");
      } else cmd = cmd.replace(/\s+#.*$/, '');
      if (!cmd) continue;
      if (cmd === '|' || cmd === '>' || cmd === '|-') {
        errors.push({ id: 'Blok teks multi-baris (| atau >) belum didukung di tasks. Tulis satu perintah per baris.', en: 'Multi-line blocks (| or >) are not supported in tasks. Write one command per line.' });
        continue;
      }
      if (cmd.length > 2000 || cmd.includes('\0')) {
        errors.push({ id: 'Ada perintah yang terlalu panjang atau tidak valid.', en: 'A command is too long or invalid.' });
        continue;
      }
      tasks.push(cmd);
    } else if (inDeployment && inTasks && indent <= 2 && !line.startsWith('-')) {
      inTasks = false;
    }
  }
  if (!found) errors.push({ id: 'Bagian "deployment: tasks:" tidak ditemukan di file.', en: 'The "deployment: tasks:" section was not found in the file.' });
  if (tasks.length > 100) {
    errors.push({ id: 'Maksimal 100 perintah per deployment.', en: 'At most 100 tasks per deployment.' });
    tasks.length = 100;
  }
  return { tasks, errors };
}

export async function readDeployConfig(account: AccountRow, repo: RepoRow) {
  const dir = await repoAbs(account, repo);
  for (const f of DEPLOY_FILES) {
    const p = `${dir}/${f}`;
    const st = await sys.stat(p);
    if (!st || !st.isFile()) continue;
    try {
      await resolveInHome(account, path.posix.join(repo.path, f));
    } catch {
      continue; // symlink out of the home
    }
    if (st.size > 64 * 1024) return { file: f, tasks: [], errors: [{ id: 'File konfigurasi terlalu besar.', en: 'The configuration file is too large.' }] as Msg[], valid: false };
    const parsed = parseDeployConfig((await readUserFile(account, p, 64 * 1024)) ?? '');
    return { file: f, tasks: parsed.tasks, errors: parsed.errors, valid: parsed.errors.length === 0 };
  }
  return { file: null as string | null, tasks: [] as string[], errors: [] as Msg[], valid: true };
}

// ------------------------------------------------------------------ keys
function fingerprintOf(pub: string): string {
  const b64 = pub.trim().split(/\s+/)[1] ?? '';
  return `SHA256:${createHash('sha256').update(Buffer.from(b64, 'base64')).digest('base64').replace(/=+$/, '')}`;
}

function nodeKeypair(comment: string) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const raw = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32);
  const str = (b: Buffer) => Buffer.concat([Buffer.from([(b.length >>> 24) & 255, (b.length >>> 16) & 255, (b.length >>> 8) & 255, b.length & 255]), b]);
  const blob = Buffer.concat([str(Buffer.from('ssh-ed25519')), str(raw)]);
  return { pub: `ssh-ed25519 ${blob.toString('base64')} ${comment}\n`, priv: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() };
}

export async function createKey(account: AccountRow, name: string): Promise<KeyRow> {
  const comment = `krevia-${account.username}-${name.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 30)}`;
  const keyPath = `${keyDir(account)}/kp_${randomAlnum(10)}`;
  // ssh-keygen -f replaces an existing file. Only a fresh kp_* name, never id_rsa / authorized_keys / /root/.ssh.
  assertNotPlatformSsh(keyPath);
  assertNotPlatformSsh(`${keyPath}.pub`);
  if (!/^kp_[a-z0-9]+$/.test(path.posix.basename(keyPath))) throw new Error(`Refusing to generate an SSH key at ${keyPath}`);
  await mkdirUser(account, keyDir(account), 0o700);
  let pub = '';
  if (sys.isLinux) {
    await asUser(account, 'ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', comment, '-f', keyPath]);
    pub = (await readUserFile(account, `${keyPath}.pub`, 4096)) ?? '';
  } else {
    let ok = false;
    try {
      const r = await sys.runLocal('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', comment, '-f', sys.path(keyPath)], { accountId: account.id, allowFail: true, timeoutMs: 20_000 });
      ok = r.code === 0;
    } catch {
      ok = false;
    }
    if (ok) pub = (await sys.readFile(`${keyPath}.pub`)) ?? '';
    if (!pub) {
      const k = nodeKeypair(comment);
      await sys.writeFile(keyPath, k.priv, { mode: 0o600 });
      await sys.writeFile(`${keyPath}.pub`, k.pub, { mode: 0o644 });
      pub = k.pub;
    }
  }
  if (!/^ssh-ed25519 [A-Za-z0-9+/=]+( [^\n]*)?\n?$/.test(pub)) throw httpError.server({ id: 'Gagal membuat kunci SSH.', en: 'Failed to generate the SSH key.' });
  const id = insert('devtools_keys', { account_id: account.id, name, public_key: pub.trim(), fingerprint: fingerprintOf(pub), key_path: keyPath });
  return get<KeyRow>('SELECT * FROM devtools_keys WHERE id = ?', id)!;
}

export async function removeKey(account: AccountRow, key: KeyRow) {
  for (const p of [key.key_path, `${key.key_path}.pub`]) {
    assertNotPlatformSsh(p);
    const base = path.posix.basename(p).replace(/\.pub$/, '');
    if (!base.startsWith('kp_')) throw new Error(`Refusing to delete SSH file ${p}`);
    await removeInHome(account, p);
  }
  run('UPDATE devtools_repos SET key_id = NULL, updated_at = ? WHERE key_id = ?', sqlDate(), key.id);
  run('DELETE FROM devtools_keys WHERE id = ?', key.id);
}

export function presentKey(k: KeyRow) {
  return { id: k.id, name: k.name, public_key: k.public_key, fingerprint: k.fingerprint, created_at: k.created_at, used_by: all<{ id: number; name: string }>('SELECT id, name FROM devtools_repos WHERE key_id = ?', k.id) };
}

export function getKey(account: AccountRow, id: number | string): KeyRow {
  const k = get<KeyRow>('SELECT * FROM devtools_keys WHERE id = ? AND account_id = ?', Number(id), account.id);
  if (!k) throw httpError.notFound({ id: 'Kunci SSH tidak ditemukan.', en: 'SSH key not found.' });
  return k;
}

// ------------------------------------------------------------------ repositories
export function getRepo(account: AccountRow, id: number | string): RepoRow {
  const r = get<RepoRow>('SELECT * FROM devtools_repos WHERE id = ? AND account_id = ?', Number(id), account.id);
  if (!r) throw httpError.notFound({ id: 'Repositori tidak ditemukan.', en: 'Repository not found.' });
  return r;
}

export function webhookBase(): { local: string; pub: string } {
  const s = settings();
  const host = getSetting<{ hostname?: string }>('server', {}).hostname || 'localhost';
  return { local: (s.hook_local_url || `http://127.0.0.1:${config.port}`).replace(/\/+$/, ''), pub: (s.hook_public_url || `https://${host}:${config.port}`).replace(/\/+$/, '') };
}

export function presentRepo(r: RepoRow, account?: AccountRow) {
  const key = r.key_id ? get<KeyRow>('SELECT id, name FROM devtools_keys WHERE id = ?', r.key_id) : undefined;
  const host = getSetting<{ hostname?: string }>('server', {}).hostname || 'localhost';
  return {
    id: r.id,
    name: r.name,
    path: r.path,
    remote_url: r.remote_url,
    branch: r.branch,
    key_id: r.key_id,
    key_name: key?.name ?? null,
    auto_deploy: !!r.auto_deploy,
    status: r.status,
    error: r.error ? json<Msg | string>(r.error, r.error) : null,
    head_sha: r.head_sha,
    head_short: r.head_sha ? r.head_sha.slice(0, 7) : null,
    head_subject: r.head_subject,
    last_deploy_at: r.last_deploy_at,
    last_deploy_status: r.last_deploy_status,
    push_url: account && !r.remote_url ? `ssh://${account.username}@${host}${account.home_dir}/${r.path}` : null,
    created_at: r.created_at,
    updated_at: r.updated_at,
  };
}

function setRepoError(repoId: number, err: unknown) {
  const msg = (err as any)?.msg ?? (err as any)?.payload ?? null;
  const text = msg && typeof msg === 'object' ? JSON.stringify(msg) : String((err as any)?.message ?? err).slice(0, 500);
  update('devtools_repos', repoId, { status: 'error', error: text, updated_at: sqlDate() });
}

const SAMPLE_CONFIG = (user: string, name: string) =>
  `---\ndeployment:\n  tasks:\n    - export DEPLOYPATH=/home/${user}/public_html/${name}\n    - mkdir -p $DEPLOYPATH\n    - /bin/cp -R * $DEPLOYPATH\n`;

/** Create an empty repository on the server (also accepts pushes over SSH: updateInstead). */
export async function initRepo(account: AccountRow, repo: RepoRow) {
  const dir = await repoAbs(account, repo);
  await mkdirUser(account, dir);
  const r = await runGit(account, dir, ['init', '-b', repo.branch], { allowFail: true });
  if (r.code !== 0) throw gitFailure(r.stderr);
  await runGit(account, dir, ['config', 'receive.denyCurrentBranch', 'updateInstead'], { allowFail: true });
  update('devtools_repos', repo.id, { status: 'ready', error: null, updated_at: sqlDate() });
}

export async function cloneRepo(account: AccountRow, repo: RepoRow, log: Log) {
  const key = repo.key_id ? get<KeyRow>('SELECT * FROM devtools_keys WHERE id = ?', repo.key_id) : null;
  const dir = await repoAbs(account, repo);
  const existed = await sys.exists(dir);
  try {
    log(`Meng-clone ${repo.remote_url} (branch ${repo.branch}) …`);
    if (sys.isSim) {
      // No network access in sim mode: build a believable local repository instead.
      await mkdirUser(account, dir);
      await runGit(account, dir, ['init', '-b', repo.branch]);
      await writeUserFile(account, `${dir}/README.md`, `# ${repo.name}\n\nRepositori ini disimulasikan dari ${repo.remote_url}.\n`);
      await writeUserFile(account, `${dir}/index.html`, `<!doctype html>\n<meta charset="utf-8"><title>${repo.name}</title>\n<h1>${repo.name}</h1>\n<p>Dideploy oleh Krevia Panel.</p>\n`);
      await writeUserFile(account, `${dir}/.kpanel.yml`, SAMPLE_CONFIG(account.username, repo.name));
      await runGit(account, dir, ['add', '-A']);
      await runGit(account, dir, ['commit', '-m', 'Commit awal (simulasi clone)']);
      await runGit(account, dir, ['remote', 'add', 'origin', repo.remote_url!]);
    } else {
      await mkdirUser(account, path.posix.dirname(dir));
      const r = await runGit(account, path.posix.dirname(dir), ['clone', '--origin', 'origin', '--branch', repo.branch, '--', repo.remote_url!, path.posix.basename(dir)], { key, allowFail: true });
      if (r.code !== 0) throw gitFailure(r.stderr, 'clone');
    }
    const head = await refreshHead(account, repo);
    update('devtools_repos', repo.id, { status: 'ready', error: null, updated_at: sqlDate() });
    log(`Selesai. Commit terakhir: ${head ? `${head.short} ${head.subject}` : '(kosong)'}`);
  } catch (err) {
    if (!existed) await removeInHome(account, dir, { recursive: true });
    setRepoError(repo.id, err);
    throw err;
  }
}

let simPullCounter = 0;
/** git fetch + fast-forward. Returns the SHAs before/after. */
export async function pullRepo(account: AccountRow, repo: RepoRow, log: Log): Promise<{ from: string | null; to: string | null; changed: boolean }> {
  if (!repo.remote_url) throw bad('Repositori ini tidak punya remote untuk diperbarui (dibuat langsung di server).', 'This repository has no remote to update from (it was created on the server).');
  if (!(await repoExists(account, repo))) throw httpError.conflict({ id: 'Folder repositori tidak ditemukan di server.', en: 'The repository folder was not found on the server.' });
  const key = repo.key_id ? get<KeyRow>('SELECT * FROM devtools_keys WHERE id = ?', repo.key_id) : null;
  const dir = await repoAbs(account, repo);
  if ((await dirtyCount(account, repo, true)) > 0) throw gitFailure('local changes would be overwritten');
  const from = (await headCommit(account, repo))?.sha ?? null;
  log(`Memperbarui dari remote origin/${repo.branch} …`);
  if ((await currentBranch(account, repo)) !== repo.branch) {
    const sw = await runGit(account, dir, ['switch', repo.branch], { allowFail: true });
    if (sw.code !== 0) throw gitFailure(sw.stderr);
  }
  if (sys.isSim) {
    simPullCounter += 1;
    const file = `${dir}/CHANGELOG.md`;
    const prev = (await sys.readFile(file)) ?? '# Catatan perubahan\n';
    await writeUserFile(account, file, `${prev}\n- Pembaruan simulasi #${Date.now().toString(36)}${simPullCounter}\n`);
    await runGit(account, dir, ['add', 'CHANGELOG.md']);
    await runGit(account, dir, ['commit', '-m', `Pembaruan dari origin (simulasi) #${simPullCounter}`]);
  } else {
    const f = await runGit(account, dir, ['fetch', '--prune', 'origin', repo.branch], { key, allowFail: true });
    if (f.code !== 0) throw gitFailure(f.stderr, 'pull');
    const mg = await runGit(account, dir, ['merge', '--ff-only', 'FETCH_HEAD'], { allowFail: true });
    if (mg.code !== 0) throw gitFailure(`${mg.stderr}\n${mg.stdout}`, 'pull');
  }
  const head = await refreshHead(account, repo);
  const to = head?.sha ?? null;
  log(from === to ? 'Sudah yang terbaru.' : `Diperbarui ke ${head?.short} — ${head?.subject}`);
  return { from, to, changed: from !== to };
}

export async function checkoutBranch(account: AccountRow, repo: RepoRow, branch: string) {
  cleanBranch(branch);
  const dir = await repoAbs(account, repo);
  const r = await runGit(account, dir, ['switch', branch], { allowFail: true });
  if (r.code !== 0) {
    if (/invalid reference|unknown|not a commit|did not match/i.test(r.stderr)) throw httpError.notFound({ id: `Branch "${branch}" tidak ditemukan.`, en: `Branch "${branch}" was not found.` });
    throw gitFailure(r.stderr);
  }
  update('devtools_repos', repo.id, { branch, updated_at: sqlDate() });
  await refreshHead(account, repo);
}

export async function removeRepo(account: AccountRow, repo: RepoRow, deleteFiles: boolean) {
  if (deleteFiles) {
    const dir = await repoAbs(account, repo);
    if (dir !== account.home_dir) await removeInHome(account, dir, { recursive: true });
  } else {
    await disableHook(account, repo).catch(() => {});
  }
  run('DELETE FROM devtools_repos WHERE id = ?', repo.id);
}

// ------------------------------------------------------------------ push-to-deploy hook
export async function enableHook(account: AccountRow, repo: RepoRow): Promise<{ token: string; url: string }> {
  const token = randomToken(24);
  update('devtools_repos', repo.id, { auto_deploy: 1, hook_token_hash: sha256(token), updated_at: sqlDate() });
  const dir = await repoAbs(account, repo);
  if (await sys.exists(`${dir}/.git`)) {
    const script = `#!/bin/sh\n# Dibuat oleh Krevia Panel — memicu deployment otomatis setelah push. / Generated by Krevia Panel — triggers deployment after a push.\ncurl -fsS -m 15 -X POST ${shq(`${webhookBase().local}/api/hooks/devtools/git/${token}`)} >/dev/null 2>&1 || true\n`;
    await writeUserFile(account, hookFile(dir), script, 0o755);
  }
  return { token, url: `${webhookBase().pub}/api/hooks/devtools/git/${token}` };
}

export async function disableHook(account: AccountRow, repo: RepoRow) {
  update('devtools_repos', repo.id, { auto_deploy: 0, hook_token_hash: null, updated_at: sqlDate() });
  const dir = await repoAbs(account, repo);
  const file = hookFile(dir);
  const content = await readUserFile(account, file, 64 * 1024);
  if (content?.includes('Krevia Panel')) await removeInHome(account, file);
}

// ------------------------------------------------------------------ deployments
const deployBusy = new Set<number>();
export const isDeploying = (repoId: number) => deployBusy.has(repoId) || scalar('SELECT COUNT(*) FROM devtools_deployments WHERE repo_id = ? AND status = ?', repoId, 'running') > 0;

export function presentDeployment(d: DeploymentRow, withLog = false) {
  return {
    id: d.id,
    repo_id: d.repo_id,
    trigger: d.trigger,
    status: d.status,
    from_sha: d.from_sha,
    to_sha: d.to_sha,
    branch: d.branch,
    commit_subject: d.commit_subject,
    tasks_run: d.tasks_run,
    started_at: d.started_at,
    finished_at: d.finished_at,
    ...(withLog ? { log: d.log } : {}),
  };
}

export async function deployRepo(
  account: AccountRow,
  repo: RepoRow,
  opts: { trigger: string; userId?: number | null; pull?: boolean },
  jobLog: Log = () => {},
): Promise<DeploymentRow> {
  if (deployBusy.has(repo.id)) throw httpError.conflict({ id: 'Deployment untuk repositori ini sedang berjalan.', en: 'A deployment for this repository is already running.' });
  deployBusy.add(repo.id);
  const lines: string[] = [];
  const depId = insert('devtools_deployments', { repo_id: repo.id, account_id: account.id, trigger: opts.trigger, status: 'running', branch: repo.branch, user_id: opts.userId ?? null });
  const log: Log = (l) => {
    lines.push(l);
    jobLog(l);
  };
  const flush = (extra: Record<string, unknown> = {}) => update('devtools_deployments', depId, { log: truncate(lines.join('\n'), 120_000), ...extra } as any);
  let tasksRun = 0;
  try {
    if (!(await repoExists(account, repo))) throw httpError.conflict({ id: 'Folder repositori tidak ditemukan di server.', en: 'The repository folder was not found on the server.' });
    const fromSha = (await headCommit(account, repo))?.sha ?? null;
    update('devtools_deployments', depId, { from_sha: fromSha });
    if (opts.pull) await pullRepo(account, repo, log);
    if ((await dirtyCount(account, repo, true)) > 0) {
      throw httpError.conflict({ id: 'Ada perubahan yang belum di-commit di repositori ini. Commit atau buang perubahan itu sebelum deploy.', en: 'This repository has uncommitted changes. Commit or discard them before deploying.' });
    }
    const head = await refreshHead(account, repo);
    update('devtools_deployments', depId, { to_sha: head?.sha ?? null, commit_subject: head?.subject ?? null });
    if (!head) throw httpError.conflict({ id: 'Repositori masih kosong — belum ada commit untuk dideploy.', en: 'The repository is empty — there is no commit to deploy yet.' });
    log(`Deploy commit ${head.short} (${repo.branch}): ${head.subject}`);
    const cfg = await readDeployConfig(account, repo);
    if (!cfg.file) {
      log('File .kpanel.yml / .cpanel.yml tidak ditemukan — tidak ada tugas deployment yang dijalankan.');
    } else if (!cfg.valid) {
      throw httpError.conflict({ id: `${cfg.file} tidak valid: ${cfg.errors.map((e) => (typeof e === 'string' ? e : e.id)).join(' ')}`, en: `${cfg.file} is not valid: ${cfg.errors.map((e) => (typeof e === 'string' ? e : e.en)).join(' ')}` });
    } else if (!cfg.tasks.length) {
      log(`${cfg.file} tidak berisi tugas.`);
    } else {
      log(`Menjalankan ${cfg.tasks.length} tugas dari ${cfg.file} …`);
      tasksRun = await runTasks(account, repo, cfg.tasks, head, log);
    }
    log('Deployment selesai.');
    flush({ status: 'success', tasks_run: tasksRun, finished_at: sqlDate() });
    update('devtools_repos', repo.id, { last_deploy_at: sqlDate(), last_deploy_status: 'success', updated_at: sqlDate() });
  } catch (err: any) {
    const text = err?.msg ? (typeof err.msg === 'string' ? err.msg : err.msg.id) : String(err?.message ?? err);
    log(`GAGAL: ${text}`);
    flush({ status: 'failed', tasks_run: tasksRun, finished_at: sqlDate() });
    update('devtools_repos', repo.id, { last_deploy_at: sqlDate(), last_deploy_status: 'failed', updated_at: sqlDate() });
    if (opts.trigger !== 'manual') {
      notify(account.owner_id, { level: 'danger', title: `Deployment ${repo.name} gagal`, body: text.slice(0, 300), link: `/hosting/${account.id}/git` });
    }
    auditSystem('devtools.git.deploy_failed', { accountId: account.id, target: repo.name, details: { trigger: opts.trigger } });
    flush();
    throw err;
  } finally {
    deployBusy.delete(repo.id);
  }
  return get<DeploymentRow>('SELECT * FROM devtools_deployments WHERE id = ?', depId)!;
}

async function runTasks(account: AccountRow, repo: RepoRow, tasks: string[], head: CommitInfo, log: Log): Promise<number> {
  const dir = await repoAbs(account, repo);
  if (sys.isLinux) {
    const script = tasks.join('\n');
    const r = await asUser(account, '/bin/bash', ['--noprofile', '--norc', '-e', '-o', 'pipefail', '-c', script], {
      cwd: dir,
      env: { KP_REPO: repo.name, KP_BRANCH: repo.branch, KP_COMMIT: head.sha },
      timeoutMs: settings().deploy_timeout_minutes * 60_000,
      allowFail: true,
    });
    for (const l of tailLines(`${r.stdout}\n${r.stderr}`, 300)) if (l.trim()) log(l);
    if (r.code !== 0) throw httpError.conflict({ id: `Tugas deployment gagal (kode ${r.code}). Lihat log di atas.`, en: `A deployment task failed (exit code ${r.code}). See the log above.` });
    return tasks.length;
  }
  // sim: emulated, sandbox-confined shell
  const shell = new SimShell({ account });
  shell.cwd = dir;
  let n = 0;
  for (const task of tasks) {
    log(`$ ${task}`);
    const res = await shell.run(task.replace(/^\/(?:usr\/)?bin\//, ''));
    if (res.out.trim()) log(res.out.trimEnd());
    if (res.code === 127) {
      log('[simulasi] perintah ini tidak didukung di mode simulasi dan dilewati.');
      continue;
    }
    n += 1;
    if (res.code !== 0) throw httpError.conflict({ id: `Tugas deployment gagal (kode ${res.code}): ${task}`, en: `A deployment task failed (exit code ${res.code}): ${task}` });
  }
  return n;
}

export function pruneDeployments(keep = 50) {
  run(`DELETE FROM devtools_deployments WHERE status != 'running' AND id NOT IN (SELECT id FROM (SELECT id, ROW_NUMBER() OVER (PARTITION BY repo_id ORDER BY id DESC) rn FROM devtools_deployments) WHERE rn <= ?)`, keep);
}
