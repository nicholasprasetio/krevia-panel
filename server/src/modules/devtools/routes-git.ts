/** devtools — HTTP routes of Git version control (repos, deploy keys, deployments, push-to-deploy webhook). */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit, auditSystem } from '../../core/audit.ts';
import { loadAccount } from '../../core/auth.ts';
import { all, get, insert, paginate, run, scalar, update } from '../../core/db.ts';
import { httpError, likeTerm, listQuery, parse } from '../../core/http.ts';
import { enqueue } from '../../core/jobs.ts';
import { sys } from '../../core/system.ts';
import type { AccountRow } from '../../core/types.ts';
import { sha256, sqlDate } from '../../core/util.ts';
import {
  checkoutBranch, createKey, currentBranch, deployRepo, dirtyCount, disableHook, enableHook, getKey, getRepo, headCommit, initRepo, isDeploying,
  listBranches, listCommits, presentDeployment, presentKey, presentRepo, readDeployConfig, removeKey, removeRepo, repoAbs, webhookBase,
  type DeploymentRow, type KeyRow, type RepoRow,
} from './git.ts';
import { assertPublicGitHost, bad, cleanBranch, cleanRel, parseGitUrl, resolveInHome } from './common.ts';
import { accountHasFeature } from '../../core/features.ts';
import { flag, intQuery, jobBody, pid } from './routes-util.ts';

const FEATURE = 'git';
const MAX_REPOS = 25;
const MAX_KEYS = 20;

const repoName = z
  .string()
  .trim()
  .min(1, { message: 'Nama repositori wajib diisi. / The repository name is required.' })
  .max(60)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, { message: 'Nama hanya boleh huruf, angka, titik, garis bawah dan strip. / Only letters, digits, dot, underscore and dash.' });

const createSchema = z.object({
  name: repoName,
  mode: z.enum(['create', 'clone']),
  path: z.string().trim().max(300).optional(),
  remote_url: z.string().trim().max(500).optional(),
  branch: z.string().trim().max(100).default('main'),
  key_id: z.coerce.number().int().positive().nullish(),
});

const patchSchema = z.object({
  name: repoName.optional(),
  branch: z.string().trim().max(100).optional(),
  key_id: z.coerce.number().int().positive().nullable().optional(),
});

async function assertFolderFree(account: AccountRow, rel: string, mode: 'create' | 'clone') {
  const abs = await resolveInHome(account, rel);
  const st = await sys.stat(abs);
  if (!st) return;
  if (!st.isDirectory()) throw bad('Jalur yang dipilih adalah sebuah file.', 'The chosen path is a file.');
  if (await sys.exists(`${abs}/.git`)) throw httpError.conflict({ id: 'Folder ini sudah berisi repositori Git.', en: 'This folder already contains a Git repository.' });
  if (mode === 'clone' && (await sys.readDir(abs)).length) throw httpError.conflict({ id: 'Folder tujuan sudah ada dan tidak kosong. Pilih folder lain.', en: 'The destination folder already exists and is not empty. Pick another folder.' });
}

