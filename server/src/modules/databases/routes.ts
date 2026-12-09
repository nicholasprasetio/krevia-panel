/** Hosting-area routes: /api/accounts/:accountId/databases/… (customer + staff in scope). */
import { createReadStream, createWriteStream, statSync } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { audit } from '../../core/audit.ts';
import { isStaff, loadAccount, requireUser } from '../../core/auth.ts';
import { all, get, json, paginate } from '../../core/db.ts';
import { accountHasFeature, accountLimits } from '../../core/features.ts';
import { httpError, likeTerm, listQuery, parse, sortColumn } from '../../core/http.ts';
import { enqueue, getJob } from '../../core/jobs.ts';
import { getSetting } from '../../core/settings.ts';
import { sys } from '../../core/system.ts';
import type { AccountRow } from '../../core/types.ts';
import { randomAlnum } from '../../core/util.ts';
import { zPassword } from '../../core/validators.ts';
import { getPolicy } from './admin.ts';
import { UPLOAD_DIR } from './dump.ts';
import {
  CHARSETS, defaultPort, engineLabel, ENGINES, nameField, PRIVILEGES, parseRemoteHost, zEngine, type DbEngine,
} from './lib.ts';
import { assertTable, browseTable, exportCsv, runScript, tableStructure, type ManagerConn } from './manager.ts';
import {
  addRemoteHost, countDatabases, createDatabase, createUser, deleteUser, dropDatabaseRow, findDb, findUser, grantsOfDb, grantsOfUser, getDb, maintain, openManager,
  refreshSize, removeBackup, removeGrant, removeRemoteHost, reserveBackup, setGrant, setLocked, setPassword,
  type BackupRec, type DbRec, type HostRec, type UserRec,
} from './ops.ts';

type Req = FastifyRequest;
const pid = (req: Req, key: string): number => {
  const n = Number((req.params as any)[key]);
  if (!Number.isInteger(n) || n <= 0) throw httpError.notFound();
  return n;
};

/** Load the account of the URL; `feature` is an extra package feature that customers need (staff bypass). */
function acct(req: Req, o: { write?: boolean; feature?: string } = {}): AccountRow {
  const account = loadAccount(req, (req.params as any).accountId, { write: o.write });
  if (!isStaff(requireUser(req))) {
    // the module is available when the package has MariaDB (`databases`) or PostgreSQL (`postgresql`)
    if (!accountHasFeature(account, 'databases') && !accountHasFeature(account, 'postgresql')) throw httpError.featureDisabled();
    if (o.feature && !accountHasFeature(account, o.feature)) throw httpError.featureDisabled();
  }
  return account;
}
/** Customers need `databases` for MariaDB objects and `postgresql` for PostgreSQL objects. */
function needEngine(req: Req, account: AccountRow, engine: DbEngine) {
  if (!isStaff(requireUser(req)) && !accountHasFeature(account, engine === 'postgresql' ? 'postgresql' : 'databases')) throw httpError.featureDisabled();
}
const dbOr404 = (req: Req, account: AccountRow, key = 'dbId'): DbRec => {
  const db = findDb(account.id, pid(req, key));
  if (!db) throw httpError.notFound({ id: 'Database tidak ditemukan.', en: 'Database not found.' });
  needEngine(req, account, db.engine);
  return db;
};
const userOr404 = (req: Req, account: AccountRow, key = 'userId'): UserRec => {
  const u = findUser(account.id, pid(req, key));
  if (!u) throw httpError.notFound({ id: 'Pengguna database tidak ditemukan.', en: 'Database user not found.' });
  needEngine(req, account, u.engine);
  return u;
};

const zTableParam = z.string().min(1).max(128).refine((s) => !s.includes('\0'), { message: 'Nama tabel tidak valid. / Invalid table name.' });
const tableParam = (req: Req): string => parse(z.object({ table: zTableParam }).passthrough(), req.params, req).table;

const engineOf = (v: unknown): DbEngine | undefined => (ENGINES as readonly string[]).includes(String(v)) ? (v as DbEngine) : undefined;

function connectionInfo(engine: DbEngine) {
  const server = getSetting<{ hostname: string; ip_address: string }>('server');
  return { host: 'localhost', port: defaultPort(engine), remote_host: server.hostname || server.ip_address, remote_port: defaultPort(engine) };
}

