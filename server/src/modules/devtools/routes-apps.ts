/** devtools — HTTP routes of the application manager (Node.js / Python / Ruby). */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit } from '../../core/audit.ts';
import { loadAccount } from '../../core/auth.ts';
import { get, insert, paginate, run, scalar, update } from '../../core/db.ts';
import { accountLimits, assertLimit } from '../../core/features.ts';
import { httpError, listQuery, likeTerm, parse } from '../../core/http.ts';
import { enqueue } from '../../core/jobs.ts';
import { rebuildSite } from '../../core/webserver.ts';
import { sys } from '../../core/system.ts';
import type { AccountRow, DomainRow } from '../../core/types.ts';
import { sqlDate } from '../../core/util.ts';
import {
  allocatePort, countApps, DEFAULT_STARTUP, detectRuntimes, getApp, liveStatus, MASK, normalizeEnv, parseEnv, presentApp,
  readAppLogs, removeAppFiles, RUNTIME_LABEL, scaffoldApp, startApp, stopApp, deleteApp, writeAppFiles, unitName, type AppListRow, type AppRow, type Runtime,
} from './apps.ts';
import { getRedis } from './redis.ts';
import { bad, cleanFileRel, cleanRel, resolveInHome } from './common.ts';
import { flag, intQuery, jobBody, pid } from './routes-util.ts';

const FEATURE = 'nodeapps';

const envItem = z.object({ key: z.string().max(100), value: z.string().max(8192), secret: z.boolean().optional() });
const nameSchema = z
  .string()
  .trim()
  .min(1, { message: 'Nama aplikasi wajib diisi. / The application name is required.' })
  .max(60)
  .regex(/^[A-Za-z0-9][A-Za-z0-9 ._-]*$/, { message: 'Nama hanya boleh huruf, angka, spasi, titik, garis bawah dan strip. / Only letters, digits, space, dot, underscore and dash.' });
const startCmd = z
  .string()
  .max(500)
  // eslint-disable-next-line no-control-regex
  .refine((v) => !/[\u0000-\u001f\u007f]/.test(v), { message: 'Perintah tidak boleh berisi baris baru. / The command must be a single line.' });

const createSchema = z.object({
  name: nameSchema,
  runtime: z.enum(['node', 'python', 'ruby']),
  runtime_version: z.string().trim().max(20).optional(),
  domain_id: z.coerce.number().int().positive(),
  url_path: z.string().trim().max(100).default('/'),
  app_root: z.string().trim().min(1).max(300),
  startup_file: z.string().trim().max(200).optional(),
  start_command: startCmd.optional(),
  mode: z.enum(['production', 'development']).default('production'),
  env: z.array(envItem).max(100).optional(),
  autostart: z.boolean().default(true),
  scaffold: z.boolean().default(true),
  start: z.boolean().default(false),
});

const patchSchema = z.object({
  name: nameSchema.optional(),
  runtime_version: z.string().trim().max(20).optional(),
  domain_id: z.coerce.number().int().positive().optional(),
  url_path: z.string().trim().max(100).optional(),
  app_root: z.string().trim().min(1).max(300).optional(),
  startup_file: z.string().trim().max(200).optional(),
  start_command: startCmd.optional(),
  mode: z.enum(['production', 'development']).optional(),
  env: z.array(envItem).max(100).optional(),
  enabled: z.boolean().optional(),
  autostart: z.boolean().optional(),
  restart: z.boolean().optional(),
});

/** `/`, `/api`, `/app/v1` — no trailing slash, safe characters only. */
export function cleanUrlPath(input: string): string {
  const raw = input.trim() || '/';
  if (!raw.startsWith('/')) throw bad('Jalur URL harus diawali "/".', 'The URL path must start with "/".');
  const parts = raw.split('/').filter(Boolean);
  for (const seg of parts) {
    if (!/^[A-Za-z0-9._~-]{1,60}$/.test(seg) || seg === '.' || seg === '..') {
      throw bad('Jalur URL hanya boleh berisi huruf, angka, titik, garis bawah dan strip.', 'The URL path may only contain letters, digits, dot, underscore and dash.');
    }
  }
  const p = `/${parts.join('/')}`;
  if (p === '/.well-known' || p.startsWith('/.well-known/')) throw bad('Jalur /.well-known dipakai untuk verifikasi SSL dan tidak bisa dipakai aplikasi.', 'The /.well-known path is used for SSL verification and cannot be used by an application.');
  return p;
}

