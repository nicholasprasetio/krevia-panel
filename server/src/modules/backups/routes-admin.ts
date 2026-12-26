/**
 * Admin area: /api/admin/backups/...  (destinations, policies, runs, backups, restores, import, settings)
 */
import { assertDomainAssignable } from '../domains/security.ts';
import { createReadStream, createWriteStream } from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { audit } from '../../core/audit.ts';
import { accountScope, requirePerm, requireRole, requireUser } from '../../core/auth.ts';
import { all, get, insert, json, paginate, run, scalar, tx, update } from '../../core/db.ts';
import { httpError, likeTerm, listQuery, localeOf, parse, pickMsg } from '../../core/http.ts';
import { enqueue, getJob } from '../../core/jobs.ts';
import { patchSetting } from '../../core/settings.ts';
import type { PackageRow, SessionUser, UserRow } from '../../core/types.ts';
import { sqlDate } from '../../core/util.ts';
import { zDomain, zId, zPassword, zSystemUsername, RESERVED_USERNAMES } from '../../core/validators.ts';
import { assertResellerCapacity, getUserRow, loadAssignablePackage } from '../accounts/service.ts';
import { ensureLocalArchive, deleteBackup, createRestoreRow } from './engine.ts';
import { buildConfig, cleanKey, getDriver, publicDestination } from './destinations.ts';
import {
  BACKUP_TYPES, KINDS, assertFreeSpace, assertSafeFileName, backupRoot, freeBytes, getBackup, getDestination, getPolicy, inboxDir, m, nextRunAt, serializeBackup, seal, settings, unseal,
  type BackupRow, type BackupSettings, type DestinationRow, type PolicyRow, type RestoreRow, type RunRow,
} from './lib.ts';
import { policyAccounts, scheduleNext, startRun } from './scheduler.ts';
import { serializeRestore } from './routes-hosting.ts';

const idOf = (req: FastifyRequest, key = 'id') => Number((req.params as any)[key]);
const notFound = () => httpError.notFound(m('Data tidak ditemukan.', 'Not found.'));
const zIdQ = z.coerce.number().int().positive();
const zRunsQuery = z.object({ policyId: zIdQ.optional(), status: z.enum(['queued', 'running', 'done', 'partial', 'failed']).optional() });
const zBackupsQuery = z.object({
  accountId: zIdQ.optional(),
  type: z.enum(BACKUP_TYPES).optional(),
  kind: z.enum(KINDS).optional(),
  status: z.enum(['creating', 'ready', 'failed']).optional(),
  orphan: z.enum(['0', '1']).optional(),
  policyId: zIdQ.optional(),
  search: z.string().max(200).optional(),
});
const zRestoresQuery = z.object({ status: z.enum(['queued', 'running', 'done', 'partial', 'failed']).optional() });

// ---------------------------------------------------------------------------------------------
// Serialisers + scoping
// ---------------------------------------------------------------------------------------------

function serializePolicy(p: PolicyRow) {
  const dest = getDestination(p.destination_id);
  const owner = p.owner_id ? get<{ id: number; username: string; role: string }>('SELECT id, username, role FROM users WHERE id = ?', p.owner_id) : null;
  return {
    id: p.id,
    name: p.name,
    owner: owner ? { id: owner.id, username: owner.username, role: owner.role } : null,
    scope: p.scope,
    account_ids: json<number[]>(p.account_ids, []),
    exclude_account_ids: json<number[]>(p.exclude_account_ids, []),
    accounts_count: policyAccounts(p).length,
    type: p.type,
    schedule: p.schedule,
    weekday: p.weekday,
    monthday: p.monthday,
    time: p.time,
    retention: p.retention,
    destination: dest ? { id: dest.id, name: dest.name, type: dest.type } : null,
    destination_id: p.destination_id,
    keep_local: !!p.keep_local,
    allow_customer_restore: !!p.allow_customer_restore,
    notify_on_failure: !!p.notify_on_failure,
    enabled: !!p.enabled,
    last_run_at: p.last_run_at,
    last_status: p.last_status,
    next_run_at: p.next_run_at,
    created_at: p.created_at,
    updated_at: p.updated_at,
  };
}

function loadPolicy(user: SessionUser, id: number): PolicyRow {
  const p = getPolicy(id);
  if (!p || (user.role !== 'super_admin' && p.owner_id !== user.id)) throw notFound();
  return p;
}

function canSeeBackup(user: SessionUser, b: BackupRow): boolean {
  return user.role === 'super_admin' || b.reseller_id === user.id;
}
function loadAdminBackup(user: SessionUser, id: number): BackupRow {
  const b = getBackup(id);
  if (!b || !canSeeBackup(user, b)) throw notFound();
  return b;
}

