/** HTTP routes of the apps module: hosting area (installer + WordPress manager) and admin area (catalog, all installs). */
import path from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { audit } from '../../core/audit.ts';
import { accountScope, loadAccount, requirePerm, requireRole, requireUser } from '../../core/auth.ts';
import { all, get, insert, json, paginate, run, scalar } from '../../core/db.ts';
import { accountHasFeature, accountLimits, assertLimit } from '../../core/features.ts';
import { HttpError, httpError, likeTerm, listQuery, parse, sortColumn, type Msg } from '../../core/http.ts';
import { enqueue, getJob, serializeJob } from '../../core/jobs.ts';
import { createDomain, deleteDomain, getDomain } from '../../core/provision.ts';
import { assertDomainAssignable } from '../domains/security.ts';
import { sys, SysError } from '../../core/system.ts';
import type { AccountRow, DomainRow } from '../../core/types.ts';
import { zBool, zEmail, zId, zLabel, zPassword } from '../../core/validators.ts';
import { docrootOf } from '../../core/webserver.ts';
import { listAccountDatabases } from '../databases/service.ts';
import {
  CATALOG, allOverrides, catalogApp, cmpVersion, effectiveApp, isEnabled, phpIncompatibility, refreshLatestVersions, targetVersion, versionApp, type CatalogApp,
} from './catalog.ts';
import { listBackups } from './engine.ts';
import {
  AppError, appOf, assertInsideHome, cleanPath, errorText, getInstall, isWp, latestCache, latestFor, loadInstall, metaOf, nonEmptyEntries, phpVersionOfInstall, putSecrets, siteUrl, touch, userReadFile,
  type InstallRow,
} from './util.ts';
import * as W from './wp.ts';

const BUSY_STATES = ['installing', 'upgrading', 'deleting', 'cloning'];
const STALE_MS = 3 * 3600_000;

// ---------------------------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------------------------
const bi = (id: string, en: string): Msg => ({ id, en });

/** Convert library errors into friendly HTTP errors. */
async function guard<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof HttpError) throw e;
    if (e instanceof AppError) throw httpError.badRequest(e.msg);
    if (e instanceof SysError || e instanceof Error) {
      throw httpError.server(bi(`Perintah gagal dijalankan: ${errorText(e).slice(0, 240)}`, `The command failed: ${errorText(e).slice(0, 240)}`));
    }
    throw e;
  }
}

/** One mutating WordPress operation per install at a time. */
const locks = new Set<number>();
export async function withLock<T>(id: number, fn: () => Promise<T>): Promise<T> {
  if (locks.has(id)) throw httpError.conflict(bi('Instalasi ini sedang diproses. Tunggu sampai selesai lalu coba lagi.', 'This installation is busy. Wait until it finishes and try again.'));
  locks.add(id);
  try {
    return await fn();
  } finally {
    locks.delete(id);
  }
}

export function present(row: InstallRow) {
  const app = appOf(row);
  const meta = metaOf(row);
  const url = siteUrl(row);
  const ready = row.status === 'ready';
  const latest = ready && app.upgradable ? latestFor(row) : null;
  const adminPath: string = meta.admin_path || app.admin_path || '/';
  const stale = BUSY_STATES.includes(row.status) && Date.now() - Date.parse(row.updated_at.replace(' ', 'T') + 'Z') > STALE_MS;
  return {
    id: row.id,
    account_id: row.account_id,
    app: row.app,
    app_name: app.name,
    category: app.category,
    version: row.version,
    latest_version: latest,
    update_available: !!latest,
    can_upgrade: app.upgradable,
    domain: row.domain,
    domain_id: row.domain_id,
    path: row.path,
    url,
    admin_url: app.has_admin ? `${url}${adminPath}` : null,
    directory: row.directory,
    title: row.title,
    admin_user: row.admin_user,
    admin_email: row.admin_email,
    language: row.language,
    db: row.db_name ? { engine: row.db_engine, name: row.db_name, user: row.db_user, prefix: row.db_prefix } : null,
    status: row.status,
    stale,
    error: json<Msg | null>(row.error, null),
    job_id: row.job_id,
    is_wordpress: isWp(row),
    auto_update: !!row.auto_update,
    staging_of: row.staging_of,
    is_staging: !!row.staging_of,
    notes: ready ? ((meta.notes as Msg[] | undefined) ?? app.notes) : [],
    created_at: row.created_at,
    updated_at: row.updated_at,
    last_upgraded_at: row.last_upgraded_at,
  };
}

function jobOf(id: number) {
  const j = getJob(id);
  return j ? serializeJob(j as any) : { id };
}

function loadDomain(account: AccountRow, id: number): DomainRow {
  const d = get<DomainRow>('SELECT * FROM domains WHERE id = ? AND account_id = ?', id, account.id);
  if (!d) throw httpError.notFound(bi('Domain tidak ditemukan.', 'Domain not found.'));
  return d;
}

function php(account: AccountRow, d: DomainRow) {
  return d.php_version || account.php_version;
}

function catalogEntry(app: CatalogApp, account?: AccountRow) {
  const o = allOverrides().get(app.key);
  const e = effectiveApp(app, o);
  return account ? { ...e, php_compatible: !phpIncompatibility(app, account.php_version), php_message: phpIncompatibility(app, account.php_version) } : e;
}

