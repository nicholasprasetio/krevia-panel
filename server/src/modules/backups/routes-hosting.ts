/**
 * Hosting area: /api/accounts/:accountId/backups/...
 */
import { createReadStream } from 'node:fs';
import fsp from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { audit } from '../../core/audit.ts';
import { isStaff, loadAccount } from '../../core/auth.ts';
import { all, get, insert, json, paginate, scalar } from '../../core/db.ts';
import { accountLimits } from '../../core/features.ts';
import { httpError, likeTerm, listQuery, localeOf, parse, pickMsg } from '../../core/http.ts';
import { enqueue, getJob } from '../../core/jobs.ts';
import type { AccountRow } from '../../core/types.ts';
import { sqlDate } from '../../core/util.ts';
import { sha256File, archiveIndex, browseEntries, readIndex, readManifest } from './archive.ts';
import { assertIdle, cleanRel, createRestoreRow, customerBackupCount, deleteBackup, ensureLocalArchive, reserveBackup } from './engine.ts';
import {
  BACKUP_TYPES, KINDS, assertFreeSpace, getBackup, hasLocal, localFile, m, remoteIndexFile, serializeBackup, settings,
  type BackupRow, type RestoreRow,
} from './lib.ts';
import { policyCovers } from './scheduler.ts';

const idOf = (req: FastifyRequest, key = 'accountId') => (req.params as any)[key];

const zEngine = z.enum(['mysql', 'postgresql']);
const zDbName = z.string().regex(/^[A-Za-z0-9_]{1,64}$/, 'Nama database tidak valid. / Invalid database name.');
const zExclude = z.string().trim().min(1).max(200).regex(/^[A-Za-z0-9._@ /+-]+$/, 'Path pengecualian tidak valid. / Invalid exclude path.');
const zListQuery = z.object({
  type: z.enum(BACKUP_TYPES).optional(),
  kind: z.enum(KINDS).optional(),
  status: z.enum(['creating', 'ready', 'failed']).optional(),
  search: z.string().max(200).optional(),
});
const zRestoreStatus = z.object({ status: z.enum(['queued', 'running', 'done', 'partial', 'failed']).optional() });
const zBrowseQuery = z.object({ path: z.string().max(1000).optional(), search: z.string().max(200).optional() });

export function loadBackup(req: FastifyRequest, account: AccountRow, id: unknown): BackupRow {
  const b = getBackup(Number(id));
  if (!b || b.account_id !== account.id) throw httpError.notFound({ id: 'Backup tidak ditemukan.', en: 'Backup not found.' });
  if (!isStaff(req.user) && !b.customer_visible) throw httpError.notFound({ id: 'Backup tidak ditemukan.', en: 'Backup not found.' });
  return b;
}

export function serializeRestore(r: RestoreRow, withLog = false) {
  return {
    id: r.id,
    backup_id: r.backup_id,
    account_id: r.account_id,
    username: r.username,
    kind: r.kind,
    items: json(r.items, {}),
    status: r.status,
    job_id: r.job_id,
    result: json<any>(r.result, {}),
    has_credentials: !!r.secrets,
    requested_by: r.requested_by,
    created_at: r.created_at,
    started_at: r.started_at,
    finished_at: r.finished_at,
    ...(withLog ? { log: r.log } : {}),
  };
}

function assertReady(b: BackupRow) {
  if (b.status !== 'ready') throw httpError.conflict({ id: 'Backup ini belum selesai atau gagal dibuat.', en: 'This backup is not finished or failed to build.' });
}

function queueRestore(req: FastifyRequest, account: AccountRow, b: BackupRow, kind: string, items: Record<string, unknown>, opts: Record<string, unknown>) {
  assertReady(b);
  assertIdle(account.id);
  const user = req.user!;
  const restoreId = createRestoreRow({ backup: b, account, kind, items, requestedBy: user.id });
  const jobId = enqueue('backups.restore', { restoreId, backupId: b.id, accountId: account.id, opts }, { title: `Pulihkan backup #${b.id} (${account.username})`, accountId: account.id, userId: user.id });
  return { restoreId, jobId };
}