export function registerGitRoutes(app: FastifyInstance) {
  const base = '/accounts/:accountId/git';

  // ------------------------------------------------------------ keys
  app.get(`${base}/keys`, async (req) => {
    const account = loadAccount(req, (req.params as any).accountId, { feature: FEATURE });
    return { items: all<KeyRow>('SELECT * FROM devtools_keys WHERE account_id = ? ORDER BY name COLLATE NOCASE', account.id).map(presentKey) };
  });

  app.post(`${base}/keys`, async (req, reply) => {
    const account = loadAccount(req, (req.params as any).accountId, { feature: FEATURE, write: true });
    const body = parse(z.object({ name: repoName }), req.body, req);
    if (scalar('SELECT COUNT(*) FROM devtools_keys WHERE account_id = ?', account.id) >= MAX_KEYS) throw httpError.limit({ id: `Maksimal ${MAX_KEYS} kunci SSH per akun.`, en: `At most ${MAX_KEYS} SSH keys per account.` });
    if (get('SELECT id FROM devtools_keys WHERE account_id = ? AND name = ? COLLATE NOCASE', account.id, body.name)) {
      throw httpError.conflict({ id: `Kunci bernama "${body.name}" sudah ada.`, en: `A key named "${body.name}" already exists.` });
    }
    const key = await createKey(account, body.name);
    audit(req, 'devtools.git.key_create', { accountId: account.id, target: key.name, details: { fingerprint: key.fingerprint } });
    reply.code(201);
    return presentKey(key);
  });

  app.delete(`${base}/keys/:id`, async (req) => {
    const account = loadAccount(req, (req.params as any).accountId, { feature: FEATURE, write: true });
    const key = getKey(account, pid(req));
    const used = all<{ name: string }>('SELECT name FROM devtools_repos WHERE key_id = ?', key.id);
    if (used.length && !flag((req.query as any)?.force)) {
      throw httpError.conflict({ id: `Kunci ini dipakai repositori: ${used.map((u) => u.name).join(', ')}. Hapus dengan force=1 jika yakin.`, en: `This key is used by: ${used.map((u) => u.name).join(', ')}. Delete with force=1 if you are sure.` });
    }
    await removeKey(account, key);
    audit(req, 'devtools.git.key_delete', { accountId: account.id, target: key.name });
    return { ok: true };
  });

  // ------------------------------------------------------------ repos
  app.get(`${base}/repos`, async (req) => {
    const account = loadAccount(req, (req.params as any).accountId, { feature: FEATURE });
    const q = listQuery(req);
    const where = ['account_id = ?'];
    const params: (string | number)[] = [account.id];
    if (q.search) {
      where.push(`(name LIKE ? ESCAPE '\\' OR path LIKE ? ESCAPE '\\' OR remote_url LIKE ? ESCAPE '\\')`);
      params.push(likeTerm(q.search), likeTerm(q.search), likeTerm(q.search));
    }
    if (q.status && ['cloning', 'ready', 'error'].includes(q.status)) {
      where.push('status = ?');
      params.push(q.status);
    }
    const page = paginate<RepoRow>(`SELECT * FROM devtools_repos WHERE ${where.join(' AND ')}`, params, { page: q.page, perPage: q.perPage, orderBy: 'name COLLATE NOCASE ASC' });
    return { ...page, items: page.items.map((r) => ({ ...presentRepo(r, account), deploying: isDeploying(r.id) })) };
  });

  app.post(`${base}/repos`, async (req, reply) => {
    const account = loadAccount(req, (req.params as any).accountId, { feature: FEATURE, write: true });
    const body = parse(createSchema, req.body, req);
    if (scalar('SELECT COUNT(*) FROM devtools_repos WHERE account_id = ?', account.id) >= MAX_REPOS) throw httpError.limit({ id: `Maksimal ${MAX_REPOS} repositori per akun.`, en: `At most ${MAX_REPOS} repositories per account.` });
    const branch = cleanBranch(body.branch);
    const rel = cleanRel(body.path || `repositories/${body.name}`);
    if (get('SELECT id FROM devtools_repos WHERE account_id = ? AND name = ? COLLATE NOCASE', account.id, body.name)) {
      throw httpError.conflict({ id: `Repositori bernama "${body.name}" sudah ada.`, en: `A repository named "${body.name}" already exists.` });
    }
    const clash = get<{ name: string }>('SELECT name FROM devtools_repos WHERE account_id = ? AND (path = ? OR ? LIKE path || \'/%\' OR path LIKE ? || \'/%\')', account.id, rel, rel, rel);
    if (clash) throw httpError.conflict({ id: `Folder ini bertabrakan dengan repositori "${clash.name}".`, en: `This folder overlaps with the repository "${clash.name}".` });
    let remote: string | null = null;
    let keyId: number | null = null;
    if (body.mode === 'clone') {
      if (!body.remote_url) throw bad('URL repositori wajib diisi untuk clone.', 'The repository URL is required to clone.');
      const parsed = parseGitUrl(body.remote_url);
      await assertPublicGitHost(parsed.host);
      remote = parsed.url;
      if (body.key_id) keyId = getKey(account, body.key_id).id;
      if (parsed.kind === 'ssh' && !keyId) throw bad('URL SSH membutuhkan deploy key. Buat kunci dulu lalu tambahkan ke repositori Anda.', 'An SSH URL needs a deploy key. Create a key first and add it to your repository.');
    } else if (body.remote_url) {
      throw bad('URL repositori hanya dipakai saat clone.', 'A repository URL is only used when cloning.');
    }
    await assertFolderFree(account, rel, body.mode);
    const id = insert('devtools_repos', { account_id: account.id, name: body.name, path: rel, remote_url: remote, branch, key_id: keyId, status: body.mode === 'clone' ? 'cloning' : 'ready' });
    let repo = getRepo(account, id);
    if (body.mode === 'create') {
      try {
        await initRepo(account, repo);
      } catch (err) {
        run('DELETE FROM devtools_repos WHERE id = ?', id);
        throw err;
      }
      audit(req, 'devtools.git.repo_create', { accountId: account.id, target: body.name, details: { path: rel } });
      reply.code(201);
      repo = getRepo(account, id);
      return presentRepo(repo, account);
    }
    const jobId = enqueue('devtools.git.clone', { accountId: account.id, repoId: id }, { title: `Clone ${body.name}`, accountId: account.id, userId: req.user!.id });
    audit(req, 'devtools.git.repo_clone', { accountId: account.id, target: body.name, details: { path: rel, remote } });
    reply.code(202);
    return { repo: presentRepo(repo, account), job: jobBody(jobId) };
  });

  app.get(`${base}/repos/:id`, async (req) => {
    const account = loadAccount(req, (req.params as any).accountId, { feature: FEATURE });
    const repo = getRepo(account, pid(req));
    const out: Record<string, unknown> = { ...presentRepo(repo, account), deploying: isDeploying(repo.id) };
    if (repo.status === 'ready') {
      const dir = await repoAbs(account, repo);
      if (await sys.exists(`${dir}/.git`)) {
        const cfg = await readDeployConfig(account, repo);
        Object.assign(out, {
          current_branch: await currentBranch(account, repo),
          branches: await listBranches(account, repo),
          dirty_files: await dirtyCount(account, repo),
          commits: await listCommits(account, repo, 10),
          deploy_config: { file: cfg.file, valid: cfg.valid, tasks: cfg.tasks, errors: cfg.errors },
          hook: { enabled: !!repo.auto_deploy, url_template: `${webhookBase().pub}/api/hooks/devtools/git/<token>` },
          missing: false,
        });
      } else {
        out.missing = true;
      }
    }
    return out;
  });

  app.patch(`${base}/repos/:id`, async (req) => {
    const account = loadAccount(req, (req.params as any).accountId, { feature: FEATURE, write: true });
    let repo = getRepo(account, pid(req));
    const body = parse(patchSchema, req.body, req);
    if (body.name && body.name !== repo.name) {
      if (get('SELECT id FROM devtools_repos WHERE account_id = ? AND name = ? COLLATE NOCASE AND id != ?', account.id, body.name, repo.id)) {
        throw httpError.conflict({ id: `Repositori bernama "${body.name}" sudah ada.`, en: `A repository named "${body.name}" already exists.` });
      }
      update('devtools_repos', repo.id, { name: body.name, updated_at: sqlDate() });
    }
    if (body.key_id !== undefined) {
      if (body.key_id !== null) getKey(account, body.key_id);
      update('devtools_repos', repo.id, { key_id: body.key_id, updated_at: sqlDate() });
    }
    if (body.branch && body.branch !== repo.branch) {
      if (repo.status !== 'ready') throw httpError.conflict({ id: 'Repositori belum siap.', en: 'The repository is not ready yet.' });
      if (isDeploying(repo.id)) throw httpError.conflict({ id: 'Tunggu deployment yang sedang berjalan selesai.', en: 'Wait for the running deployment to finish.' });
      const dirty = await dirtyCount(account, repo, true);
      if (dirty > 0) throw httpError.conflict({ id: 'Ada perubahan yang belum di-commit. Commit atau buang perubahan itu sebelum pindah branch.', en: 'There are uncommitted changes. Commit or discard them before switching branches.' });
      await checkoutBranch(account, repo, body.branch);
    }
    repo = getRepo(account, repo.id);
    audit(req, 'devtools.git.repo_update', { accountId: account.id, target: repo.name, details: { fields: Object.keys(body) } });
    return presentRepo(repo, account);
  });

  app.delete(`${base}/repos/:id`, async (req) => {
    const account = loadAccount(req, (req.params as any).accountId, { feature: FEATURE, write: true });
    const repo = getRepo(account, pid(req));
    if (isDeploying(repo.id)) throw httpError.conflict({ id: 'Deployment sedang berjalan. Tunggu sampai selesai.', en: 'A deployment is running. Wait until it finishes.' });
    const deleteFiles = flag((req.query as any)?.delete_files);
    await removeRepo(account, repo, deleteFiles);
    audit(req, 'devtools.git.repo_delete', { accountId: account.id, target: repo.name, details: { delete_files: deleteFiles } });
    return { ok: true };
  });

  function readyRepo(account: AccountRow, id: number): RepoRow {
    const repo = getRepo(account, id);
    if (repo.status === 'cloning') throw httpError.conflict({ id: 'Repositori masih di-clone. Tunggu sampai selesai.', en: 'The repository is still being cloned. Wait until it finishes.' });
    if (repo.status === 'error') throw httpError.conflict({ id: 'Repositori dalam keadaan galat. Hapus lalu buat ulang.', en: 'The repository is in an error state. Delete it and create it again.' });
    return repo;
  }

  app.post(`${base}/repos/:id/pull`, async (req, reply) => {
    const account = loadAccount(req, (req.params as any).accountId, { feature: FEATURE, write: true });
    const repo = readyRepo(account, pid(req));
    if (!repo.remote_url) throw bad('Repositori ini tidak punya remote. Dorong (push) perubahan ke server lewat SSH.', 'This repository has no remote. Push your changes to the server over SSH.');
    if (isDeploying(repo.id)) throw httpError.conflict({ id: 'Deployment sedang berjalan.', en: 'A deployment is running.' });
    const jobId = enqueue('devtools.git.pull', { accountId: account.id, repoId: repo.id }, { title: `Pull ${repo.name}`, accountId: account.id, userId: req.user!.id });
    audit(req, 'devtools.git.pull', { accountId: account.id, target: repo.name });
    reply.code(202);
    return { job: jobBody(jobId) };
  });

  app.post(`${base}/repos/:id/deploy`, async (req, reply) => {
    const account = loadAccount(req, (req.params as any).accountId, { feature: FEATURE, write: true });
    const repo = readyRepo(account, pid(req));
    const body = parse(z.object({ pull: z.boolean().optional() }), req.body ?? {}, req);
    if (isDeploying(repo.id)) throw httpError.conflict({ id: 'Deployment untuk repositori ini sedang berjalan.', en: 'A deployment for this repository is already running.' });
    const pull = body.pull ?? !!repo.remote_url;
    if (pull && !repo.remote_url) throw bad('Repositori ini tidak punya remote untuk di-pull.', 'This repository has no remote to pull from.');
    const jobId = enqueue('devtools.git.deploy', { accountId: account.id, repoId: repo.id, pull, trigger: 'manual', userId: req.user!.id }, { title: `Deploy ${repo.name}`, accountId: account.id, userId: req.user!.id });
    audit(req, 'devtools.git.deploy', { accountId: account.id, target: repo.name, details: { pull } });
    reply.code(202);
    return { job: jobBody(jobId) };
  });

  app.get(`${base}/repos/:id/commits`, async (req) => {
    const account = loadAccount(req, (req.params as any).accountId, { feature: FEATURE });
    const repo = getRepo(account, pid(req));
    const limit = intQuery((req.query as any)?.limit, 20, 1, 100);
    return { items: repo.status === 'ready' ? await listCommits(account, repo, limit) : [], head: repo.status === 'ready' ? await headCommit(account, repo) : null };
  });

  app.get(`${base}/repos/:id/config`, async (req) => {
    const account = loadAccount(req, (req.params as any).accountId, { feature: FEATURE });
    const repo = getRepo(account, pid(req));
    const cfg = await readDeployConfig(account, repo);
    return { file: cfg.file, valid: cfg.valid, tasks: cfg.tasks, errors: cfg.errors };
  });

  app.get(`${base}/repos/:id/deployments`, async (req) => {
    const account = loadAccount(req, (req.params as any).accountId, { feature: FEATURE });
    const repo = getRepo(account, pid(req));
    const q = listQuery(req);
    const page = paginate<DeploymentRow>('SELECT * FROM devtools_deployments WHERE repo_id = ?', [repo.id], { page: q.page, perPage: q.perPage, orderBy: 'id DESC' });
    return { ...page, items: page.items.map((d) => presentDeployment(d)) };
  });

  app.get(`${base}/repos/:id/deployments/:deploymentId`, async (req) => {
    const account = loadAccount(req, (req.params as any).accountId, { feature: FEATURE });
    const repo = getRepo(account, pid(req));
    const d = get<DeploymentRow>('SELECT * FROM devtools_deployments WHERE id = ? AND repo_id = ?', pid(req, 'deploymentId'), repo.id);
    if (!d) throw httpError.notFound({ id: 'Deployment tidak ditemukan.', en: 'Deployment not found.' });
    return presentDeployment(d, true);
  });

  app.post(`${base}/repos/:id/hook`, async (req) => {
    const account = loadAccount(req, (req.params as any).accountId, { feature: FEATURE, write: true });
    const repo = readyRepo(account, pid(req));
    const res = await enableHook(account, repo);
    audit(req, 'devtools.git.hook_enable', { accountId: account.id, target: repo.name });
    return { enabled: true, ...res, note: { id: 'Simpan URL ini sekarang — tidak akan ditampilkan lagi.', en: 'Save this URL now — it will not be shown again.' } };
  });

  app.delete(`${base}/repos/:id/hook`, async (req) => {
    const account = loadAccount(req, (req.params as any).accountId, { feature: FEATURE, write: true });
    const repo = getRepo(account, pid(req));
    await disableHook(account, repo);
    audit(req, 'devtools.git.hook_disable', { accountId: account.id, target: repo.name });
    return { enabled: false };
  });

  // ------------------------------------------------------------ public webhook (token = secret)
  const lastHit = new Map<string, number>();
  app.post('/hooks/devtools/git/:token', async (req, reply) => {
    const token = String((req.params as any).token ?? '');
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(token)) throw httpError.notFound();
    const repo = get<RepoRow>('SELECT * FROM devtools_repos WHERE hook_token_hash = ? AND auto_deploy = 1', sha256(token));
    if (!repo) throw httpError.notFound();
    const account = get<AccountRow>('SELECT * FROM accounts WHERE id = ?', repo.account_id);
    if (!account) throw httpError.notFound();
    if (account.status === 'suspended') throw httpError.suspended();
    if (!accountHasFeature(account, 'git')) throw httpError.featureDisabled();
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, any>;
    if (String(req.headers['x-github-event'] ?? '') === 'ping') return { ok: true, pong: true };
    if (typeof body.ref === 'string' && body.ref !== `refs/heads/${repo.branch}`) return { ok: true, ignored: true, reason: 'other_branch' };
    const now = Date.now();
    if (now - (lastHit.get(token) ?? 0) < 3000 || repo.status !== 'ready' || isDeploying(repo.id)) {
      reply.code(202);
      return { ok: true, queued: false, reason: 'busy' };
    }
    lastHit.set(token, now);
    if (lastHit.size > 2000) lastHit.clear();
    const trigger = repo.remote_url ? 'webhook' : 'push';
    const jobId = enqueue('devtools.git.deploy', { accountId: account.id, repoId: repo.id, pull: !!repo.remote_url, trigger }, { title: `Deploy ${repo.name} (${trigger})`, accountId: account.id });
    auditSystem('devtools.git.webhook', { accountId: account.id, target: repo.name, details: { trigger, ip: String(req.ip ?? '') } });
    reply.code(202);
    return { ok: true, queued: true, job_id: jobId };
  });
}