function siteDomain(account: AccountRow, id: number): DomainRow {
  const d = get<DomainRow>('SELECT * FROM domains WHERE id = ? AND account_id = ?', id, account.id);
  if (!d) throw bad('Domain tidak ditemukan di akun ini.', 'The domain was not found in this account.');
  if (d.type === 'alias') throw bad('Domain alias tidak bisa dipakai. Pilih domain utama tempat alias itu diarahkan.', 'An alias domain cannot be used. Pick the main domain it points to.');
  return d;
}

async function pickRuntime(runtime: Runtime, version?: string) {
  const list = (await detectRuntimes()).filter((r) => r.runtime === runtime);
  if (!list.length) throw bad(`${RUNTIME_LABEL[runtime]} belum terpasang di server ini.`, `${RUNTIME_LABEL[runtime]} is not installed on this server.`);
  if (!version) return (list.find((r) => r.default) ?? list[0]).version;
  if (!list.some((r) => r.version === version)) {
    throw bad(`${RUNTIME_LABEL[runtime]} versi ${version} belum terpasang. Versi tersedia: ${list.map((r) => r.version).join(', ')}.`, `${RUNTIME_LABEL[runtime]} version ${version} is not installed. Available: ${list.map((r) => r.version).join(', ')}.`);
  }
  return version;
}

function ensureFree(accountId: number, domainId: number, urlPath: string, name: string, selfId = 0) {
  if (get('SELECT id FROM devtools_apps WHERE domain_id = ? AND url_path = ? AND id != ?', domainId, urlPath, selfId)) {
    throw httpError.conflict({ id: 'Domain dan jalur URL ini sudah dipakai aplikasi lain.', en: 'This domain and URL path are already used by another application.' });
  }
  if (get('SELECT id FROM devtools_apps WHERE account_id = ? AND name = ? COLLATE NOCASE AND id != ?', accountId, name, selfId)) {
    throw httpError.conflict({ id: `Sudah ada aplikasi bernama "${name}".`, en: `An application named "${name}" already exists.` });
  }
}

/** App folder: relative to the home and limited to characters that are safe inside a systemd unit (no `%` specifiers). */
export function cleanAppRoot(input: string): string {
  const rel = cleanRel(input);
  if (!/^[A-Za-z0-9._@+\/ -]+$/.test(rel) || rel.split('/').some((seg) => seg.startsWith('-') || seg.trim() !== seg)) {
    throw bad('Folder aplikasi hanya boleh berisi huruf, angka, spasi, titik, garis bawah, strip, @ dan + (tanpa spasi di awal/akhir nama).', 'The application folder may only contain letters, digits, space, dot, underscore, dash, @ and + (no leading/trailing spaces in a name).');
  }
  return rel;
}

async function checkFolder(account: AccountRow, root: string) {
  const abs = await resolveInHome(account, root);
  const st = await sys.stat(abs);
  if (st && !st.isDirectory()) throw bad('Folder aplikasi yang dipilih adalah sebuah file, bukan folder.', 'The chosen application folder is a file, not a folder.');
}

function warningsFor(app: AppRow) {
  const w: { id: string; en: string }[] = [];
  if (app.url_path === '/') w.push({ id: 'Aplikasi ini melayani seluruh domain. File statis dan PHP di domain ini tidak lagi dilayani.', en: 'This application serves the whole domain. Static files and PHP on this domain are no longer served.' });
  return w;
}

const present = (account: AccountRow, app: AppRow, extra: Record<string, unknown> = {}) => ({ ...presentApp(app, { account }), warnings: warningsFor(app), ...extra });

const RESTART_FIELDS = ['runtime_version', 'startup_file', 'start_command', 'mode', 'env', 'app_root'];