const runView = (r: RunRow, withLog = false) => ({
  id: r.id, policy_id: r.policy_id, policy_name: r.policy_name, trigger: r.trigger, status: r.status, total: r.total, ok_count: r.ok_count, failed_count: r.failed_count,
  bytes: r.bytes, job_id: r.job_id, created_at: r.created_at, started_at: r.started_at, finished_at: r.finished_at, ...(withLog ? { log: r.log } : {}),
});

// ---------------------------------------------------------------------------------------------
// Input schemas
// ---------------------------------------------------------------------------------------------

const policyInput = z.object({
  name: z.string().trim().min(2).max(80),
  scope: z.enum(['all', 'accounts']).default('all'),
  account_ids: z.array(zId).max(5000).default([]),
  exclude_account_ids: z.array(zId).max(5000).default([]),
  type: z.enum(BACKUP_TYPES).default('full'),
  schedule: z.enum(['daily', 'weekly', 'monthly']).default('daily'),
  weekday: z.number().int().min(0).max(6).default(0),
  monthday: z.number().int().min(1).max(31).default(1),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Format jam HH:MM. / Time format HH:MM.').default('02:00'),
  retention: z.number().int().min(1).max(365).default(7),
  destination_id: z.number().int().positive().nullable().default(null),
  keep_local: z.boolean().default(true),
  allow_customer_restore: z.boolean().default(true),
  notify_on_failure: z.boolean().default(true),
  enabled: z.boolean().default(true),
});

const destInput = z.object({
  name: z.string().trim().min(2).max(60),
  type: z.enum(['local', 'sftp', 's3']),
  config: z.record(z.string(), z.any()),
  enabled: z.boolean().default(true),
  reseller_visible: z.boolean().default(false),
});

const settingsInput = z.object({
  enabled: z.boolean(),
  min_free_mb: z.number().int().min(0).max(1_000_000_000),
  notify_on_failure: z.boolean(),
  notify_email: z.union([z.literal(''), z.email()]),
  default_retention: z.number().int().min(1).max(365),
  import_max_gb: z.number().int().min(1).max(10_000),
  orphan_retention_days: z.number().int().min(0).max(3650),
}).partial();

function validatePolicy(user: SessionUser, req: FastifyRequest, v: z.infer<typeof policyInput>) {
  if (v.scope === 'accounts') {
    if (!v.account_ids.length) throw httpError.badRequest(m('Pilih minimal satu akun.', 'Select at least one account.'), { field: 'account_ids' });
    const s = accountScope(user, 'a');
    const ids = all<{ id: number }>(`SELECT a.id FROM accounts a WHERE ${s.where} AND a.id IN (${v.account_ids.map(() => '?').join(',')})`, ...s.params, ...v.account_ids).map((r) => r.id);
    if (ids.length !== new Set(v.account_ids).size) throw httpError.badRequest(m('Ada akun yang tidak ditemukan atau di luar wewenang Anda.', 'Some accounts were not found or are outside your scope.'), { field: 'account_ids' });
  }
  if (v.destination_id) {
    const d = getDestination(v.destination_id);
    if (!d || !d.enabled || (user.role !== 'super_admin' && !d.reseller_visible)) throw httpError.badRequest(m('Tujuan backup tidak tersedia.', 'The backup destination is not available.'), { field: 'destination_id' });
  }
  void req;
}

// ---------------------------------------------------------------------------------------------
// New-account preparation (restore terminated account + cPanel import)
// ---------------------------------------------------------------------------------------------

export function prepareNewAccount(req: FastifyRequest, actor: SessionUser, b: { owner_id: number; package_id: number; username: string; domain: string }) {
  const owner = get<UserRow>("SELECT * FROM users WHERE id = ? AND role = 'customer'", b.owner_id);
  if (!owner || (actor.role === 'admin' && owner.parent_id !== actor.id)) throw httpError.badRequest(m('Pemilik akun tidak ditemukan.', 'The account owner was not found.'), { field: 'owner_id' });
  let resellerId: number | null = actor.role === 'admin' ? actor.id : null;
  if (actor.role === 'super_admin' && owner.parent_id) {
    const parent = get<{ role: string }>('SELECT role FROM users WHERE id = ?', owner.parent_id);
    if (parent?.role === 'admin') resellerId = owner.parent_id;
  }
  const pkg: PackageRow = loadAssignablePackage(req, actor, b.package_id, resellerId);
  if (resellerId) {
    const reseller = getUserRow(resellerId);
    if (reseller) assertResellerCapacity(reseller, { disk_mb: pkg.disk_mb, bandwidth_mb: pkg.bandwidth_mb }, { isNew: true });
  }
  if (RESERVED_USERNAMES.has(b.username) || get('SELECT id FROM accounts WHERE username = ?', b.username)) throw httpError.conflict(m(`Nama pengguna "${b.username}" sudah dipakai.`, `The username "${b.username}" is already taken.`), { field: 'username' });
  assertDomainAssignable(null, b.domain.toLowerCase(), { override: actor.role === 'super_admin' });
  if (get('SELECT id FROM domains WHERE name = ?', b.domain)) throw httpError.conflict(m(`Domain ${b.domain} sudah terdaftar di server ini.`, `Domain ${b.domain} already exists on this server.`), { field: 'domain' });
  return { owner, resellerId, pkg };
}