const dirInside = (parent: string, child: string) => child === parent || child.startsWith(parent.replace(/\/+$/, '') + '/');

/** Validates an https mirror URL (no credentials, no local/private hosts). */
export function validateMirror(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw.replaceAll('{version}', '1.0.0').replaceAll('{branch}', '1.0').replaceAll('{branch_nodot}', '10'));
  } catch {
    throw httpError.badRequest(bi('URL mirror tidak valid.', 'The mirror URL is not valid.'));
  }
  const host = u.hostname.toLowerCase();
  const priv = /^(localhost|.*\.local|.*\.internal|0\.0\.0\.0|127\..*|10\..*|192\.168\..*|169\.254\..*|172\.(1[6-9]|2\d|3[01])\..*|\[.*\])$/.test(host);
  if (u.protocol !== 'https:' || u.username || u.password || priv || !host.includes('.')) {
    throw httpError.badRequest(bi('URL mirror harus memakai https, tanpa nama pengguna/kata sandi, dan menuju server publik.', 'The mirror URL must use https, contain no credentials and point to a public server.'));
  }
  return raw;
}

// ---------------------------------------------------------------------------------------------
// schemas
// ---------------------------------------------------------------------------------------------
const noNewline = /^[^\r\n\0]+$/;
const installSchema = z.object({
  app: z.string().trim().min(1).max(40),
  domain_id: zId,
  path: z.string().max(120).default(''),
  title: z.string().trim().min(1, 'Judul situs wajib diisi. / Site title is required.').max(100).regex(noNewline, 'Judul tidak boleh berisi baris baru. / The title cannot contain line breaks.'),
  language: z.string().trim().max(10).default('id_ID'),
  admin_user: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._@-]{2,59}$/, 'Nama admin 3-60 karakter: huruf, angka, titik, minus, garis bawah. / Admin username: 3-60 characters (letters, digits, . - _ @).').optional(),
  admin_email: zEmail.optional(),
  admin_password: zPassword.optional(),
  db_engine: z.enum(['mysql', 'postgresql']).optional(),
});
// extra query parameters (page/perPage/search/sort/order/status are validated by listQuery)
const zAppKey = z.string().trim().regex(/^[a-z0-9_-]{1,40}$/, 'Kunci aplikasi tidak valid. / Invalid application key.');
const catalogQuery = z.object({ category: z.string().trim().regex(/^[a-z]{0,20}$/, 'Kategori tidak valid. / Invalid category.').optional() }).passthrough();
const installsQuery = z.object({ app: zAppKey.optional().or(z.literal('')), staging: z.enum(['0', '1', '']).optional() }).passthrough();
const itemsQuery = z.object({ filter: z.enum(['', 'all', 'active', 'inactive', 'update']).optional() }).passthrough();
const logQuery = z.object({ lines: z.coerce.number().int().min(10).max(1000).default(200) }).passthrough();
const adminInstallsQuery = z.object({ app: zAppKey.optional().or(z.literal('')), accountId: z.coerce.number().int().positive().optional() }).passthrough();
const itemName = z.string().regex(/^(\*|[A-Za-z0-9][A-Za-z0-9._-]{0,80})$/, 'Nama tidak valid. / Invalid name.');
const actionSchema = z.object({ action: z.enum(W.ITEM_ACTIONS), names: z.array(itemName).min(1).max(100) });