type DbUsers = { user_id: number; username: string; privileges: string[] }[];
type UserDbs = { database_id: number; name: string; privileges: string[] }[];
const inList = (ids: number[]) => ids.map(() => '?').join(',');
/** One query for the grants of many databases (list pages). */
function usersOfDbs(ids: number[]): Map<number, DbUsers> {
  const map = new Map<number, DbUsers>(ids.map((id) => [id, []]));
  if (!ids.length) return map;
  for (const r of all<any>(`SELECT g.database_id, g.user_id, g.privileges, u.username FROM db_grants g JOIN db_users u ON u.id = g.user_id WHERE g.database_id IN (${inList(ids)}) ORDER BY u.username`, ...ids)) {
    map.get(r.database_id)?.push({ user_id: r.user_id, username: r.username, privileges: json<string[]>(r.privileges, ['ALL']) });
  }
  return map;
}
function dbsOfUsers(ids: number[]): Map<number, UserDbs> {
  const map = new Map<number, UserDbs>(ids.map((id) => [id, []]));
  if (!ids.length) return map;
  for (const r of all<any>(`SELECT g.database_id, g.user_id, g.privileges, d.name FROM db_grants g JOIN db_databases d ON d.id = g.database_id WHERE g.user_id IN (${inList(ids)}) ORDER BY d.name`, ...ids)) {
    map.get(r.user_id)?.push({ database_id: r.database_id, name: r.name, privileges: json<string[]>(r.privileges, ['ALL']) });
  }
  return map;
}

function dbView(db: DbRec, users?: DbUsers) {
  return {
    id: db.id,
    engine: db.engine,
    name: db.name,
    charset: db.charset,
    collation: db.collation,
    size_bytes: db.size_bytes,
    tables_count: db.tables_count,
    size_updated_at: db.size_updated_at,
    created_at: db.created_at,
    users: users ?? usersOfDbs([db.id]).get(db.id)!,
  };
}
function userView(u: UserRec, dbs?: UserDbs) {
  return {
    id: u.id,
    engine: u.engine,
    username: u.username,
    locked: !!u.locked,
    password_changed_at: u.password_changed_at,
    created_at: u.created_at,
    databases: dbs ?? dbsOfUsers([u.id]).get(u.id)!,
  };
}
function backupView(b: BackupRec) {
  return { id: b.id, database_id: b.database_id, engine: b.engine, database: b.db_name, file_name: path.posix.basename(b.file), size_bytes: b.size_bytes, status: b.status, kind: b.kind, note: b.note, error: b.error, created_at: b.created_at };
}
function hostView(h: HostRec) {
  const spec = parseRemoteHost(h.host, { allowAny: true });
  return { id: h.id, engine: h.engine, host: h.host, kind: spec.kind, note: h.note, created_at: h.created_at };
}

async function withManager<T>(db: DbRec, fn: (c: ManagerConn) => Promise<T>): Promise<T> {
  const conn = await openManager(db, getPolicy().manager_timeout_s);
  try {
    return await fn(conn);
  } finally {
    await conn.close().catch(() => {});
  }
}

const zPrivs = z.array(z.string().max(40)).min(1).max(30);
const zNote = z.string().trim().max(200).optional().nullable();