const inboxFor = (user: SessionUser) => (user.role === 'super_admin' ? inboxDir() : path.join(inboxDir(), `u${user.id}`));

async function listInbox(user: SessionUser) {
  const dir = inboxFor(user);
  const out: { name: string; size: number; modified: string }[] = [];
  for (const n of await fsp.readdir(dir).catch(() => [] as string[])) {
    if (!/\.(tar\.gz|tgz)$/i.test(n)) continue;
    const st = await fsp.stat(path.join(dir, n)).catch(() => null);
    if (st?.isFile()) out.push({ name: n, size: st.size, modified: sqlDate(st.mtime) });
  }
  return out.sort((a, b) => b.modified.localeCompare(a.modified));
}

async function inboxFile(user: SessionUser, name: string): Promise<string> {
  assertSafeFileName(name);
  if (!/\.(tar\.gz|tgz)$/i.test(name)) throw httpError.badRequest(m('Hanya file .tar.gz atau .tgz.', 'Only .tar.gz or .tgz files.'));
  const full = path.join(inboxFor(user), name);
  const st = await fsp.stat(full).catch(() => null);
  if (!st?.isFile()) throw httpError.notFound(m('File tidak ditemukan di folder impor.', 'The file was not found in the import folder.'));
  return full;
}

// ---------------------------------------------------------------------------------------------