// ---------------------------------------------------------------------------------------------
// hosting area
// ---------------------------------------------------------------------------------------------
export function registerHostingRoutes(app: FastifyInstance) {
  const base = '/accounts/:accountId/apps';
  const acct = (req: FastifyRequest, write = false, feature = 'app_installer') => loadAccount(req, (req.params as any).accountId, { feature, write });

  // ---- catalog -------------------------------------------------------------------------------
  app.get(`${base}/catalog`, async (req) => {
    const account = acct(req);
    const q = listQuery(req);
    const category = parse(catalogQuery, req.query ?? {}, req).category ?? '';
    const counts = new Map(all<{ app: string; c: number }>("SELECT app, COUNT(*) c FROM app_installs WHERE account_id = ? AND status <> 'failed' GROUP BY app", account.id).map((r) => [r.app, r.c]));
    const items = CATALOG.filter((a) => isEnabled(a.key))
      .filter((a) => !category || a.category === category)
      .filter((a) => !q.search || `${a.name} ${a.description.id} ${a.description.en}`.toLowerCase().includes(q.search.toLowerCase()))
      .map((a) => ({ ...catalogEntry(a, account), installed: counts.get(a.key) ?? 0 }));
    return { items, categories: [...new Set(CATALOG.filter((a) => isEnabled(a.key)).map((a) => a.category))], php_version: account.php_version };
  });

  app.get(`${base}/catalog/:key`, async (req) => {
    const account = acct(req);
    const a = catalogApp(String((req.params as any).key));
    if (!a || !isEnabled(a.key)) throw httpError.notFound(bi('Aplikasi tidak ditemukan di katalog.', 'Application not found in the catalog.'));
    const domains = all<DomainRow>("SELECT * FROM domains WHERE account_id = ? AND type <> 'alias' ORDER BY id", account.id);
    return { ...catalogEntry(a, account), domains: domains.map((d) => ({ id: d.id, name: d.name, php_version: php(account, d), compatible: !phpIncompatibility(a, php(account, d)), php_message: phpIncompatibility(a, php(account, d)) })) };
  });

  /** Domains where an app can be installed (wizard step 1). */
  app.get(`${base}/targets`, async (req) => {
    const account = acct(req);
    const domains = all<DomainRow>("SELECT * FROM domains WHERE account_id = ? AND type <> 'alias' ORDER BY type = 'primary' DESC, name", account.id);
    const installs = all<InstallRow>("SELECT * FROM app_installs WHERE account_id = ? AND status <> 'failed'", account.id);
    return {
      items: domains.map((d) => ({
        id: d.id, name: d.name, type: d.type, php_version: php(account, d), document_root: docrootOf(account, d), ssl_enabled: !!d.ssl_enabled,
        installs: installs.filter((i) => i.domain_id === d.id).map((i) => ({ id: i.id, app: i.app, path: i.path })),
      })),
    };
  });

  // ---- installations ---------------------------------------------------------------------------
  app.get(`${base}/installs`, async (req) => {
    const account = acct(req);
    const q = listQuery(req);
    const query = parse(installsQuery, req.query ?? {}, req);
    const where = ['account_id = ?'];
    const params: any[] = [account.id];
    if (query.app) { where.push('app = ?'); params.push(String(query.app)); }
    if (q.status) { where.push('status = ?'); params.push(q.status); }
    if (query.staging === '1') where.push('staging_of IS NOT NULL');
    if (q.search) {
      where.push("(domain LIKE ? ESCAPE '\\' OR title LIKE ? ESCAPE '\\' OR app LIKE ? ESCAPE '\\' OR path LIKE ? ESCAPE '\\')");
      const t = likeTerm(q.search);
      params.push(t, t, t, t);
    }
    const sort = sortColumn(q.sort, { id: 'id', app: 'app', domain: 'domain', title: 'title', created: 'created_at', status: 'status' }, '');
    const res = paginate<InstallRow>(`SELECT * FROM app_installs WHERE ${where.join(' AND ')}`, params, { page: q.page, perPage: q.perPage, orderBy: sort ? `${sort} ${q.order}, id DESC` : 'id DESC' });
    const items = res.items.map(present);
    const updates = all<InstallRow>("SELECT * FROM app_installs WHERE account_id = ? AND status = 'ready'", account.id).filter((r) => latestFor(r)).length;
    return { ...res, items, updates };
  });

  app.get(`${base}/installs/:id`, async (req) => {
    const account = acct(req);
    const row = loadInstall(account, (req.params as any).id);
    const staging = all<InstallRow>('SELECT * FROM app_installs WHERE staging_of = ?', row.id).map(present);
    const backups = await listBackups(row.id);
    return { ...present(row), staging, backups, job: row.job_id ? jobOf(row.job_id) : null };
  });

  app.post(`${base}/installs`, async (req, reply) => {
    const account = acct(req, true);
    const user = requireUser(req);
    const body = parse(installSchema, req.body, req);
    const cat = catalogApp(body.app);
    if (!cat || !isEnabled(cat.key)) throw httpError.notFound(bi('Aplikasi tidak ditemukan di katalog atau sedang dinonaktifkan.', 'The application is not in the catalog or has been disabled.'));
    const domain = loadDomain(account, body.domain_id);
    if (domain.type === 'alias') throw httpError.badRequest(bi('Alias domain tidak bisa dipasangi aplikasi. Pilih domain utama, addon, atau subdomain.', 'A domain alias cannot host an application. Pick a primary, addon or subdomain.'));
    const rel = cleanPath(body.path);
    if (cat.webroot_subdir && rel) throw httpError.badRequest(bi(`${cat.name} hanya bisa dipasang di akar domain (kosongkan folder).`, `${cat.name} can only be installed at the domain root (leave the folder empty).`));
    if (!cat.languages.includes(body.language)) throw httpError.badRequest(bi(`Bahasa ${body.language} belum tersedia untuk ${cat.name}.`, `The language ${body.language} is not available for ${cat.name}.`));
    if (cat.has_admin) {
      const missing: string[] = [];
      if (!body.admin_user) missing.push('admin_user');
      if (!body.admin_email) missing.push('admin_email');
      if (!body.admin_password) missing.push('admin_password');
      if (missing.length) throw httpError.badRequest(bi('Nama pengguna, email, dan kata sandi admin wajib diisi.', 'The admin username, email and password are required.'), { fields: missing });
    }
    let engine = body.db_engine ?? cat.db_engines[0];
    if (cat.db_engines.length) {
      if (!cat.db_engines.includes(engine as any)) throw httpError.badRequest(bi(`${cat.name} tidak mendukung mesin database tersebut.`, `${cat.name} does not support that database engine.`));
      if (engine === 'postgresql' && !accountHasFeature(account, 'postgresql')) throw httpError.featureDisabled(bi('Paket hosting Anda tidak menyertakan PostgreSQL.', 'Your hosting package does not include PostgreSQL.'));
      assertLimit(account, 'max_databases', listAccountDatabases(account).length);
    } else engine = undefined as any;
    const incompat = phpIncompatibility(cat, php(account, domain));
    if (incompat) throw httpError.badRequest(incompat);
    const disk = accountLimits(account).disk_mb;
    if (disk > 0 && account.disk_used_mb + cat.min_disk_mb > disk) {
      throw httpError.limit(bi(`Ruang disk tidak cukup: ${cat.name} membutuhkan sekitar ${cat.min_disk_mb} MB.`, `Not enough disk space: ${cat.name} needs about ${cat.min_disk_mb} MB.`));
    }

    const docroot = docrootOf(account, domain);
    const directory = rel ? path.posix.join(docroot, rel) : docroot;
    assertInsideHome(account, directory);
    const existing = all<InstallRow>("SELECT * FROM app_installs WHERE account_id = ? AND status <> 'failed'", account.id);
    for (const e of existing) {
      if (e.domain === domain.name && e.path === rel) throw httpError.conflict(bi('Sudah ada aplikasi lain di lokasi ini. Pilih folder lain atau hapus instalasi lama.', 'Another application already lives at this location. Pick another folder or delete the old installation.'));
      if (e.directory !== directory && dirInside(directory, e.directory)) throw httpError.conflict(bi(`Folder tujuan memuat instalasi lain (${e.title || e.app} di /${e.path}). Pilih folder lain.`, `The target folder contains another installation (${e.title || e.app} at /${e.path}). Pick another folder.`));
      if (e.directory === directory) throw httpError.conflict(bi('Folder tujuan sudah dipakai instalasi lain.', 'The target folder is already used by another installation.'));
    }
    if ((await sys.exists(directory)) && (await nonEmptyEntries(directory)).length) {
      throw httpError.conflict(bi('Folder tujuan tidak kosong. Kosongkan folder tersebut atau pilih folder lain (misalnya /blog).', 'The target folder is not empty. Empty it or pick another folder (for example /blog).'));
    }

    let id: number;
    try {
      id = insert('app_installs', {
        account_id: account.id, app: cat.key, version: targetVersion(versionApp(cat)), domain_id: domain.id, domain: domain.name, path: rel, directory, title: body.title,
        admin_user: cat.has_admin ? body.admin_user! : null, admin_email: cat.has_admin ? body.admin_email!.toLowerCase() : null, language: body.language,
        db_engine: engine ?? null, status: 'installing', created_by: user.id, meta: '{}',
      });
    } catch (e: any) {
      if (/UNIQUE/i.test(String(e?.message))) throw httpError.conflict(bi('Sudah ada aplikasi lain di lokasi ini.', 'Another application already lives at this location.'));
      throw e;
    }
    putSecrets(id, { adminPassword: body.admin_password });
    const jobId = enqueue('apps.install', { installId: id }, { title: `Memasang ${cat.name} di ${domain.name}${rel ? '/' + rel : ''}`, accountId: account.id, userId: user.id });
    touch(id, { job_id: jobId });
    audit(req, 'apps.install', { accountId: account.id, target: `${domain.name}/${rel}`, details: { app: cat.key, install: id } });
    reply.code(202);
    return { job: jobOf(jobId), install: present(getInstall(id)!) };
  });

  app.post(`${base}/installs/:id/upgrade`, async (req, reply) => {
    const account = acct(req, true);
    const user = requireUser(req);
    const row = loadInstall(account, (req.params as any).id);
    const body = parse(z.object({ backup: zBool.optional().transform((v) => v !== false) }), req.body ?? {}, req);
    const cat = appOf(row);
    if (row.status !== 'ready') throw httpError.conflict(bi('Instalasi harus berstatus siap sebelum diperbarui.', 'The installation must be ready before it can be upgraded.'));
    if (!cat.upgradable) throw httpError.badRequest(bi(`${cat.name} diperbarui lewat panel adminnya sendiri.`, `${cat.name} is upgraded through its own admin panel.`));
    const target = latestFor(row);
    if (!target) throw httpError.conflict(bi('Aplikasi sudah memakai versi terbaru.', 'The application is already on the latest version.'));
    const incompat = phpIncompatibility(cat, phpVersionOfInstall(account, row));
    if (incompat) throw httpError.badRequest(incompat);
    if (locks.has(row.id)) throw httpError.conflict(bi('Instalasi ini sedang diproses.', 'This installation is busy.'));
    touch(row.id, { status: 'upgrading', error: null });
    const jobId = enqueue('apps.upgrade', { installId: row.id, target, backup: body.backup }, { title: `Memperbarui ${cat.name} (${row.domain}) ke ${target}`, accountId: account.id, userId: user.id });
    touch(row.id, { job_id: jobId });
    audit(req, 'apps.upgrade', { accountId: account.id, target: `${row.domain}/${row.path}`, details: { app: row.app, from: row.version, to: target, backup: body.backup } });
    reply.code(202);
    return { job: jobOf(jobId), install: present(getInstall(row.id)!) };
  });

  app.delete(`${base}/installs/:id`, async (req, reply) => {
    const account = acct(req, true);
    const user = requireUser(req);
    const row = loadInstall(account, (req.params as any).id);
    const body = parse(z.object({ delete_files: zBool.optional(), delete_database: zBool.optional() }), req.body ?? {}, req);
    const yes = (v: unknown) => !(v === false || v === 0 || v === '0' || v === 'false');
    const p = present(row);
    if (BUSY_STATES.includes(row.status) && !p.stale) throw httpError.conflict(bi('Instalasi sedang diproses. Tunggu sampai selesai sebelum menghapus.', 'The installation is being processed. Wait until it finishes before deleting.'));
    const nested = all<InstallRow>("SELECT * FROM app_installs WHERE account_id = ? AND id <> ? AND status <> 'failed'", account.id, row.id).filter((e) => e.directory !== row.directory && dirInside(row.directory, e.directory));
    if (nested.length && yes(body.delete_files)) throw httpError.conflict(bi(`Hapus dulu instalasi di dalam folder ini: ${nested.map((n) => `/${n.path}`).join(', ')}.`, `Delete the installations inside this folder first: ${nested.map((n) => `/${n.path}`).join(', ')}.`));
    audit(req, 'apps.delete', { accountId: account.id, target: `${row.domain}/${row.path}`, details: { app: row.app, files: yes(body.delete_files), database: yes(body.delete_database) } });
    if (row.status === 'failed' && !row.db_name) {
      // a failed install was already rolled back: just forget the record
      await W.purgeLoginTokens(row.id);
      run('DELETE FROM app_installs WHERE id = ?', row.id);
      return { ok: true };
    }
    touch(row.id, { status: 'deleting', error: null });
    const jobId = enqueue('apps.delete', { installId: row.id, delete_files: yes(body.delete_files), delete_database: yes(body.delete_database) }, { title: `Menghapus ${p.app_name} (${row.domain}${row.path ? '/' + row.path : ''})`, accountId: account.id, userId: user.id });
    touch(row.id, { job_id: jobId });
    reply.code(202);
    return { job: jobOf(jobId), install: present(getInstall(row.id)!) };
  });

  // ---- WordPress manager -------------------------------------------------------------------------
  const wpBase = `${base}/installs/:id/wp`;
  function wpCtx(req: FastifyRequest, write: boolean) {
    const account = acct(req, write, 'wordpress_manager');
    const row = loadInstall(account, (req.params as any).id);
    if (!isWp(row)) throw httpError.badRequest(bi('Fitur ini hanya untuk instalasi WordPress.', 'This feature is only available for WordPress installations.'));
    if (row.status !== 'ready') throw httpError.conflict(bi('Instalasi WordPress belum siap atau sedang diproses.', 'The WordPress installation is not ready or is being processed.'));
    return { account, row, user: requireUser(req) };
  }

  app.get(`${wpBase}/overview`, async (req) => {
    const { account, row } = wpCtx(req, false);
    return guard(async () => ({ install: present(row), ...(await W.overview(account, row)) }));
  });

  for (const [kind, seg] of [['plugin', 'plugins'], ['theme', 'themes']] as const) {
    app.get(`${wpBase}/${seg}`, async (req) => {
      const { account, row } = wpCtx(req, false);
      const q = listQuery(req);
      const f = parse(itemsQuery, req.query ?? {}, req).filter ?? '';
      return guard(async () => {
        let items = await W.listItems(account, row, kind);
        if (q.search) items = items.filter((i) => `${i.name} ${i.title}`.toLowerCase().includes(q.search.toLowerCase()));
        if (f === 'active') items = items.filter((i) => i.status === 'active');
        if (f === 'inactive') items = items.filter((i) => i.status === 'inactive');
        if (f === 'update') items = items.filter((i) => i.update === 'available');
        return { items, total: items.length };
      });
    });

    app.post(`${wpBase}/${seg}/action`, async (req, reply) => {
      const { account, row, user } = wpCtx(req, true);
      const body = parse(actionSchema, req.body, req);
      audit(req, `apps.wp.${kind}.${body.action}`, { accountId: account.id, target: row.domain, details: { install: row.id, names: body.names.slice(0, 20) } });
      if (body.action === 'update') {
        if (locks.has(row.id)) throw httpError.conflict(bi('Instalasi ini sedang diproses.', 'This installation is busy.'));
        const jobId = enqueue('apps.wp-task', { installId: row.id, op: 'items', kind, action: 'update', names: body.names }, { title: `Memperbarui ${kind === 'plugin' ? 'plugin' : 'tema'} ${row.domain}`, accountId: account.id, userId: user.id });
        reply.code(202);
        return { job: jobOf(jobId) };
      }
      return guard(() => withLock(row.id, () => W.itemAction(account, row, kind, body.action, body.names)));
    });

    app.post(`${wpBase}/${seg}/install`, async (req, reply) => {
      const { account, row, user } = wpCtx(req, true);
      const body = parse(z.object({ slug: z.string().regex(W.NAME_RE, 'Slug tidak valid. / Invalid slug.'), activate: zBool.optional() }), req.body, req);
      const activate = body.activate === true;
      if (locks.has(row.id)) throw httpError.conflict(bi('Instalasi ini sedang diproses.', 'This installation is busy.'));
      audit(req, `apps.wp.${kind}.install`, { accountId: account.id, target: row.domain, details: { install: row.id, slug: body.slug, activate } });
      const jobId = enqueue('apps.wp-task', { installId: row.id, op: 'install-item', kind, slug: body.slug, activate }, { title: `Memasang ${kind === 'plugin' ? 'plugin' : 'tema'} ${body.slug} di ${row.domain}`, accountId: account.id, userId: user.id });
      reply.code(202);
      return { job: jobOf(jobId) };
    });
  }

  app.put(`${wpBase}/maintenance`, async (req) => {
    const { account, row } = wpCtx(req, true);
    const body = parse(z.object({ enabled: zBool }), req.body, req);
    const enabled = body.enabled === true;
    await guard(() => withLock(row.id, () => W.setMaintenance(account, row, enabled)));
    audit(req, 'apps.wp.maintenance', { accountId: account.id, target: row.domain, details: { install: row.id, enabled } });
    return { maintenance: enabled };
  });

  app.put(`${wpBase}/debug`, async (req) => {
    const { account, row } = wpCtx(req, true);
    const t = (v: unknown) => v === true || v === 1 || v === '1' || v === 'true';
    const body = parse(z.object({ enabled: zBool, log: zBool.optional(), display: zBool.optional() }), req.body, req);
    const res = await guard(() => withLock(row.id, () => W.setDebug(account, row, { enabled: t(body.enabled), log: body.log === undefined ? undefined : t(body.log), display: body.display === undefined ? undefined : t(body.display) })));
    audit(req, 'apps.wp.debug', { accountId: account.id, target: row.domain, details: { install: row.id, ...res } });
    return res;
  });

  app.get(`${wpBase}/debug-log`, async (req) => {
    const { account, row } = wpCtx(req, false);
    const { lines } = parse(logQuery, req.query ?? {}, req);
    const file = path.posix.join(row.directory, 'wp-content', 'debug.log');
    // reads at most the last 1 MB and refuses a debug.log symlinked outside the home
    const res = await guard(() => userReadFile(account, file));
    if (!res) return { exists: false, size: 0, lines: [] };
    const all_ = res.text.split('\n');
    if (res.size > res.text.length) all_.shift(); // first line may be cut
    return { exists: true, size: res.size, lines: all_.slice(-lines).filter((l, i, a) => l !== '' || i < a.length - 1) };
  });

  app.put(`${wpBase}/auto-update`, async (req) => {
    const { account, row } = wpCtx(req, true);
    const t = (v: unknown) => v === true || v === 1 || v === '1' || v === 'true';
    const body = parse(z.object({ core: z.enum(['off', 'minor', 'all']).optional(), plugins: zBool.optional(), themes: zBool.optional() }), req.body, req);
    const res = await guard(() => withLock(row.id, () => W.setAutoUpdate(account, row, { core: body.core, plugins: body.plugins === undefined ? undefined : t(body.plugins), themes: body.themes === undefined ? undefined : t(body.themes) })));
    audit(req, 'apps.wp.auto_update', { accountId: account.id, target: row.domain, details: { install: row.id, ...res } });
    return res;
  });

  app.post(`${wpBase}/login`, async (req) => {
    const { account, row, user } = wpCtx(req, true);
    const body = parse(z.object({ username: z.string().trim().min(1).max(60).optional() }), req.body ?? {}, req);
    const res = await guard(() => W.createLoginLink(account, row, body.username, user.id));
    audit(req, 'apps.wp.login_link', { accountId: account.id, target: row.domain, details: { install: row.id, user: res.user } });
    return res;
  });

  app.post(`${wpBase}/reset-password`, async (req) => {
    const { account, row } = wpCtx(req, true);
    const body = parse(z.object({ username: z.string().trim().min(1).max(60), password: zPassword.optional() }), req.body, req);
    const res = await guard(() => W.resetPassword(account, row, body.username, body.password));
    audit(req, 'apps.wp.reset_password', { accountId: account.id, target: row.domain, details: { install: row.id, user: res.username } });
    return { username: res.username, email: res.email, password: res.password, generated: res.generated };
  });

  app.post(`${wpBase}/search-replace`, async (req, reply) => {
    const { account, row, user } = wpCtx(req, true);
    const body = parse(
      z.object({ from: z.string().min(1).max(500).regex(noNewline), to: z.string().min(0).max(500).regex(/^[^\r\n\0]*$/), dry_run: zBool.default(true) }),
      req.body,
      req,
    );
    if (body.from === body.to) throw httpError.badRequest(bi('Teks lama dan baru sama.', 'The old and new text are identical.'));
    if (body.from.startsWith('-') || body.to.startsWith('-')) throw httpError.badRequest(bi('Teks lama dan baru tidak boleh diawali tanda minus.', 'The old and new text cannot start with a minus sign.'));
    const dry = body.dry_run !== false;
    audit(req, 'apps.wp.search_replace', { accountId: account.id, target: row.domain, details: { install: row.id, from: body.from, to: body.to, dry_run: dry } });
    if (dry) return guard(() => W.searchReplace(account, row, body.from, body.to, true));
    if (locks.has(row.id)) throw httpError.conflict(bi('Instalasi ini sedang diproses.', 'This installation is busy.'));
    const jobId = enqueue('apps.wp-task', { installId: row.id, op: 'search-replace', from: body.from, to: body.to }, { title: `Ganti URL/teks di ${row.domain}`, accountId: account.id, userId: user.id });
    reply.code(202);
    return { job: jobOf(jobId) };
  });

  app.post(`${wpBase}/staging`, async (req, reply) => {
    const { account, row, user } = wpCtx(req, true);
    const body = parse(z.object({ name: zLabel.default('staging') }), req.body ?? {}, req);
    if (row.staging_of) throw httpError.badRequest(bi('Situs staging tidak bisa disalin lagi.', 'A staging site cannot be cloned again.'));
    const parent = row.domain_id ? getDomain(row.domain_id) : undefined;
    if (!parent || parent.type === 'subdomain' || parent.type === 'alias') throw httpError.badRequest(bi('Staging hanya bisa dibuat dari instalasi di domain utama atau domain addon.', 'Staging can only be created from an installation on a primary or addon domain.'));
    const name = `${body.name}.${parent.name}`;
    if (get('SELECT id FROM domains WHERE name = ?', name)) throw httpError.conflict(bi(`Subdomain ${name} sudah ada. Pilih nama staging lain.`, `The subdomain ${name} already exists. Pick another staging name.`));
    assertLimit(account, 'max_subdomains', Number(scalar("SELECT COUNT(*) FROM domains WHERE account_id = ? AND type = 'subdomain'", account.id) ?? 0));
    assertLimit(account, 'max_databases', listAccountDatabases(account).length);
    if (!row.db_name) throw httpError.conflict(bi('Instalasi ini tidak memiliki database untuk disalin.', 'This installation has no database to copy.'));
    const disk = accountLimits(account).disk_mb;
    if (disk > 0 && account.disk_used_mb + appOf(row).min_disk_mb > disk) throw httpError.limit(bi('Ruang disk tidak cukup untuk membuat salinan staging.', 'Not enough disk space to create a staging copy.'));
    const incompat = phpIncompatibility(appOf(row), account.php_version);
    if (incompat) throw httpError.badRequest(incompat);
    assertDomainAssignable(account.id, name, { override: user.role === 'super_admin' });
    const { domain: sub } = await guard(() => createDomain(account, { type: 'subdomain', name, parentId: parent.id, skipPolicy: user.role === 'super_admin' }));
    let id: number;
    try {
      id = insert('app_installs', {
        account_id: account.id, app: row.app, version: row.version, domain_id: sub.id, domain: sub.name, path: '', directory: docrootOf(account, sub), title: `[Staging] ${row.title}`,
        admin_user: row.admin_user, admin_email: row.admin_email, language: row.language, db_engine: 'mysql', status: 'cloning', staging_of: row.id, created_by: user.id,
        meta: JSON.stringify({ created_domain_id: sub.id }),
      });
    } catch (e) {
      await deleteDomain(account, sub, { deleteFiles: true }).catch(() => {});
      throw e;
    }
    const jobId = enqueue('apps.clone', { installId: id }, { title: `Membuat staging ${sub.name}`, accountId: account.id, userId: user.id });
    touch(id, { job_id: jobId });
    audit(req, 'apps.wp.staging', { accountId: account.id, target: sub.name, details: { source: row.id, install: id } });
    reply.code(202);
    return { job: jobOf(jobId), install: present(getInstall(id)!) };
  });
}