export function registerHostingRoutes(app: FastifyInstance): void {
  const P = '/accounts/:accountId/databases';

  // ---- overview / catalogue ---------------------------------------------------------------
  app.get(`${P}/meta`, async (req) => {
    const account = acct(req);
    const limits = accountLimits(account);
    const policy = getPolicy();
    const has = (k: string) => accountHasFeature(account, k);
    return {
      prefix: `${account.username}_`,
      max_name_length: 32,
      limits: { max_databases: limits.max_databases ?? 0, used: countDatabases(account.id) },
      features: { databases: has('databases'), postgresql: has('postgresql'), remote_mysql: has('remote_mysql'), db_manager: has('db_manager') },
      engines: ENGINES.map((e) => ({
        engine: e,
        label: engineLabel(e),
        enabled: e === 'mysql' ? has('databases') : has('postgresql'),
        privileges: PRIVILEGES[e],
        charsets: e === 'mysql' ? CHARSETS : null,
        ...connectionInfo(e),
      })),
      policy: { allow_remote: policy.allow_remote, allow_any_host: policy.allow_any_host, max_remote_hosts: policy.max_remote_hosts, backup_keep: policy.backup_keep, max_upload_mb: policy.max_upload_mb, manager_max_rows: policy.manager_max_rows },
      phpmyadmin_url: getSetting<{ phpmyadmin_url: string }>('server').phpmyadmin_url || null,
    };
  });

  // ---- databases --------------------------------------------------------------------------
  app.get(P, async (req) => {
    const account = acct(req);
    const q = listQuery(req);
    const engine = engineOf((req.query as any).engine);
    const where = ['d.account_id = ?'];
    const params: (string | number)[] = [account.id];
    if (engine) (where.push('d.engine = ?'), params.push(engine));
    if (q.search) (where.push("d.name LIKE ? ESCAPE '\\'"), params.push(likeTerm(q.search)));
    const orderCol = sortColumn(q.sort, { name: 'd.name', size: 'd.size_bytes', created: 'd.created_at', engine: 'd.engine' }, 'd.name');
    const page = paginate<DbRec>(`SELECT d.* FROM db_databases d WHERE ${where.join(' AND ')}`, params, { page: q.page, perPage: q.perPage, orderBy: `${orderCol} ${q.order}, d.id` });
    const users = usersOfDbs(page.items.map((d) => d.id));
    return { ...page, items: page.items.map((d) => dbView(d, users.get(d.id))) };
  });

  app.post(P, async (req, reply) => {
    const account = acct(req, { write: true });
    const body = parse(z.object({ engine: zEngine.default('mysql'), name: nameField(account.username), charset: z.string().max(20).optional().nullable(), collation: z.string().max(40).optional().nullable() }), req.body, req);
    needEngine(req, account, body.engine);
    const db = await createDatabase(account, { engine: body.engine, name: `${account.username}_${body.name}`, charset: body.charset, collation: body.collation });
    audit(req, 'databases.create', { accountId: account.id, target: db.name, details: { engine: db.engine } });
    reply.code(201);
    return dbView(db);
  });

  app.get(`${P}/:dbId`, async (req) => {
    const account = acct(req);
    const db = dbOr404(req, account);
    return { ...dbView(db), connection: connectionInfo(db.engine) };
  });

  app.delete(`${P}/:dbId`, async (req) => {
    const account = acct(req, { write: true });
    const db = dbOr404(req, account);
    const q = parse(z.object({ drop_users: z.enum(['0', '1', 'true', 'false']).optional() }), req.query, req);
    const res = await dropDatabaseRow(db, { dropUsers: q.drop_users === '1' || q.drop_users === 'true' });
    audit(req, 'databases.delete', { accountId: account.id, target: db.name, details: { engine: db.engine, dropped_users: res.droppedUsers } });
    return { ok: true, dropped_users: res.droppedUsers };
  });

  app.post(`${P}/:dbId/refresh`, async (req) => {
    const account = acct(req);
    const db = dbOr404(req, account);
    await refreshSize(db);
    return dbView(getDb(db.id)!);
  });

  app.post(`${P}/:dbId/maintenance`, async (req) => {
    const account = acct(req, { write: true });
    const db = dbOr404(req, account);
    const body = parse(z.object({ action: z.enum(['check', 'repair', 'optimize']) }), req.body, req);
    if (db.engine !== 'mysql') throw httpError.badRequest({ id: 'Fitur ini hanya tersedia untuk database MySQL/MariaDB.', en: 'This feature is only available for MySQL/MariaDB databases.' });
    const results = await maintain(db, body.action, getPolicy().manager_timeout_s * 4);
    audit(req, `databases.${body.action}`, { accountId: account.id, target: db.name, details: { tables: results.length } });
    return { action: body.action, results, ok: results.every((r) => r.status === 'OK' || /^(OK|Table is already up to date)$/i.test(r.message)) };
  });

  // ---- wizard -----------------------------------------------------------------------------
  app.post(`${P}/wizard`, async (req, reply) => {
    const account = acct(req, { write: true });
    const body = parse(
      z.object({
        engine: zEngine.default('mysql'),
        database: nameField(account.username),
        username: nameField(account.username),
        password: zPassword,
        privileges: zPrivs.default(['ALL']),
        charset: z.string().max(20).optional().nullable(),
        collation: z.string().max(40).optional().nullable(),
      }),
      req.body,
      req,
    );
    needEngine(req, account, body.engine);
    const dbName = `${account.username}_${body.database}`;
    const userName = `${account.username}_${body.username}`;
    if (get('SELECT 1 FROM db_users WHERE engine = ? AND username = ?', body.engine, userName)) {
      throw httpError.conflict({ id: `Pengguna database "${userName}" sudah ada. Pilih nama lain atau hubungkan pengguna yang ada ke database.`, en: `Database user "${userName}" already exists. Choose another name or grant the existing user access instead.` });
    }
    const db = await createDatabase(account, { engine: body.engine, name: dbName, charset: body.charset, collation: body.collation });
    let user: UserRec | undefined;
    try {
      user = await createUser(account, { engine: body.engine, username: userName, password: body.password });
      await setGrant(db, user, body.privileges);
    } catch (e) {
      if (user) await deleteUser(user).catch(() => {});
      await dropDatabaseRow(db).catch(() => {});
      throw e;
    }
    audit(req, 'databases.wizard', { accountId: account.id, target: db.name, details: { engine: db.engine, user: userName } });
    reply.code(201);
    return { database: dbView(getDb(db.id)!), user: userView(user), connection: connectionInfo(db.engine) };
  });

  // ---- users ------------------------------------------------------------------------------
  app.get(`${P}/users`, async (req) => {
    const account = acct(req);
    const q = listQuery(req);
    const engine = engineOf((req.query as any).engine);
    const where = ['account_id = ?'];
    const params: (string | number)[] = [account.id];
    if (engine) (where.push('engine = ?'), params.push(engine));
    if (q.search) (where.push("username LIKE ? ESCAPE '\\'"), params.push(likeTerm(q.search)));
    const page = paginate<UserRec>(`SELECT * FROM db_users WHERE ${where.join(' AND ')}`, params, { page: q.page, perPage: q.perPage, orderBy: `username ${q.order}` });
    const dbs = dbsOfUsers(page.items.map((u) => u.id));
    return { ...page, items: page.items.map((u) => userView(u, dbs.get(u.id))) };
  });

  app.post(`${P}/users`, async (req, reply) => {
    const account = acct(req, { write: true });
    const body = parse(z.object({ engine: zEngine.default('mysql'), username: nameField(account.username), password: zPassword }), req.body, req);
    needEngine(req, account, body.engine);
    const user = await createUser(account, { engine: body.engine, username: `${account.username}_${body.username}`, password: body.password });
    audit(req, 'databases.user.create', { accountId: account.id, target: user.username, details: { engine: user.engine } });
    reply.code(201);
    return userView(user);
  });

  app.post(`${P}/users/:userId/password`, async (req) => {
    const account = acct(req, { write: true });
    const user = userOr404(req, account);
    const body = parse(z.object({ password: zPassword }), req.body, req);
    await setPassword(user, body.password);
    audit(req, 'databases.user.password', { accountId: account.id, target: user.username });
    return { ok: true };
  });

  app.post(`${P}/users/:userId/lock`, async (req) => {
    const account = acct(req, { write: true });
    const user = userOr404(req, account);
    const body = parse(z.object({ locked: z.boolean() }), req.body, req);
    await setLocked(user, body.locked);
    audit(req, 'databases.user.lock', { accountId: account.id, target: user.username, details: { locked: body.locked } });
    return userView({ ...user, locked: body.locked ? 1 : 0 });
  });

  app.delete(`${P}/users/:userId`, async (req) => {
    const account = acct(req, { write: true });
    const user = userOr404(req, account);
    await deleteUser(user);
    audit(req, 'databases.user.delete', { accountId: account.id, target: user.username, details: { engine: user.engine } });
    return { ok: true };
  });

  // ---- privileges (user <-> database) -----------------------------------------------------
  app.put(`${P}/:dbId/privileges`, async (req) => {
    const account = acct(req, { write: true });
    const db = dbOr404(req, account);
    const body = parse(z.object({ user_id: z.coerce.number().int().positive(), privileges: zPrivs }), req.body, req);
    const user = findUser(account.id, body.user_id);
    if (!user || user.engine !== db.engine) throw httpError.notFound({ id: 'Pengguna database tidak ditemukan untuk mesin ini.', en: 'Database user not found for this engine.' });
    const privileges = await setGrant(db, user, body.privileges);
    audit(req, 'databases.grant', { accountId: account.id, target: `${user.username}@${db.name}`, details: { privileges } });
    return { database_id: db.id, user_id: user.id, username: user.username, privileges };
  });

  app.delete(`${P}/:dbId/privileges/:userId`, async (req) => {
    const account = acct(req, { write: true });
    const db = dbOr404(req, account);
    const user = userOr404(req, account);
    if (user.engine !== db.engine) throw httpError.notFound();
    await removeGrant(db, user);
    audit(req, 'databases.revoke', { accountId: account.id, target: `${user.username}@${db.name}` });
    return { ok: true };
  });

  // ---- remote access ----------------------------------------------------------------------
  app.get(`${P}/remote`, async (req) => {
    const account = acct(req, { feature: 'remote_mysql' });
    const engine = engineOf((req.query as any).engine);
    const policy = getPolicy();
    const items = all<HostRec>(`SELECT * FROM db_remote_hosts WHERE account_id = ?${engine ? ' AND engine = ?' : ''} ORDER BY engine, id`, ...(engine ? [account.id, engine] : [account.id])).map(hostView);
    return { items, allowed: policy.allow_remote, allow_any_host: policy.allow_any_host, max_hosts: policy.max_remote_hosts, connection: { mysql: connectionInfo('mysql'), postgresql: connectionInfo('postgresql') } };
  });

  app.post(`${P}/remote`, async (req, reply) => {
    const account = acct(req, { write: true, feature: 'remote_mysql' });
    const body = parse(z.object({ engine: zEngine.default('mysql'), host: z.string().trim().min(1).max(120), note: zNote }), req.body, req);
    needEngine(req, account, body.engine);
    const row = await addRemoteHost(account, body.engine, body.host, body.note ?? null);
    audit(req, 'databases.remote.add', { accountId: account.id, target: row.host, details: { engine: row.engine } });
    reply.code(201);
    return hostView(row);
  });

  app.delete(`${P}/remote/:hostId`, async (req) => {
    const account = acct(req, { write: true, feature: 'remote_mysql' });
    const h = get<HostRec>('SELECT * FROM db_remote_hosts WHERE id = ? AND account_id = ?', pid(req, 'hostId'), account.id);
    if (!h) throw httpError.notFound({ id: 'Host tidak ditemukan.', en: 'Host not found.' });
    await removeRemoteHost(h);
    audit(req, 'databases.remote.remove', { accountId: account.id, target: h.host, details: { engine: h.engine } });
    return { ok: true };
  });

  // ---- backups ----------------------------------------------------------------------------
  app.get(`${P}/backups`, async (req) => {
    const account = acct(req);
    const q = listQuery(req);
    const dbId = Number((req.query as any).database_id) || 0;
    const where = ['account_id = ?'];
    const params: (string | number)[] = [account.id];
    if (dbId) (where.push('database_id = ?'), params.push(dbId));
    if (q.search) (where.push("db_name LIKE ? ESCAPE '\\'"), params.push(likeTerm(q.search)));
    const page = paginate<BackupRec>(`SELECT * FROM db_backups WHERE ${where.join(' AND ')}`, params, { page: q.page, perPage: q.perPage, orderBy: 'id DESC' });
    return { ...page, items: page.items.map(backupView) };
  });

  app.post(`${P}/:dbId/backups`, async (req, reply) => {
    const account = acct(req, { write: true });
    const db = dbOr404(req, account);
    const body = parse(z.object({ note: zNote }), req.body ?? {}, req);
    const backup = await reserveBackup(db, 'manual', body.note ?? null);
    const user = requireUser(req);
    const jobId = enqueue('databases.backup', { backupId: backup.id }, { title: `Cadangan database ${db.name}`, accountId: account.id, userId: user.id });
    audit(req, 'databases.backup.create', { accountId: account.id, target: db.name, details: { backup: backup.id } });
    reply.code(202);
    return { job: getJob(jobId)!, backup: backupView(backup) };
  });

  const backupOr404 = (req: Req, account: AccountRow) => {
    const b = get<BackupRec>('SELECT * FROM db_backups WHERE id = ? AND account_id = ?', pid(req, 'backupId'), account.id);
    if (!b) throw httpError.notFound({ id: 'Cadangan tidak ditemukan.', en: 'Backup not found.' });
    needEngine(req, account, b.engine);
    return b;
  };

  app.get(`${P}/backups/:backupId/download`, async (req, reply) => {
    const account = acct(req);
    const b = backupOr404(req, account);
    const file = sys.path(b.file);
    let size = 0;
    try {
      size = statSync(file).size;
    } catch {
      throw httpError.notFound({ id: 'Berkas cadangan tidak ditemukan di server.', en: 'The backup file is missing on the server.' });
    }
    if (b.status !== 'ready') throw httpError.conflict({ id: 'Cadangan belum siap diunduh.', en: 'The backup is not ready yet.' });
    audit(req, 'databases.backup.download', { accountId: account.id, target: b.db_name, details: { backup: b.id } });
    reply.header('Content-Type', 'application/gzip').header('Content-Length', size).header('Content-Disposition', `attachment; filename="${path.posix.basename(b.file)}"`).header('Cache-Control', 'no-store');
    return reply.send(createReadStream(file));
  });

  app.delete(`${P}/backups/:backupId`, async (req) => {
    const account = acct(req, { write: true });
    const b = backupOr404(req, account);
    await removeBackup(b);
    audit(req, 'databases.backup.delete', { accountId: account.id, target: b.db_name, details: { backup: b.id } });
    return { ok: true };
  });

  app.post(`${P}/backups/:backupId/restore`, async (req, reply) => {
    const account = acct(req, { write: true });
    const b = backupOr404(req, account);
    const body = parse(z.object({ pre_backup: z.boolean().default(true) }), req.body ?? {}, req);
    if (b.status !== 'ready') throw httpError.conflict({ id: 'Cadangan ini belum siap atau gagal dibuat.', en: 'This backup is not ready or failed.' });
    let db = b.database_id ? getDb(b.database_id) : undefined;
    if (!db || db.account_id !== account.id) {
      db = await createDatabase(account, { engine: b.engine, name: b.db_name });
    }
    const jobId = enqueue('databases.restore', { databaseId: db.id, file: b.file, cleanup: false, preBackup: body.pre_backup, backupId: b.id }, { title: `Pulihkan database ${db.name}`, accountId: account.id, userId: requireUser(req).id });
    audit(req, 'databases.backup.restore', { accountId: account.id, target: db.name, details: { backup: b.id } });
    reply.code(202);
    return { job: getJob(jobId)!, database: dbView(db) };
  });

  // Upload a .sql / .sql.gz and import it into a database (multipart/form-data, field "file")
  app.post(`${P}/:dbId/import`, async (req, reply) => {
    const account = acct(req, { write: true });
    const db = dbOr404(req, account);
    const policy = getPolicy();
    if (!req.isMultipart()) throw httpError.badRequest({ id: 'Kirim berkas dengan multipart/form-data (kolom "file").', en: 'Send the file as multipart/form-data (field "file").' });
    const part = await (req as any).file({ limits: { fileSize: policy.max_upload_mb * 1024 * 1024 } });
    if (!part) throw httpError.badRequest({ id: 'Berkas belum dipilih.', en: 'No file was selected.' });
    const name = String(part.filename ?? '');
    if (!/\.(sql|sql\.gz|gz)$/i.test(name)) {
      part.file.resume();
      throw httpError.badRequest({ id: 'Format berkas harus .sql atau .sql.gz.', en: 'The file must be .sql or .sql.gz.' });
    }
    const gz = /\.gz$/i.test(name);
    const staged = `${UPLOAD_DIR}/${account.id}/${randomAlnum(16)}${gz ? '.sql.gz' : '.sql'}`;
    await sys.mkdir(path.posix.dirname(staged), { mode: 0o700 });
    await pipeline(part.file, createWriteStream(sys.path(staged), { mode: 0o600 }));
    const preBackup = String(part.fields?.pre_backup?.value ?? '1') !== '0';
    if (part.file.truncated) {
      await sys.remove(staged).catch(() => {});
      throw httpError.badRequest({ id: `Berkas melebihi batas ${policy.max_upload_mb} MB.`, en: `The file exceeds the ${policy.max_upload_mb} MB limit.` });
    }
    const size = statSync(sys.path(staged)).size;
    const head = createReadStream(sys.path(staged), { start: 0, end: 1 });
    const magic = await new Promise<Buffer>((resolve) => {
      const chunks: Buffer[] = [];
      head.on('data', (c) => chunks.push(c as Buffer));
      head.on('close', () => resolve(Buffer.concat(chunks)));
    });
    if (!size || (gz && !(magic[0] === 0x1f && magic[1] === 0x8b))) {
      await sys.remove(staged).catch(() => {});
      throw httpError.badRequest({ id: gz ? 'Berkas .gz tidak valid atau kosong.' : 'Berkas kosong.', en: gz ? 'The .gz file is invalid or empty.' : 'The file is empty.' });
    }
    const jobId = enqueue('databases.restore', { databaseId: db.id, file: staged, cleanup: true, preBackup }, { title: `Impor ke database ${db.name}`, accountId: account.id, userId: requireUser(req).id });
    audit(req, 'databases.import', { accountId: account.id, target: db.name, details: { file: name.slice(0, 100), size } });
    reply.code(202);
    return { job: getJob(jobId)! };
  });

  // ---- built-in database manager ----------------------------------------------------------
  const M = `${P}/:dbId/manager`;

  app.get(`${M}/tables`, async (req) => {
    const account = acct(req, { feature: 'db_manager' });
    const db = dbOr404(req, account);
    const items = await withManager(db, (c) => c.tables());
    return { database: db.name, engine: db.engine, items };
  });

  app.get(`${M}/tables/:table`, async (req) => {
    const account = acct(req, { feature: 'db_manager' });
    const db = dbOr404(req, account);
    return withManager(db, (c) => tableStructure(c, tableParam(req)));
  });

  app.get(`${M}/tables/:table/rows`, async (req) => {
    const account = acct(req, { feature: 'db_manager' });
    const db = dbOr404(req, account);
    const q = parse(
      z.object({ page: z.coerce.number().int().min(1).default(1), perPage: z.coerce.number().int().min(1).max(500).default(50), sort: z.string().max(128).optional(), order: z.enum(['asc', 'desc', 'ASC', 'DESC']).default('asc'), search: z.string().max(200).optional() }),
      req.query,
      req,
    );
    const policy = getPolicy();
    return withManager(db, (c) =>
      browseTable(c, tableParam(req), { page: q.page, perPage: Math.min(q.perPage, policy.manager_max_rows), sort: q.sort, order: q.order.toUpperCase() as 'ASC' | 'DESC', search: q.search, timeoutMs: policy.manager_timeout_s * 1000 }),
    );
  });

  app.post(`${M}/query`, async (req) => {
    const account = acct(req, { write: true, feature: 'db_manager' });
    const db = dbOr404(req, account);
    const policy = getPolicy();
    const body = parse(z.object({ sql: z.string().min(1).max(1_000_000), max_rows: z.coerce.number().int().min(1).max(100_000).optional() }), req.body, req);
    const out = await withManager(db, (c) => runScript(c, body.sql, { maxRows: Math.min(body.max_rows ?? policy.manager_max_rows, policy.manager_max_rows), timeoutMs: policy.manager_timeout_s * 1000 }));
    audit(req, 'databases.manager.query', { accountId: account.id, target: db.name, details: { statements: out.results.length, ok: out.ok, sql: body.sql.slice(0, 200) } });
    void refreshSize(db).catch(() => {});
    return { ok: out.ok, results: out.results };
  });

  app.get(`${M}/tables/:table/export.csv`, async (req, reply) => {
    const account = acct(req, { feature: 'db_manager' });
    const db = dbOr404(req, account);
    const policy = getPolicy();
    const table = tableParam(req);
    const conn = await openManager(db, policy.manager_timeout_s);
    try {
      await assertTable(conn, table);
    } catch (e) {
      await conn.close().catch(() => {});
      throw e;
    }
    async function* gen() {
      try {
        yield* exportCsv(conn, table, { maxRows: policy.export_max_rows, timeoutMs: policy.manager_timeout_s * 1000 });
      } finally {
        await conn.close().catch(() => {});
      }
    }
    audit(req, 'databases.manager.export', { accountId: account.id, target: `${db.name}.${table}` });
    reply.header('Content-Type', 'text/csv; charset=utf-8').header('Content-Disposition', `attachment; filename="${db.name}-${table.replace(/[^A-Za-z0-9_.-]/g, '_')}.csv"`).header('Cache-Control', 'no-store');
    return reply.send(Readable.from(gen()));
  });

}