export function registerHostingRoutes(app: FastifyInstance) {
  const base = '/accounts/:accountId/backups';

  app.get(base, async (req) => {
    const account = loadAccount(req, idOf(req), { feature: 'backups' });
    const qs = parse(zListQuery, req.query ?? {}, req);
    const q = listQuery(req);
    const where = ['account_id = ?'];
    const params: any[] = [account.id];
    if (!isStaff(req.user)) where.push('customer_visible = 1');
    if (qs.type) (where.push('type = ?'), params.push(qs.type));
    if (qs.kind) (where.push('kind = ?'), params.push(qs.kind));
    if (qs.status) (where.push('status = ?'), params.push(qs.status));
    if (q.search) (where.push("(note LIKE ? ESCAPE '\\' OR username LIKE ? ESCAPE '\\')"), params.push(likeTerm(q.search), likeTerm(q.search)));
    const res = paginate<BackupRow>(`SELECT * FROM backups WHERE ${where.join(' AND ')}`, params, { page: q.page, perPage: q.perPage, orderBy: 'id DESC' });
    const lim = accountLimits(account).max_backups;
    return { ...res, items: res.items.map((b) => serializeBackup(b)), limit: { max: lim, used: customerBackupCount(account.id) } };
  });

  app.get(`${base}/summary`, async (req) => {
    const account = loadAccount(req, idOf(req), { feature: 'backups' });
    const vis = isStaff(req.user) ? '' : ' AND customer_visible = 1';
    const last = get<BackupRow>(`SELECT * FROM backups WHERE account_id = ? AND status = 'ready'${vis} ORDER BY id DESC LIMIT 1`, account.id);
    const policies = policyCandidates(account);
    const next = policies.map((p) => p.next_run_at).filter(Boolean).sort()[0] ?? null;
    return {
      total: Number(scalar(`SELECT COUNT(*) FROM backups WHERE account_id = ?${vis}`, account.id)),
      ready: Number(scalar(`SELECT COUNT(*) FROM backups WHERE account_id = ? AND status = 'ready'${vis}`, account.id)),
      total_bytes: Number(scalar(`SELECT COALESCE(SUM(size_bytes),0) FROM backups WHERE account_id = ? AND status = 'ready'${vis}`, account.id)),
      last_backup: last ? serializeBackup(last) : null,
      next_scheduled_at: next,
      scheduled_policies: policies.length,
      limit: { max: accountLimits(account).max_backups, used: customerBackupCount(account.id) },
      busy: Number(scalar("SELECT COUNT(*) FROM backups WHERE account_id = ? AND status = 'creating'", account.id)) > 0,
      types: BACKUP_TYPES,
    };
  });

  app.post(base, async (req, reply) => {
    const account = loadAccount(req, idOf(req), { feature: 'backups', write: true });
    const body = parse(
      z.object({
        type: z.enum(BACKUP_TYPES).default('full'),
        note: z.string().trim().max(200).optional(),
        databases: z.array(z.object({ engine: zEngine, name: zDbName })).max(100).optional(),
        excludes: z.array(zExclude).max(50).optional(),
      }),
      req.body,
      req,
    );
    if (!settings().enabled && !isStaff(req.user)) throw httpError.forbidden(m('Fitur backup sedang dinonaktifkan oleh administrator.', 'Backups are currently disabled by the administrator.'));
    for (const e of body.excludes ?? []) {
      if (e.split('/').includes('..') || e.startsWith('/')) {
        const em = m(`Path pengecualian tidak valid: ${e}. Pakai path relatif dari folder home, tanpa "..".`, `Invalid exclude path: ${e}. Use a path relative to the home folder, without "..".`);
        throw httpError.badRequest(em, { fields: { excludes: pickMsg(em, localeOf(req)) } });
      }
    }
    const b = reserveBackup(account, { type: body.type, kind: 'manual', note: body.note, createdBy: req.user!.id, enforceLimit: !isStaff(req.user) });
    const jobId = enqueue('backups.create', { backupId: b.id, databases: body.databases, excludes: body.excludes }, { title: `Backup ${body.type}: ${account.username}`, accountId: account.id, userId: req.user!.id });
    audit(req, 'backups.create', { accountId: account.id, target: `#${b.id}`, details: { type: body.type } });
    reply.code(202);
    return { job: getJob(jobId)!, backup: serializeBackup(b) };
  });

  // ------------------------------------------------------------------ restores (before /:id so "restores" is not an id)
  app.get(`${base}/restores`, async (req) => {
    const account = loadAccount(req, idOf(req), { feature: 'backups' });
    const qs = parse(zRestoreStatus.extend({ search: z.string().max(200).optional() }), req.query ?? {}, req);
    const q = listQuery(req);
    const res = paginate<RestoreRow>(`SELECT * FROM backup_restores WHERE account_id = ?${qs.status ? ' AND status = ?' : ''}`, [account.id, ...(qs.status ? [qs.status] : [])], { page: q.page, perPage: q.perPage, orderBy: 'id DESC' });
    return { ...res, items: res.items.map((r) => serializeRestore(r)) };
  });

  app.get(`${base}/restores/:restoreId`, async (req) => {
    const account = loadAccount(req, idOf(req), { feature: 'backups' });
    const r = get<RestoreRow>('SELECT * FROM backup_restores WHERE id = ? AND account_id = ?', Number(idOf(req, 'restoreId')), account.id);
    if (!r) throw httpError.notFound();
    return serializeRestore(r, true);
  });

  app.post(`${base}/upload`, async (req, reply) => {
    const account = loadAccount(req, idOf(req), { feature: 'backups', write: true });
    if (!req.isMultipart()) throw httpError.badRequest(m('Permintaan harus berupa multipart/form-data.', 'The request must be multipart/form-data.'));
    assertFreeSpace();
    if (!isStaff(req.user)) {
      const { assertLimit } = await import('../../core/features.ts');
      assertLimit(account, 'max_backups', customerBackupCount(account.id));
    }
    const part = await req.file();
    if (!part) throw httpError.badRequest(m('Tidak ada file yang diunggah.', 'No file was uploaded.'));
    const note = typeof (part.fields as any)?.note?.value === 'string' ? String((part.fields as any).note.value).slice(0, 200) : null;
    if (!/\.(tar\.gz|tgz)$/i.test(part.filename || '')) {
      part.file.resume();
      throw httpError.badRequest(m('Hanya file .tar.gz hasil backup Krevia yang dapat diunggah.', 'Only .tar.gz files produced by Krevia backups can be uploaded.'));
    }
    const rel = `${account.id}/uploaded-${Date.now()}-${randomBytes(3).toString('hex')}.tar.gz`;
    const dest = localFile(rel);
    await fsp.mkdir(path.dirname(dest), { recursive: true, mode: 0o700 });
    try {
      await pipeline(part.file, createWriteStream(`${dest}.partial`, { mode: 0o600 }));
      if ((part.file as any).truncated) throw httpError.badRequest(m('File melebihi batas ukuran unggahan (1 GB). Letakkan file lewat SFTP/administrator.', 'The file exceeds the upload limit (1 GB). Ask the administrator to place it on the server.'));
      await fsp.rename(`${dest}.partial`, dest);
      const mf = await readManifest(dest);
      if (!mf) throw httpError.badRequest(m('File bukan backup Krevia yang valid.', 'The file is not a valid Krevia backup.'));
      if (mf.account.username !== account.username) throw httpError.badRequest(m('Backup ini berasal dari akun lain dan tidak dapat diunggah ke akun ini.', 'This backup belongs to another account and cannot be uploaded here.'));
      const st = await fsp.stat(dest);
      const id = insert('backups', {
        account_id: account.id, username: account.username, primary_domain: account.primary_domain, owner_id: account.owner_id, reseller_id: account.reseller_id,
        type: (BACKUP_TYPES as readonly string[]).includes(mf.type) ? mf.type : 'full', kind: 'uploaded', status: 'ready', file: rel, size_bytes: st.size, sha256: await sha256File(dest),
        includes: { files: mf.includes.files, mail: mf.includes.mail, dns: mf.includes.dns, databases: mf.databases.map((d) => ({ engine: d.engine, name: d.name })), domains: mf.domains.map((d) => d.name), mailboxes: mf.mailboxes.length, uploaded_from: part.filename },
        note, created_by: req.user!.id, finished_at: sqlDate(),
      });
      audit(req, 'backups.upload', { accountId: account.id, target: `#${id}`, details: { size: st.size } });
      reply.code(201);
      return serializeBackup(getBackup(id)!);
    } catch (e) {
      await fsp.rm(`${dest}.partial`, { force: true }).catch(() => {});
      await fsp.rm(dest, { force: true }).catch(() => {});
      throw e;
    }
  });

  app.get(`${base}/:id`, async (req) => {
    const account = loadAccount(req, idOf(req), { feature: 'backups' });
    const b = loadBackup(req, account, idOf(req, 'id'));
    const restores = all<RestoreRow>('SELECT * FROM backup_restores WHERE backup_id = ? AND account_id = ? ORDER BY id DESC LIMIT 20', b.id, account.id);
    return { ...serializeBackup(b, { staff: isStaff(req.user) }), restores: restores.map((r) => serializeRestore(r)) };
  });

  app.get(`${base}/:id/download`, async (req, reply) => {
    const account = loadAccount(req, idOf(req), { feature: 'backups' });
    const b = loadBackup(req, account, idOf(req, 'id'));
    assertReady(b);
    const local = await ensureLocalArchive(b);
    const st = await fsp.stat(local.machine);
    audit(req, 'backups.download', { accountId: account.id, target: `#${b.id}`, details: { size: st.size } });
    const name = path.basename(b.file ?? `${b.username}-${b.type}-${b.id}.tar.gz`).replace(/[^A-Za-z0-9._-]/g, '_');
    reply.header('content-type', 'application/gzip');
    reply.header('content-length', st.size);
    reply.header('content-disposition', `attachment; filename="${name}"`);
    reply.header('x-content-type-options', 'nosniff');
    const stream = createReadStream(local.machine);
    stream.on('close', () => void local.cleanup());
    return reply.send(stream);
  });

  app.delete(`${base}/:id`, async (req) => {
    const account = loadAccount(req, idOf(req), { feature: 'backups', write: true });
    const b = loadBackup(req, account, idOf(req, 'id'));
    if (!isStaff(req.user) && b.kind === 'scheduled') {
      throw httpError.forbidden(m('Backup terjadwal dikelola oleh administrator dan akan dihapus otomatis sesuai masa simpan.', 'Scheduled backups are managed by the administrator and expire automatically.'));
    }
    if (b.status === 'creating') throw httpError.conflict(m('Backup sedang dibuat. Tunggu sampai selesai.', 'The backup is still being created. Wait until it finishes.'));
    const r = await deleteBackup(b);
    audit(req, 'backups.delete', { accountId: account.id, target: `#${b.id}`, details: { remote_error: r.remote_error } });
    return { ok: true, ...(r.remote_error ? { warning: m('Salinan jarak jauh tidak dapat dihapus.', 'The remote copy could not be deleted.') } : {}) };
  });

  app.get(`${base}/:id/browse`, async (req) => {
    const account = loadAccount(req, idOf(req), { feature: 'backups' });
    const b = loadBackup(req, account, idOf(req, 'id'));
    assertReady(b);
    const q = parse(zBrowseQuery, req.query ?? {}, req);
    const dir = q.path ? cleanRel(q.path) : '';
    // remote-only backups: the index is kept locally after the first fetch, so browsing does not download again
    let idx = hasLocal(b) ? null : await readIndex(remoteIndexFile(b));
    if (!idx) {
      const local = await ensureLocalArchive(b);
      try {
        idx = await archiveIndex(local.machine, hasLocal(b) ? undefined : remoteIndexFile(b));
      } finally {
        await local.cleanup();
      }
    }
    const items = browseEntries(idx.entries, dir, q.search ?? '').map((e) => ({ name: e.path.split('/').pop()!, path: e.path, type: e.type, size: e.size, modified: e.mtime ? new Date(e.mtime * 1000).toISOString().slice(0, 19).replace('T', ' ') : null }));
    return { path: dir, parent: dir.includes('/') ? dir.slice(0, dir.lastIndexOf('/')) : dir ? '' : null, items, truncated: idx.truncated };
  });

  app.post(`${base}/:id/restore`, async (req, reply) => {
    const account = loadAccount(req, idOf(req), { feature: 'backups', write: true });
    const b = loadBackup(req, account, idOf(req, 'id'));
    assertReady(b);
    const body = parse(
      z.object({
        parts: z.array(z.enum(['files', 'databases', 'email', 'dns'])).min(1).max(4).optional(),
        overwrite: z.boolean().default(true),
        databases: z.array(z.object({ engine: zEngine, name: zDbName })).max(100).optional(),
      }),
      req.body,
      req,
    );
    const includes = json<any>(b.includes, {});
    const parts = body.parts ?? (['files', 'databases', 'email', 'dns'] as const).filter((p) => (p === 'files' ? includes.files : p === 'databases' ? includes.databases?.length : p === 'email' ? includes.mail : includes.dns));
    if (!parts.length) throw httpError.badRequest(m('Backup ini tidak berisi data yang dapat dipulihkan.', 'This backup contains nothing to restore.'));
    const { restoreId, jobId } = queueRestore(req, account, b, parts.length === 4 ? 'full' : parts.length === 1 ? (parts[0] === 'files' ? 'files' : parts[0] === 'databases' ? 'databases' : parts[0] === 'email' ? 'email' : 'dns') : 'full', { parts, overwrite: body.overwrite, databases: body.databases }, { parts, overwrite: body.overwrite, databases: body.databases });
    audit(req, 'backups.restore', { accountId: account.id, target: `#${b.id}`, details: { parts, overwrite: body.overwrite } });
    reply.code(202);
    return { job: getJob(jobId)!, restore: { id: restoreId } };
  });

  app.post(`${base}/:id/restore/files`, async (req, reply) => {
    const account = loadAccount(req, idOf(req), { feature: 'backups', write: true });
    const b = loadBackup(req, account, idOf(req, 'id'));
    assertReady(b);
    const body = parse(z.object({ paths: z.array(z.string().min(1).max(1000)).min(1).max(200), overwrite: z.boolean().default(false), into: z.string().max(500).optional() }), req.body, req);
    const paths = body.paths.map((p) => cleanRel(p));
    const into = body.into ? cleanRel(body.into) : undefined;
    const { restoreId, jobId } = queueRestore(req, account, b, 'file', { paths, into, overwrite: body.overwrite }, { paths, into, overwrite: body.overwrite });
    audit(req, 'backups.restore_files', { accountId: account.id, target: `#${b.id}`, details: { count: paths.length, into } });
    reply.code(202);
    return { job: getJob(jobId)!, restore: { id: restoreId } };
  });

  app.post(`${base}/:id/restore/database`, async (req, reply) => {
    const account = loadAccount(req, idOf(req), { feature: 'backups', write: true });
    const b = loadBackup(req, account, idOf(req, 'id'));
    assertReady(b);
    const body = parse(z.object({ engine: zEngine.default('mysql'), name: zDbName, as: zDbName.optional() }), req.body, req);
    const inBackup = (json<any>(b.includes, {}).databases ?? []).some((d: any) => d.engine === body.engine && d.name === body.name);
    if (!inBackup) throw httpError.notFound(m('Database itu tidak ada di backup ini.', 'That database is not in this backup.'));
    const target = body.as ?? body.name;
    if (!target.startsWith(`${account.username}_`)) {
      const em = m(`Nama database harus diawali "${account.username}_".`, `The database name must start with "${account.username}_".`);
      throw httpError.badRequest(em, { fields: { [body.as ? 'as' : 'name']: pickMsg(em, localeOf(req)) } });
    }
    const { restoreId, jobId } = queueRestore(req, account, b, 'database', { engine: body.engine, name: body.name, as: target }, { parts: ['databases'], overwrite: true, databases: [{ engine: body.engine, name: body.name, as: target }] });
    audit(req, 'backups.restore_database', { accountId: account.id, target: body.name, details: { backup: b.id, as: target } });
    reply.code(202);
    return { job: getJob(jobId)!, restore: { id: restoreId } };
  });
}

/** Active policies that would back up this account (used for "next scheduled backup"). */
function policyCandidates(account: AccountRow) {
  return all<any>('SELECT * FROM backup_policies WHERE enabled = 1').filter((p) => policyCovers(p, account));
}