// ---------------------------------------------------------------------------------------------
// admin area
// ---------------------------------------------------------------------------------------------
export function registerAdminRoutes(app: FastifyInstance) {
  app.get('/admin/apps/catalog', async (req) => {
    requireRole(req, 'super_admin');
    const ov = allOverrides();
    const counts = new Map(all<{ app: string; c: number }>("SELECT app, COUNT(*) c FROM app_installs WHERE status <> 'failed' GROUP BY app").map((r) => [r.app, r.c]));
    return {
      items: CATALOG.map((a) => {
        const o = ov.get(a.key);
        return { ...effectiveApp(a, o), installs: counts.get(a.key) ?? 0, override: o ? { enabled: !!o.enabled, mirror_url: o.mirror_url, mirror_sha256: o.mirror_sha256, version: o.version, notes: o.notes, updated_at: o.updated_at } : null, download_url: a.download?.url ?? null, composer: a.composer ?? null };
      }),
      latest_checked_at: latestCache().checked_at,
    };
  });

  app.put('/admin/apps/catalog/:key', async (req) => {
    requireRole(req, 'super_admin');
    const a = catalogApp(String((req.params as any).key));
    if (!a) throw httpError.notFound(bi('Aplikasi tidak ditemukan di katalog.', 'Application not found in the catalog.'));
    const body = parse(
      z.object({
        enabled: zBool.optional(),
        mirror_url: z.string().trim().max(500).nullable().optional(),
        mirror_sha256: z.string().trim().toLowerCase().regex(/^[a-f0-9]{64}$/, 'SHA-256 harus 64 karakter heksadesimal. / SHA-256 must be 64 hex characters.').nullable().optional(),
        version: z.string().trim().regex(/^\d+(\.\d+){1,3}$/, 'Versi tidak valid. / Invalid version.').nullable().optional(),
        notes: z.string().trim().max(500).nullable().optional(),
      }),
      req.body,
      req,
    );
    if (body.mirror_url) {
      if (!a.download) throw httpError.badRequest(bi(`${a.name} tidak memakai unduhan arsip, mirror tidak berlaku.`, `${a.name} does not use an archive download, so a mirror does not apply.`));
      validateMirror(body.mirror_url);
      if (!body.mirror_sha256 && body.mirror_sha256 !== null && !get<any>('SELECT mirror_sha256 FROM app_catalog WHERE app = ?', a.key)?.mirror_sha256) {
        throw httpError.badRequest(bi('Isi juga SHA-256 berkas dari mirror agar unduhan dapat diverifikasi.', 'Also provide the SHA-256 of the mirror file so the download can be verified.'));
      }
    }
    if (body.version && cmpVersion(body.version, '0.0.1') <= 0) throw httpError.badRequest(bi('Versi tidak valid.', 'Invalid version.'));
    if (body.version && a.key === 'woocommerce') throw httpError.badRequest(bi('WooCommerce mengikuti versi WordPress. Atur pin versi pada WordPress.', 'WooCommerce follows the WordPress version. Pin the version on WordPress instead.'));
    const cur = get<any>('SELECT * FROM app_catalog WHERE app = ?', a.key);
    const next = {
      enabled: body.enabled === undefined ? (cur ? cur.enabled : 1) : body.enabled ? 1 : 0,
      mirror_url: body.mirror_url === undefined ? (cur?.mirror_url ?? null) : body.mirror_url || null,
      mirror_sha256: body.mirror_sha256 === undefined ? (cur?.mirror_sha256 ?? null) : body.mirror_sha256 || null,
      version: body.version === undefined ? (cur?.version ?? null) : body.version || null,
      notes: body.notes === undefined ? (cur?.notes ?? null) : body.notes || null,
    };
    if (!next.mirror_url) next.mirror_sha256 = null;
    run(
      `INSERT INTO app_catalog (app, enabled, mirror_url, mirror_sha256, version, notes, updated_at) VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(app) DO UPDATE SET enabled = excluded.enabled, mirror_url = excluded.mirror_url, mirror_sha256 = excluded.mirror_sha256, version = excluded.version, notes = excluded.notes, updated_at = datetime('now')`,
      a.key, next.enabled, next.mirror_url, next.mirror_sha256, next.version, next.notes,
    );
    audit(req, 'apps.catalog.update', { target: a.key, details: { ...next } });
    return { ...effectiveApp(a, allOverrides().get(a.key)), override: next };
  });

  app.post('/admin/apps/catalog/refresh', async (req) => {
    requireRole(req, 'super_admin');
    // sim mode never touches the network: the reference versions of the catalog are the "latest"
    const versions = sys.isSim ? Object.fromEntries(CATALOG.map((a) => [a.key, a.version])) : await refreshLatestVersions();
    audit(req, 'apps.catalog.refresh', { details: { simulated: sys.isSim } });
    return { checked_at: sys.isSim ? null : latestCache().checked_at, simulated: sys.isSim, versions };
  });

  app.get('/admin/apps/installs', async (req) => {
    const user = requirePerm(req, 'apps.manage');
    const q = listQuery(req);
    const query = parse(adminInstallsQuery, req.query ?? {}, req);
    const scope = accountScope(user, 'a');
    const where = [scope.where];
    const params: any[] = [...scope.params];
    if (query.app) { where.push('i.app = ?'); params.push(String(query.app)); }
    if (query.accountId) { where.push('i.account_id = ?'); params.push(query.accountId); }
    if (q.status) { where.push('i.status = ?'); params.push(q.status); }
    if (q.search) {
      const t = likeTerm(q.search);
      where.push("(i.domain LIKE ? ESCAPE '\\' OR i.title LIKE ? ESCAPE '\\' OR i.app LIKE ? ESCAPE '\\' OR a.username LIKE ? ESCAPE '\\')");
      params.push(t, t, t, t);
    }
    const sort = sortColumn(q.sort, { id: 'i.id', app: 'i.app', domain: 'i.domain', account: 'a.username', created: 'i.created_at', status: 'i.status', version: 'i.version' }, '');
    const res = paginate<InstallRow & { account_username: string; owner_name: string | null }>(
      `SELECT i.*, a.username AS account_username, (SELECT u.name FROM users u WHERE u.id = a.owner_id) AS owner_name FROM app_installs i JOIN accounts a ON a.id = i.account_id WHERE ${where.join(' AND ')}`,
      params,
      { page: q.page, perPage: q.perPage, orderBy: sort ? `${sort} ${q.order}, i.id DESC` : 'i.id DESC' },
    );
    return { ...res, items: res.items.map((r) => ({ ...present(r), account_username: r.account_username, owner_name: r.owner_name })) };
  });

  app.get('/admin/apps/summary', async (req) => {
    const user = requirePerm(req, 'apps.manage');
    const scope = accountScope(user, 'a');
    const rows = all<InstallRow>(`SELECT i.* FROM app_installs i JOIN accounts a ON a.id = i.account_id WHERE ${scope.where}`, ...scope.params);
    const by = (f: (r: InstallRow) => string) => rows.reduce<Record<string, number>>((m, r) => ((m[f(r)] = (m[f(r)] ?? 0) + 1), m), {});
    return {
      total: rows.length,
      by_app: by((r) => r.app),
      by_status: by((r) => r.status),
      outdated: rows.filter((r) => r.status === 'ready' && latestFor(r)).length,
      failed: rows.filter((r) => r.status === 'failed').length,
      wordpress: rows.filter(isWp).length,
    };
  });
}