export function registerAdminRoutes(app: FastifyInstance) {
  const base = '/admin/backups';

  // ------------------------------------------------------------------ summary
  app.get(`${base}/summary`, async (req) => {
    const user = requirePerm(req, 'backups.manage');
    const own = user.role === 'super_admin' ? { w: '1=1', p: [] as any[] } : { w: 'reseller_id = ?', p: [user.id] };
    const ownRun = user.role === 'super_admin' ? { w: '1=1', p: [] as any[] } : { w: 'owner_id = ?', p: [user.id] };
    const free = freeBytes(backupRoot());
    return {
      backups: Number(scalar(`SELECT COUNT(*) FROM backups WHERE status = 'ready' AND ${own.w}`, ...own.p)),
      total_bytes: Number(scalar(`SELECT COALESCE(SUM(size_bytes),0) FROM backups WHERE status = 'ready' AND ${own.w}`, ...own.p)),
      orphans: Number(scalar(`SELECT COUNT(*) FROM backups WHERE account_id IS NULL AND ${own.w}`, ...own.p)),
      failed_24h: Number(scalar(`SELECT COUNT(*) FROM backup_runs WHERE status IN ('failed','partial') AND created_at > datetime('now','-1 day') AND ${ownRun.w}`, ...ownRun.p)),
      policies: Number(scalar(`SELECT COUNT(*) FROM backup_policies WHERE enabled = 1 AND ${user.role === 'super_admin' ? '1=1' : 'owner_id = ?'}`, ...(user.role === 'super_admin' ? [] : [user.id]))),
      destinations: user.role === 'super_admin' ? Number(scalar('SELECT COUNT(*) FROM backup_destinations')) : Number(scalar('SELECT COUNT(*) FROM backup_destinations WHERE enabled = 1 AND reseller_visible = 1')),
      last_run: (() => { const r = get<RunRow>(`SELECT * FROM backup_runs WHERE ${ownRun.w} ORDER BY id DESC LIMIT 1`, ...ownRun.p); return r ? runView(r) : null; })(),
      disk_free_bytes: user.role === 'super_admin' ? free : null,
    };
  });

  // ------------------------------------------------------------------ settings
  app.get(`${base}/settings`, async (req) => {
    requireRole(req, 'super_admin');
    return settings();
  });
  app.put(`${base}/settings`, async (req) => {
    requireRole(req, 'super_admin');
    const body = parse(settingsInput, req.body, req);
    const out = patchSetting<BackupSettings>('backups', body);
    audit(req, 'backups.settings', { details: body });
    return out;
  });

  // ------------------------------------------------------------------ destinations
  app.get(`${base}/destinations`, async (req) => {
    const user = requirePerm(req, 'backups.manage');
    const rows = user.role === 'super_admin'
      ? all<DestinationRow>('SELECT * FROM backup_destinations ORDER BY name')
      : all<DestinationRow>('SELECT * FROM backup_destinations WHERE enabled = 1 AND reseller_visible = 1 ORDER BY name');
    if (user.role === 'super_admin') return { items: rows.map(publicDestination) };
    return { items: rows.map((d) => ({ id: d.id, name: d.name, type: d.type })) };
  });

  app.post(`${base}/destinations`, async (req, reply) => {
    requireRole(req, 'super_admin');
    const body = parse(destInput, req.body, req);
    if (get('SELECT id FROM backup_destinations WHERE name = ? COLLATE NOCASE', body.name)) throw httpError.conflict(m('Nama tujuan sudah dipakai.', 'This destination name is already used.'), { field: 'name' });
    const built = await buildConfig(body.type, body.config, undefined, body.name, req);
    const id = insert('backup_destinations', { name: body.name, type: body.type, config: built.config, secrets: built.secrets, enabled: body.enabled, reseller_visible: body.reseller_visible, created_by: req.user!.id });
    audit(req, 'backups.destination_create', { target: body.name, details: { type: body.type } });
    reply.code(201);
    return { ...publicDestination(getDestination(id)!), ...(built.generated_public_key ? { generated_public_key: built.generated_public_key } : {}) };
  });

  app.put(`${base}/destinations/:id`, async (req) => {
    requireRole(req, 'super_admin');
    const d = getDestination(idOf(req));
    if (!d) throw notFound();
    const body = parse(destInput.partial({ type: true, config: true, name: true }), req.body, req);
    if (body.type && body.type !== d.type) throw httpError.badRequest(m('Jenis tujuan tidak dapat diubah. Buat tujuan baru.', 'The destination type cannot be changed. Create a new destination.'), { field: 'type' });
    const name = body.name ?? d.name;
    if (name !== d.name && get('SELECT id FROM backup_destinations WHERE name = ? COLLATE NOCASE AND id <> ?', name, d.id)) throw httpError.conflict(m('Nama tujuan sudah dipakai.', 'This destination name is already used.'), { field: 'name' });
    const patch: Record<string, unknown> = { name, updated_at: sqlDate() };
    let generated: string | undefined;
    if (body.config) {
      const built = await buildConfig(d.type, body.config, d, name, req);
      patch.config = built.config;
      patch.secrets = built.secrets;
      generated = built.generated_public_key;
      patch.last_test_ok = null;
    }
    if (body.enabled !== undefined) patch.enabled = body.enabled;
    if (body.reseller_visible !== undefined) patch.reseller_visible = body.reseller_visible;
    update('backup_destinations', d.id, patch as any);
    audit(req, 'backups.destination_update', { target: name });
    return { ...publicDestination(getDestination(d.id)!), ...(generated ? { generated_public_key: generated } : {}) };
  });

  app.delete(`${base}/destinations/:id`, async (req) => {
    requireRole(req, 'super_admin');
    const d = getDestination(idOf(req));
    if (!d) throw notFound();
    const pol = Number(scalar('SELECT COUNT(*) FROM backup_policies WHERE destination_id = ?', d.id));
    const bk = Number(scalar("SELECT COUNT(*) FROM backups WHERE destination_id = ? AND remote_state = 'uploaded'", d.id));
    if (pol || bk) throw httpError.conflict(m(`Tujuan ini masih dipakai oleh ${pol} kebijakan dan ${bk} backup. Pindahkan atau hapus dulu.`, `This destination is still used by ${pol} policies and ${bk} backups. Move or delete them first.`), { policies: pol, backups: bk });
    run('DELETE FROM backup_destinations WHERE id = ?', d.id);
    audit(req, 'backups.destination_delete', { target: d.name });
    return { ok: true };
  });

  app.post(`${base}/destinations/:id/test`, async (req) => {
    requireRole(req, 'super_admin');
    const d = getDestination(idOf(req));
    if (!d) throw notFound();
    const body = parse(z.object({ accept_host_key: z.boolean().optional() }), req.body ?? {}, req);
    const driver = getDriver(d);
    const r = await driver.test({ acceptHostKey: body.accept_host_key });
    const text = pickMsg(r.message, localeOf(req));
    const patch: Record<string, unknown> = { last_test_at: sqlDate(), last_test_ok: r.ok ? 1 : 0, last_test_message: r.message.id };
    if (driver.patch && Object.keys(driver.patch).length) patch.config = { ...json<any>(d.config, {}), ...driver.patch };
    update('backup_destinations', d.id, patch as any);
    audit(req, 'backups.destination_test', { target: d.name, details: { ok: r.ok } });
    return { ok: r.ok, message: text, needs_host_key: !!r.needs_host_key, fingerprint: r.fingerprint ?? null };
  });

  app.get(`${base}/destinations/:id/files`, async (req) => {
    requireRole(req, 'super_admin');
    const d = getDestination(idOf(req));
    if (!d) throw notFound();
    const items = (await getDriver(d).list('')).filter((i) => /\.(tar\.gz|tgz)$/i.test(i.key)).slice(0, 500);
    return { items };
  });

  // ------------------------------------------------------------------ policies
  app.get(`${base}/policies`, async (req) => {
    const user = requirePerm(req, 'backups.manage');
    const rows = user.role === 'super_admin' ? all<PolicyRow>('SELECT * FROM backup_policies ORDER BY name') : all<PolicyRow>('SELECT * FROM backup_policies WHERE owner_id = ? ORDER BY name', user.id);
    return { items: rows.map(serializePolicy) };
  });

  app.post(`${base}/policies`, async (req, reply) => {
    const user = requirePerm(req, 'backups.manage');
    const v = parse(policyInput, req.body, req);
    // No retention given: use the panel-wide default from the backup settings (not a hard-coded 7).
    if ((req.body as { retention?: unknown } | null)?.retention === undefined) v.retention = settings().default_retention ?? v.retention;
    validatePolicy(user, req, v);
    const id = insert('backup_policies', { ...v, owner_id: user.id });
    scheduleNext(getPolicy(id)!);
    audit(req, 'backups.policy_create', { target: v.name });
    reply.code(201);
    return serializePolicy(getPolicy(id)!);
  });

  app.get(`${base}/policies/:id`, async (req) => serializePolicy(loadPolicy(requirePerm(req, 'backups.manage'), idOf(req))));

  app.put(`${base}/policies/:id`, async (req) => {
    const user = requirePerm(req, 'backups.manage');
    const p = loadPolicy(user, idOf(req));
    const cur = serializePolicy(p);
    const merged = { ...cur, account_ids: cur.account_ids, ...(req.body as object) };
    const v = parse(policyInput, merged, req);
    validatePolicy(user, req, v);
    update('backup_policies', p.id, { ...v, updated_at: sqlDate() });
    scheduleNext(getPolicy(p.id)!);
    audit(req, 'backups.policy_update', { target: v.name });
    return serializePolicy(getPolicy(p.id)!);
  });

  app.delete(`${base}/policies/:id`, async (req) => {
    const user = requirePerm(req, 'backups.manage');
    const p = loadPolicy(user, idOf(req));
    if (get("SELECT id FROM backup_runs WHERE policy_id = ? AND status IN ('queued','running')", p.id)) throw httpError.conflict(m('Kebijakan sedang berjalan.', 'The policy is running right now.'));
    tx(() => {
      run('UPDATE backups SET policy_id = NULL WHERE policy_id = ?', p.id);
      run('DELETE FROM backup_policies WHERE id = ?', p.id);
    });
    audit(req, 'backups.policy_delete', { target: p.name });
    return { ok: true };
  });

  app.post(`${base}/policies/:id/run`, async (req, reply) => {
    const user = requirePerm(req, 'backups.manage');
    const p = loadPolicy(user, idOf(req));
    if (get("SELECT id FROM backup_runs WHERE policy_id = ? AND status IN ('queued','running')", p.id)) throw httpError.conflict(m('Kebijakan ini sedang berjalan.', 'This policy is already running.'));
    if (!policyAccounts(p).length) throw httpError.badRequest(m('Kebijakan ini tidak mencakup akun apa pun.', 'This policy does not cover any account.'));
    const r = startRun(p, 'manual', user.id);
    audit(req, 'backups.policy_run', { target: p.name, details: { runId: r.id } });
    reply.code(202);
    return { run: runView(r), job: getJob(r.job_id!)! };
  });

  // ------------------------------------------------------------------ runs
  app.get(`${base}/runs`, async (req) => {
    const user = requirePerm(req, 'backups.manage');
    const qs = parse(zRunsQuery.extend({ search: z.string().max(200).optional() }), req.query ?? {}, req);
    const q = listQuery(req);
    const where = [user.role === 'super_admin' ? '1=1' : 'owner_id = ?'];
    const params: any[] = user.role === 'super_admin' ? [] : [user.id];
    if (qs.policyId) (where.push('policy_id = ?'), params.push(qs.policyId));
    if (qs.status) (where.push('status = ?'), params.push(qs.status));
    if (q.search) (where.push("policy_name LIKE ? ESCAPE '\\'"), params.push(likeTerm(q.search)));
    const res = paginate<RunRow>(`SELECT * FROM backup_runs WHERE ${where.join(' AND ')}`, params, { page: q.page, perPage: q.perPage, orderBy: 'id DESC' });
    return { ...res, items: res.items.map((r) => runView(r)) };
  });

  app.get(`${base}/runs/:id`, async (req) => {
    const user = requirePerm(req, 'backups.manage');
    const r = get<RunRow>('SELECT * FROM backup_runs WHERE id = ?', idOf(req));
    if (!r || (user.role !== 'super_admin' && r.owner_id !== user.id)) throw notFound();
    const backups = all<BackupRow>('SELECT * FROM backups WHERE run_id = ? ORDER BY id', r.id).map((b) => serializeBackup(b, { staff: true }));
    return { ...runView(r, true), backups };
  });

  // ------------------------------------------------------------------ backups
  app.get(`${base}/backups`, async (req) => {
    const user = requirePerm(req, 'backups.manage');
    const qs = parse(zBackupsQuery, req.query ?? {}, req);
    const q = listQuery(req);
    const where = [user.role === 'super_admin' ? '1=1' : 'reseller_id = ?'];
    const params: any[] = user.role === 'super_admin' ? [] : [user.id];
    if (qs.accountId) (where.push('account_id = ?'), params.push(qs.accountId));
    if (qs.type) (where.push('type = ?'), params.push(qs.type));
    if (qs.kind) (where.push('kind = ?'), params.push(qs.kind));
    if (qs.status) (where.push('status = ?'), params.push(qs.status));
    if (qs.orphan === '1') where.push('account_id IS NULL');
    if (qs.policyId) (where.push('policy_id = ?'), params.push(qs.policyId));
    if (q.search) (where.push("(username LIKE ? ESCAPE '\\' OR primary_domain LIKE ? ESCAPE '\\' OR note LIKE ? ESCAPE '\\')"), params.push(likeTerm(q.search), likeTerm(q.search), likeTerm(q.search)));
    const res = paginate<BackupRow>(`SELECT * FROM backups WHERE ${where.join(' AND ')}`, params, { page: q.page, perPage: q.perPage, orderBy: 'id DESC' });
    return { ...res, items: res.items.map((b) => serializeBackup(b, { staff: true })) };
  });

  app.get(`${base}/backups/:id`, async (req) => {
    const user = requirePerm(req, 'backups.manage');
    const b = loadAdminBackup(user, idOf(req));
    const restores = all<RestoreRow>('SELECT * FROM backup_restores WHERE backup_id = ? ORDER BY id DESC LIMIT 20', b.id).map((r) => serializeRestore(r));
    return { ...serializeBackup(b, { staff: true }), restores };
  });

  app.delete(`${base}/backups/:id`, async (req) => {
    const user = requirePerm(req, 'backups.manage');
    const b = loadAdminBackup(user, idOf(req));
    if (b.status === 'creating') throw httpError.conflict(m('Backup sedang dibuat.', 'The backup is still being created.'));
    const r = await deleteBackup(b);
    audit(req, 'backups.delete', { accountId: b.account_id, target: `#${b.id}`, details: { orphan: b.account_id === null, remote_error: r.remote_error } });
    return { ok: true, ...(r.remote_error ? { warning: m('Salinan jarak jauh tidak dapat dihapus.', 'The remote copy could not be deleted.') } : {}) };
  });

  app.get(`${base}/backups/:id/download`, async (req, reply) => {
    const user = requirePerm(req, 'backups.manage');
    const b = loadAdminBackup(user, idOf(req));
    if (b.status !== 'ready') throw httpError.conflict(m('Backup belum siap.', 'The backup is not ready.'));
    const local = await ensureLocalArchive(b);
    const st = await fsp.stat(local.machine);
    audit(req, 'backups.download', { accountId: b.account_id, target: `#${b.id}`, details: { size: st.size } });
    reply.header('content-type', 'application/gzip');
    reply.header('content-length', st.size);
    reply.header('content-disposition', `attachment; filename="${path.basename(b.file ?? `${b.username}-${b.id}.tar.gz`).replace(/[^A-Za-z0-9._-]/g, '_')}"`);
    reply.header('x-content-type-options', 'nosniff');
    const stream = createReadStream(local.machine);
    stream.on('close', () => void local.cleanup());
    return reply.send(stream);
  });

  /** Restore a terminated account (orphan backup) into a brand new account. */
  app.post(`${base}/backups/:id/restore-account`, async (req, reply) => {
    const user = requirePerm(req, 'backups.manage');
    const b = loadAdminBackup(user, idOf(req));
    if (b.status !== 'ready') throw httpError.conflict(m('Backup belum siap.', 'The backup is not ready.'));
    if (b.account_id !== null) throw httpError.conflict(m('Akun asal backup ini masih ada. Gunakan pemulihan biasa dari halaman akun.', 'The original account still exists. Use the normal restore from the account page.'));
    const body = parse(z.object({ owner_id: zId, package_id: zId, username: zSystemUsername.optional(), domain: zDomain.optional(), password: zPassword.optional() }), req.body, req);
    const username = body.username ?? b.username;
    const domain = body.domain ?? b.primary_domain;
    if (!domain) throw httpError.badRequest(m('Domain utama wajib diisi.', 'The primary domain is required.'), { field: 'domain' });
    const prep = prepareNewAccount(req, user, { owner_id: body.owner_id, package_id: body.package_id, username, domain });
    const restoreId = createRestoreRow({ backup: b, account: null, kind: 'account', items: { username, domain, owner_id: body.owner_id, package_id: body.package_id }, requestedBy: user.id, username });
    const jobId = enqueue('backups.recreate', { restoreId, backupId: b.id, owner_id: prep.owner.id, resellerId: prep.resellerId, packageId: prep.pkg.id, username, domain, password: body.password }, { title: `Pulihkan akun ${username} dari backup #${b.id}`, userId: user.id });
    run('UPDATE backup_restores SET job_id = ? WHERE id = ?', jobId, restoreId);
    audit(req, 'backups.restore_account', { target: username, details: { backup: b.id, domain } });
    reply.code(202);
    return { job: getJob(jobId)!, restore: { id: restoreId } };
  });

  // ------------------------------------------------------------------ restore jobs
  app.get(`${base}/restores`, async (req) => {
    const user = requirePerm(req, 'backups.manage');
    const qs = parse(zRestoresQuery.extend({ search: z.string().max(200).optional() }), req.query ?? {}, req);
    const q = listQuery(req);
    const where = user.role === 'super_admin' ? '1=1' : '(requested_by = ? OR account_id IN (SELECT id FROM accounts WHERE reseller_id = ?))';
    const params: any[] = user.role === 'super_admin' ? [] : [user.id, user.id];
    const search = q.search ? " AND username LIKE ? ESCAPE '\\'" : '';
    const res = paginate<RestoreRow>(`SELECT * FROM backup_restores WHERE ${where}${qs.status ? ' AND status = ?' : ''}${search}`, [...params, ...(qs.status ? [qs.status] : []), ...(q.search ? [likeTerm(q.search)] : [])], { page: q.page, perPage: q.perPage, orderBy: 'id DESC' });
    return { ...res, items: res.items.map((r) => serializeRestore(r)) };
  });

  const loadRestore = (user: SessionUser, id: number): RestoreRow => {
    const r = get<RestoreRow>('SELECT * FROM backup_restores WHERE id = ?', id);
    if (!r) throw notFound();
    if (user.role !== 'super_admin' && r.requested_by !== user.id && !(r.account_id && get('SELECT id FROM accounts WHERE id = ? AND reseller_id = ?', r.account_id, user.id))) throw notFound();
    return r;
  };

  app.get(`${base}/restores/:id`, async (req) => serializeRestore(loadRestore(requirePerm(req, 'backups.manage'), idOf(req)), true));

  /** One-time reveal of generated credentials (new account password, recreated database users). */
  app.post(`${base}/restores/:id/credentials`, async (req) => {
    const user = requirePerm(req, 'backups.manage');
    const r = loadRestore(user, idOf(req));
    if (!r.secrets) throw httpError.notFound(m('Kredensial sudah ditampilkan atau tidak ada.', 'The credentials were already shown or do not exist.'));
    const secrets = unseal<any>(r.secrets, null);
    run("UPDATE backup_restores SET secrets = '' WHERE id = ?", r.id);
    audit(req, 'backups.credentials_reveal', { accountId: r.account_id, target: `#${r.id}` });
    return { account_password: secrets?.account_password ?? null, db_users: secrets?.db_users ?? [] };
  });

  // ------------------------------------------------------------------ cPanel import
  app.get(`${base}/import/inbox`, async (req) => {
    const user = requirePerm(req, 'backups.import');
    return { items: await listInbox(user), directory: inboxFor(user) };
  });

  app.post(`${base}/import/upload`, async (req, reply) => {
    const user = requirePerm(req, 'backups.import');
    if (!req.isMultipart()) throw httpError.badRequest(m('Permintaan harus berupa multipart/form-data.', 'The request must be multipart/form-data.'));
    assertFreeSpace();
    const part = await req.file();
    if (!part) throw httpError.badRequest(m('Tidak ada file yang diunggah.', 'No file was uploaded.'));
    const name = (part.filename || '').replace(/[^A-Za-z0-9._-]/g, '_');
    if (!/\.(tar\.gz|tgz)$/i.test(name) || !/^[A-Za-z0-9]/.test(name)) {
      part.file.resume();
      throw httpError.badRequest(m('Hanya file backup cPanel .tar.gz / .tgz.', 'Only cPanel backup .tar.gz / .tgz files.'));
    }
    const dir = inboxFor(user);
    await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
    const dest = path.join(dir, name);
    try {
      await pipeline(part.file, createWriteStream(`${dest}.partial`, { mode: 0o600 }));
      if ((part.file as any).truncated) throw httpError.badRequest(m('File melebihi batas unggahan web (1 GB). Salin lewat SFTP/SCP ke folder impor.', 'The file exceeds the web upload limit (1 GB). Copy it over SFTP/SCP into the import folder.'));
      await fsp.rename(`${dest}.partial`, dest);
    } catch (e) {
      await fsp.rm(`${dest}.partial`, { force: true }).catch(() => {});
      throw e;
    }
    audit(req, 'backups.import_upload', { target: name });
    reply.code(201);
    return { name, size: (await fsp.stat(dest)).size };
  });

  app.delete(`${base}/import/inbox/:name`, async (req) => {
    const user = requirePerm(req, 'backups.import');
    const file = await inboxFile(user, String((req.params as any).name));
    await fsp.rm(file, { force: true });
    audit(req, 'backups.import_delete', { target: path.basename(file) });
    return { ok: true };
  });

  app.post(`${base}/import/inbox/from-destination`, async (req, reply) => {
    const user = requireRole(req, 'super_admin');
    const body = parse(z.object({ destination_id: zId, key: z.string().min(1).max(500) }), req.body, req);
    const d = getDestination(body.destination_id);
    if (!d) throw notFound();
    cleanKey(body.key);
    const name = assertSafeFileName(path.posix.basename(body.key));
    if (!/\.(tar\.gz|tgz)$/i.test(name)) throw httpError.badRequest(m('Hanya file .tar.gz / .tgz.', 'Only .tar.gz / .tgz files.'));
    const dir = inboxFor(user);
    await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
    await getDriver(d).get(body.key, path.join(dir, name));
    audit(req, 'backups.import_fetch', { target: name, details: { destination: d.name } });
    reply.code(201);
    return { name };
  });

  app.post(`${base}/import/analyze`, async (req, reply) => {
    const user = requirePerm(req, 'backups.import');
    const body = parse(z.object({ file: z.string().min(1).max(250) }), req.body, req);
    const file = await inboxFile(user, body.file);
    const jobId = enqueue('backups.analyze', { file }, { title: `Analisis backup cPanel: ${body.file}`, userId: user.id });
    reply.code(202);
    return { job: getJob(jobId)! };
  });

  app.post(`${base}/import`, async (req, reply) => {
    const user = requirePerm(req, 'backups.import');
    const body = parse(z.object({ file: z.string().min(1).max(250), owner_id: zId, package_id: zId, username: zSystemUsername, domain: zDomain, password: zPassword.optional(), keep_source: z.boolean().default(false) }), req.body, req);
    const file = await inboxFile(user, body.file);
    const prep = prepareNewAccount(req, user, body);
    const restoreId = createRestoreRow({ backup: null, account: null, kind: 'import', items: { file: body.file, username: body.username, domain: body.domain, owner_id: body.owner_id, package_id: body.package_id }, requestedBy: user.id, username: body.username });
    const jobId = enqueue('backups.import', { restoreId, file, owner_id: prep.owner.id, resellerId: prep.resellerId, packageId: prep.pkg.id, username: body.username, domain: body.domain, password: body.password, keepSource: body.keep_source, diskLimitMb: prep.pkg.disk_mb }, { title: `Impor cPanel ${body.file} -> ${body.username}`, userId: user.id });
    run('UPDATE backup_restores SET job_id = ? WHERE id = ?', jobId, restoreId);
    audit(req, 'backups.import', { target: body.username, details: { file: body.file, domain: body.domain } });
    reply.code(202);
    return { job: getJob(jobId)!, restore: { id: restoreId } };
  });
}

void nextRunAt;
void seal;
void requireUser;