export function registerAppRoutes(app: FastifyInstance) {
  const base = '/accounts/:accountId';

  app.get(`${base}/apps/runtimes`, async (req) => {
    loadAccount(req, (req.params as any).accountId, { feature: FEATURE });
    return { items: await detectRuntimes(), defaults: DEFAULT_STARTUP };
  });

  app.get(`${base}/apps`, async (req) => {
    const account = loadAccount(req, (req.params as any).accountId, { feature: FEATURE });
    const q = listQuery(req);
    const qs = req.query as Record<string, string>;
    const where = ['a.account_id = ?'];
    const params: (string | number)[] = [account.id];
    if (q.search) {
      where.push(`(a.name LIKE ? ESCAPE '\\' OR d.name LIKE ? ESCAPE '\\')`);
      params.push(likeTerm(q.search), likeTerm(q.search));
    }
    if (q.status && ['running', 'stopped', 'failed'].includes(q.status)) {
      where.push('a.status = ?');
      params.push(q.status);
    }
    if (qs.runtime && ['node', 'python', 'ruby'].includes(qs.runtime)) {
      where.push('a.runtime = ?');
      params.push(qs.runtime);
    }
    const page = paginate<AppListRow>(`SELECT a.*, d.name AS d_name, d.ssl_enabled AS d_ssl FROM devtools_apps a LEFT JOIN domains d ON d.id = a.domain_id WHERE ${where.join(' AND ')}`, params, {
      page: q.page,
      perPage: q.perPage,
      orderBy: 'a.name COLLATE NOCASE ASC',
    });
    const limit = accountLimits(account).max_apps;
    return { ...page, items: page.items.map((a) => presentApp(a, { account })), limit, used: countApps(account.id) };
  });

  app.post(`${base}/apps`, async (req, reply) => {
    const account = loadAccount(req, (req.params as any).accountId, { feature: FEATURE, write: true });
    const body = parse(createSchema, req.body, req);
    assertLimit(account, 'max_apps', countApps(account.id));
    const domain = siteDomain(account, body.domain_id);
    const urlPath = cleanUrlPath(body.url_path);
    const appRoot = cleanAppRoot(body.app_root);
    const version = await pickRuntime(body.runtime, body.runtime_version);
    const startup = body.startup_file ? cleanFileRel(body.startup_file) : '';
    ensureFree(account.id, domain.id, urlPath, body.name);
    await checkFolder(account, appRoot);
    const env = normalizeEnv(body.env ?? []);
    const port = await allocatePort();
    const id = insert('devtools_apps', {
      account_id: account.id,
      name: body.name,
      runtime: body.runtime,
      runtime_version: version,
      domain_id: domain.id,
      url_path: urlPath,
      app_root: appRoot,
      startup_file: startup,
      start_command: (body.start_command ?? '').trim(),
      mode: body.mode,
      port,
      env,
      enabled: 1,
      autostart: body.autostart,
      status: 'stopped',
    });
    let row = getApp(account, id);
    try {
      if (body.scaffold) await scaffoldApp(account, row);
      await writeAppFiles(account, row);
      await rebuildSite(domain.id);
    } catch (err) {
      await removeAppFiles(account, row).catch(() => {});
      run('DELETE FROM devtools_apps WHERE id = ?', id);
      await rebuildSite(domain.id).catch(() => {});
      throw err;
    }
    audit(req, 'devtools.app.create', { accountId: account.id, target: body.name, details: { runtime: body.runtime, version, domain: domain.name, path: urlPath } });
    let startError: unknown = null;
    if (body.start) {
      try {
        await startApp(account, row);
        if (!row.autostart) await sys.exec('systemctl', ['disable', unitName(account, row)], { accountId: account.id, allowFail: true });
      } catch (err) {
        startError = err;
      }
    }
    row = getApp(account, id);
    reply.code(201);
    return present(account, row, startError ? { start_error: (startError as any).msg ?? String((startError as Error).message) } : {});
  });

  app.get(`${base}/apps/:id`, async (req) => {
    const account = loadAccount(req, (req.params as any).accountId, { feature: FEATURE });
    const row = getApp(account, pid(req));
    const status = await liveStatus(account, row);
    return present(account, { ...row, status });
  });

  app.get(`${base}/apps/:id/env`, async (req) => {
    const account = loadAccount(req, (req.params as any).accountId, { feature: FEATURE });
    const row = getApp(account, pid(req));
    if (req.apiToken?.read_only) throw httpError.forbidden({ id: 'Token baca-saja tidak boleh menampilkan nilai rahasia.', en: 'A read-only token may not reveal secret values.' });
    audit(req, 'devtools.app.env_reveal', { accountId: account.id, target: row.name });
    return { items: parseEnv(row), mask: MASK };
  });

  app.patch(`${base}/apps/:id`, async (req) => {
    const account = loadAccount(req, (req.params as any).accountId, { feature: FEATURE, write: true });
    const row = getApp(account, pid(req));
    const body = parse(patchSchema, req.body, req);
    const changes: Record<string, unknown> = {};
    const name = body.name ?? row.name;
    const domainId = body.domain_id ?? row.domain_id;
    if (!domainId) throw bad('Pilih domain untuk aplikasi ini.', 'Pick a domain for this application.');
    const domain = siteDomain(account, domainId);
    const urlPath = body.url_path !== undefined ? cleanUrlPath(body.url_path) : row.url_path;
    ensureFree(account.id, domain.id, urlPath, name, row.id);
    if (body.name !== undefined && body.name !== row.name) changes.name = body.name;
    if (domain.id !== row.domain_id) changes.domain_id = domain.id;
    if (urlPath !== row.url_path) changes.url_path = urlPath;
    if (body.runtime_version !== undefined && body.runtime_version !== row.runtime_version) changes.runtime_version = await pickRuntime(row.runtime, body.runtime_version);
    if (body.app_root !== undefined) {
      const root = cleanAppRoot(body.app_root);
      if (root !== row.app_root) {
        await checkFolder(account, root);
        changes.app_root = root;
      }
    }
    if (body.startup_file !== undefined) {
      const f = body.startup_file ? cleanFileRel(body.startup_file) : '';
      if (f !== row.startup_file) changes.startup_file = f;
    }
    if (body.start_command !== undefined && body.start_command.trim() !== row.start_command) changes.start_command = body.start_command.trim();
    if (body.mode !== undefined && body.mode !== row.mode) changes.mode = body.mode;
    if (body.env !== undefined) changes.env = normalizeEnv(body.env, parseEnv(row));
    if (body.enabled !== undefined && body.enabled !== !!row.enabled) changes.enabled = body.enabled;
    if (body.autostart !== undefined && body.autostart !== !!row.autostart) changes.autostart = body.autostart;
    if (!Object.keys(changes).length) return present(account, row);
    const before = { ...row };
    update('devtools_apps', row.id, { ...changes, updated_at: sqlDate() });
    let next = getApp(account, row.id);
    try {
      await writeAppFiles(account, next);
      const touchedSites = new Set<number>();
      if ('domain_id' in changes || 'url_path' in changes || 'enabled' in changes) {
        if (before.domain_id) touchedSites.add(before.domain_id);
        touchedSites.add(domain.id);
        for (const s of touchedSites) await rebuildSite(s);
      }
    } catch (err) {
      update('devtools_apps', row.id, { ...Object.fromEntries(Object.keys(changes).map((k) => [k, (before as any)[k]])), updated_at: before.updated_at });
      await writeAppFiles(account, getApp(account, row.id)).catch(() => {});
      if (before.domain_id) await rebuildSite(before.domain_id).catch(() => {});
      throw err;
    }
    if ('autostart' in changes) {
      await sys.exec('systemctl', [changes.autostart ? 'enable' : 'disable', unitName(account, next)], { accountId: account.id, allowFail: true });
    }
    next = getApp(account, row.id);
    let restarted = false;
    if (next.status === 'running' && body.restart !== false && Object.keys(changes).some((k) => RESTART_FIELDS.includes(k))) {
      await startApp(account, next, 'restart');
      restarted = true;
    }
    audit(req, 'devtools.app.update', { accountId: account.id, target: next.name, details: { fields: Object.keys(changes).map((k) => (k === 'env' ? 'env' : k)) } });
    return present(account, getApp(account, row.id), { restarted });
  });

  app.delete(`${base}/apps/:id`, async (req) => {
    const account = loadAccount(req, (req.params as any).accountId, { feature: FEATURE, write: true });
    const row = getApp(account, pid(req));
    const deleteFiles = flag((req.query as any)?.delete_files);
    await deleteApp(account, row, { deleteFiles });
    audit(req, 'devtools.app.delete', { accountId: account.id, target: row.name, details: { delete_files: deleteFiles } });
    return { ok: true };
  });

  for (const action of ['start', 'restart', 'stop'] as const) {
    app.post(`${base}/apps/:id/${action}`, async (req) => {
      const account = loadAccount(req, (req.params as any).accountId, { feature: FEATURE, write: true });
      const row = getApp(account, pid(req));
      if (action !== 'stop') {
        if (account.status === 'suspended') throw httpError.suspended();
        if (!row.domain_id) throw bad('Domain aplikasi ini sudah dihapus. Pilih domain baru lebih dulu.', 'The domain of this application was deleted. Pick a new domain first.');
      }
      try {
        if (action === 'stop') await stopApp(account, row);
        else {
          await startApp(account, row, action === 'restart' && row.status === 'running' ? 'restart' : 'start');
          if (!row.autostart) await sys.exec('systemctl', ['disable', unitName(account, row)], { accountId: account.id, allowFail: true });
        }
      } finally {
        audit(req, `devtools.app.${action}`, { accountId: account.id, target: row.name });
      }
      return present(account, getApp(account, row.id));
    });
  }

  app.get(`${base}/apps/:id/status`, async (req) => {
    const account = loadAccount(req, (req.params as any).accountId, { feature: FEATURE });
    const row = getApp(account, pid(req));
    return { status: await liveStatus(account, row), port: row.port, last_started_at: row.last_started_at };
  });

  app.get(`${base}/apps/:id/logs`, async (req) => {
    const account = loadAccount(req, (req.params as any).accountId, { feature: FEATURE });
    const row = getApp(account, pid(req));
    const lines = intQuery((req.query as any)?.lines, 200, 10, 1000);
    return readAppLogs(account, row, lines);
  });

  app.post(`${base}/apps/:id/install`, async (req, reply) => {
    const account = loadAccount(req, (req.params as any).accountId, { feature: FEATURE, write: true });
    const row = getApp(account, pid(req));
    const jobId = enqueue('devtools.app.install', { accountId: account.id, appId: row.id }, { title: `Pasang dependensi ${row.name}`, accountId: account.id, userId: req.user!.id });
    audit(req, 'devtools.app.install', { accountId: account.id, target: row.name });
    reply.code(202);
    return { job: jobBody(jobId) };
  });

  app.post(`${base}/apps/:id/run-script`, async (req, reply) => {
    const account = loadAccount(req, (req.params as any).accountId, { feature: FEATURE, write: true });
    const row = getApp(account, pid(req));
    const body = parse(z.object({ script: z.string().trim().regex(/^[A-Za-z0-9:_.-]{1,64}$/, { message: 'Nama skrip tidak valid. / Invalid script name.' }) }), req.body, req);
    if (row.runtime !== 'node') throw bad('Menjalankan skrip hanya tersedia untuk aplikasi Node.js.', 'Running scripts is only available for Node.js applications.');
    if (body.script.startsWith('-')) throw bad('Nama skrip tidak valid.', 'Invalid script name.');
    const jobId = enqueue('devtools.app.install', { accountId: account.id, appId: row.id, script: body.script }, { title: `npm run ${body.script} (${row.name})`, accountId: account.id, userId: req.user!.id });
    audit(req, 'devtools.app.run_script', { accountId: account.id, target: row.name, details: { script: body.script } });
    reply.code(202);
    return { job: jobBody(jobId) };
  });

  // overview used by the hosting home / devtools landing page
  app.get(`${base}/devtools`, async (req) => {
    const account = loadAccount(req, (req.params as any).accountId);
    const lim = accountLimits(account);
    return {
      apps: { used: countApps(account.id), limit: lim.max_apps, running: scalar('SELECT COUNT(*) FROM devtools_apps WHERE account_id = ? AND status = ?', account.id, 'running') },
      git: { repos: scalar('SELECT COUNT(*) FROM devtools_repos WHERE account_id = ?', account.id), keys: scalar('SELECT COUNT(*) FROM devtools_keys WHERE account_id = ?', account.id) },
      cron: { used: scalar('SELECT COUNT(*) FROM devtools_cron WHERE account_id = ?', account.id), limit: lim.max_cron_jobs },
      redis: { enabled: !!getRedis(account.id) },
      terminal: { shell_access: lim.shell_access },
      mask: MASK,
    };
  });
}
