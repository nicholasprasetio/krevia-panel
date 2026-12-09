/**
 * Engine layer of the databases module: provisioning of databases, users, grants and remote hosts on
 * MariaDB / PostgreSQL (real on Linux, recorded + SQLite-emulated in sim mode), plus panel-table bookkeeping.
 *
 * Model
 *  - MariaDB: one `'user'@'host'` account per (user, host) where host = localhost + the account's remote hosts.
 *    Grants are db-level (`db`.*) only. A confined manager login `kpm-<dbId>`@localhost (ALL on that single db) powers
 *    the built-in DB manager and SQL restore.
 *  - PostgreSQL: database owned by NOLOGIN role `kpo-<dbId>`; users with ALL are members of it and get
 *    `ALTER ROLE u IN DATABASE d SET role = 'kpo-<id>'` so every object they create belongs to the owner role;
 *    partial users receive per-privilege grants on all tables + default privileges. Manager role: `kpm-<dbId>`.
 */
import { config } from '../../config.ts';
import { assertLimit, accountHasFeature } from '../../core/features.ts';
import { all, get, insert, json, run, scalar, tx } from '../../core/db.ts';
import { httpError } from '../../core/http.ts';
import { sys } from '../../core/system.ts';
import type { AccountRow } from '../../core/types.ts';
import { randomAlnum } from '../../core/util.ts';
import { dbError, getPolicy, mysqlAdmin, pgAdmin } from './admin.ts';
import { BACKUP_DIR, UPLOAD_DIR, dumpToFile, gzipFile, restoreFile } from './dump.ts';
import {
  assertSafeName, derivedPassword, expandPrivileges, fullName, managerUserName, myGrantDb, myId, myStr, normalizePrivileges, parseRemoteHost, passwordHash, pgId, pgStr,
  resolveCharset, withLock, type DbEngine, type HostSpec,
} from './lib.ts';
import { openMysqlConn, openPgConn, openSimConn, type ManagerConn } from './manager.ts';
import { simCreate, simDrop, simExists, simOpenInternal, simSize } from './sim.ts';

// ---------------------------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------------------------

export interface DbRec {
  id: number;
  account_id: number;
  engine: DbEngine;
  name: string;
  charset: string | null;
  collation: string | null;
  size_bytes: number;
  tables_count: number;
  size_updated_at: string | null;
  created_at: string;
}
export interface UserRec {
  id: number;
  account_id: number;
  engine: DbEngine;
  username: string;
  password_hash: string;
  locked: number;
  password_changed_at: string | null;
  created_at: string;
}
export interface HostRec {
  id: number;
  account_id: number;
  engine: DbEngine;
  host: string;
  note: string | null;
  created_at: string;
}
export interface BackupRec {
  id: number;
  account_id: number;
  database_id: number | null;
  engine: DbEngine;
  db_name: string;
  file: string;
  size_bytes: number;
  status: 'creating' | 'ready' | 'failed';
  kind: string;
  note: string | null;
  error: string | null;
  created_at: string;
}

export const getDb = (id: number) => get<DbRec>('SELECT * FROM db_databases WHERE id = ?', id);
export const getUser = (id: number) => get<UserRec>('SELECT * FROM db_users WHERE id = ?', id);
export const findDb = (accountId: number, id: number) => get<DbRec>('SELECT * FROM db_databases WHERE id = ? AND account_id = ?', id, accountId);
export const findDbByName = (accountId: number, engine: DbEngine, name: string) => get<DbRec>('SELECT * FROM db_databases WHERE account_id = ? AND engine = ? AND name = ?', accountId, engine, name);
export const findUser = (accountId: number, id: number) => get<UserRec>('SELECT * FROM db_users WHERE id = ? AND account_id = ?', id, accountId);
export const countDatabases = (accountId: number) => Number(scalar('SELECT COUNT(*) FROM db_databases WHERE account_id = ?', accountId));

export interface GrantInfo {
  database_id: number;
  user_id: number;
  privileges: string[];
}
export const grantsOfDb = (dbId: number): GrantInfo[] =>
  all<any>('SELECT database_id, user_id, privileges FROM db_grants WHERE database_id = ?', dbId).map((g) => ({ ...g, privileges: json<string[]>(g.privileges, ['ALL']) }));
export const grantsOfUser = (userId: number): GrantInfo[] =>
  all<any>('SELECT database_id, user_id, privileges FROM db_grants WHERE user_id = ?', userId).map((g) => ({ ...g, privileges: json<string[]>(g.privileges, ['ALL']) }));

export const ownerRole = (dbId: number) => `kpo-${dbId}`;
const mgrSecret = (db: Pick<DbRec, 'engine' | 'id'>) => derivedPassword(config.secret, `kpm:${db.engine}:${db.id}`);
const principal = (user: string, host: string) => `${myStr(user)}@${myStr(host)}`;

/** Hosts a MariaDB user must exist for: localhost plus the account's remote hosts. */
export function remoteHostSpecs(accountId: number, engine: DbEngine): (HostSpec & { id: number; note: string | null })[] {
  return all<HostRec>('SELECT * FROM db_remote_hosts WHERE account_id = ? AND engine = ? ORDER BY id', accountId, engine).map((h) => ({ ...parseRemoteHost(h.host, { allowAny: true }), id: h.id, note: h.note }));
}
const mysqlHosts = (accountId: number) => ['localhost', ...remoteHostSpecs(accountId, 'mysql').map((h) => h.mysql)];

/** A suspended hosting account cannot log in to its databases (cPanel behaviour); the user-level lock is kept separately. */
export const accountSuspended = (accountId: number) => get<{ status: string }>('SELECT status FROM accounts WHERE id = ?', accountId)?.status === 'suspended';
/** Lock state that must be in effect on the server: locked by the user/staff OR the account is suspended. */
export const effectiveLocked = (u: Pick<UserRec, 'account_id' | 'locked'>) => !!u.locked || accountSuspended(u.account_id);

// ---------------------------------------------------------------------------------------------
// Low-level server statements
// ---------------------------------------------------------------------------------------------

const privList = (privs: string[]) => (privs.includes('ALL') ? 'ALL PRIVILEGES' : privs.join(', '));

async function myUpsertUser(accountId: number, user: string, hash: string, host: string, extra = ''): Promise<void> {
  const p = principal(user, host);
  await mysqlAdmin.run(
    `CREATE USER IF NOT EXISTS ${p} IDENTIFIED VIA mysql_native_password USING ${myStr(hash)}${extra}; ALTER USER ${p} IDENTIFIED VIA mysql_native_password USING ${myStr(hash)}${extra};`,
    { accountId, sensitive: true },
  );
}
async function myGrant(accountId: number, db: string, user: string, host: string, privs: string[]): Promise<void> {
  const p = principal(user, host);
  await mysqlAdmin.run(`REVOKE ALL PRIVILEGES ON ${myGrantDb(db)}.* FROM ${p}`, { accountId }).catch(() => {}); // "there is no such grant" is fine
  await mysqlAdmin.run(`GRANT ${privList(privs)} ON ${myGrantDb(db)}.* TO ${p}`, { accountId });
}
async function myRevoke(accountId: number, db: string, user: string, host: string): Promise<void> {
  await mysqlAdmin.run(`REVOKE ALL PRIVILEGES ON ${myGrantDb(db)}.* FROM ${principal(user, host)}`, { accountId }).catch(() => {});
}

async function pgUpsertRole(accountId: number, name: string, verifier: string | null, opts: { login: boolean; limit?: number }): Promise<void> {
  const attrs = `${opts.login ? 'LOGIN' : 'NOLOGIN'} NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION${opts.limit ? ` CONNECTION LIMIT ${Math.floor(opts.limit)}` : ''}${verifier ? ` PASSWORD ${pgStr(verifier)}` : ''}`;
  const sql = `DO $kp$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = ${pgStr(name)}) THEN CREATE ROLE ${pgId(name)} ${attrs}; ELSE ALTER ROLE ${pgId(name)} ${attrs}; END IF; END $kp$;`;
  await pgAdmin.run(sql, { accountId, sensitive: !!verifier });
}

/** Script run inside database `db`: removes every right `user` has there. */
const pgRevokeScript = (db: DbRec, user: string) => {
  const U = pgId(user);
  const O = pgId(ownerRole(db.id));
  return `REASSIGN OWNED BY ${U} TO ${O};\nDROP OWNED BY ${U};\nALTER ROLE ${U} IN DATABASE ${pgId(db.name)} RESET role;\nREVOKE ${O} FROM ${U};\n`;
};
const pgGrantScript = (db: DbRec, user: string, privs: string[]) => {
  const U = pgId(user);
  const O = pgId(ownerRole(db.id));
  const D = pgId(db.name);
  let s = `GRANT CONNECT ON DATABASE ${D} TO ${U};\n`;
  if (privs.includes('ALL')) return s + `GRANT ${O} TO ${U};\nALTER ROLE ${U} IN DATABASE ${D} SET role = ${pgStr(ownerRole(db.id))};\n`;
  s += `GRANT USAGE ON SCHEMA public TO ${U};\n`;
  if (privs.includes('CREATE')) s += `GRANT CREATE ON SCHEMA public TO ${U};\n`;
  if (privs.includes('TEMPORARY')) s += `GRANT TEMPORARY ON DATABASE ${D} TO ${U};\n`;
  const tp = privs.filter((p) => ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'].includes(p));
  if (tp.length) {
    s += `GRANT ${tp.join(', ')} ON ALL TABLES IN SCHEMA public TO ${U};\nALTER DEFAULT PRIVILEGES FOR ROLE ${O} IN SCHEMA public GRANT ${tp.join(', ')} ON TABLES TO ${U};\n`;
    const sq = tp.includes('INSERT') || tp.includes('UPDATE') ? 'USAGE, SELECT, UPDATE' : tp.includes('SELECT') ? 'SELECT' : '';
    if (sq) s += `GRANT ${sq} ON ALL SEQUENCES IN SCHEMA public TO ${U};\nALTER DEFAULT PRIVILEGES FOR ROLE ${O} IN SCHEMA public GRANT ${sq} ON SEQUENCES TO ${U};\n`;
  }
  return s;
};

// ---------------------------------------------------------------------------------------------
// Manager login
// ---------------------------------------------------------------------------------------------

const ensured = new Set<string>();
export async function ensureManager(db: DbRec): Promise<void> {
  const key = `${db.engine}:${db.id}`;
  if (ensured.has(key)) return;
  const secret = mgrSecret(db);
  if (db.engine === 'mysql') {
    await myUpsertUser(db.account_id, managerUserName(db.id), passwordHash('mysql', secret), 'localhost', ' WITH MAX_USER_CONNECTIONS 5');
    await mysqlAdmin.run(`GRANT ALL PRIVILEGES ON ${myGrantDb(db.name)}.* TO ${principal(managerUserName(db.id), 'localhost')}`, { accountId: db.account_id });
  } else {
    await pgUpsertRole(db.account_id, managerUserName(db.id), passwordHash('postgresql', secret), { login: true, limit: 5 });
    await pgAdmin.run(
      `GRANT ${pgId(ownerRole(db.id))} TO ${pgId(managerUserName(db.id))};\nGRANT CONNECT ON DATABASE ${pgId(db.name)} TO ${pgId(managerUserName(db.id))};\nALTER ROLE ${pgId(managerUserName(db.id))} IN DATABASE ${pgId(db.name)} SET role = ${pgStr(ownerRole(db.id))};`,
      { accountId: db.account_id },
    );
  }
  ensured.add(key);
}

/** Connection that can only see this one database (sim: the SQLite file; Linux: the kpm-<id> login). */
export async function openManager(db: DbRec, timeoutS: number): Promise<ManagerConn> {
  if (sys.isSim) {
    if (!simExists(db.engine, db.name)) simCreate(db.engine, db.name);
    return openSimConn(db.engine, db.name);
  }
  await ensureManager(db);
  try {
    return db.engine === 'mysql' ? await openMysqlConn(managerUserName(db.id), mgrSecret(db), db.name, timeoutS) : await openPgConn(managerUserName(db.id), mgrSecret(db), db.name, timeoutS);
  } catch (e) {
    ensured.delete(`${db.engine}:${db.id}`);
    throw dbError(e);
  }
}

// ---------------------------------------------------------------------------------------------
// Databases
// ---------------------------------------------------------------------------------------------

export interface CreateDbInput {
  engine: DbEngine;
  /** full name `<account>_<suffix>` */
  name: string;
  charset?: string | null;
  collation?: string | null;
}

export function assertFeature(account: AccountRow, engine: DbEngine): void {
  if (!accountHasFeature(account, engine === 'postgresql' ? 'postgresql' : 'databases')) throw httpError.featureDisabled();
}

async function provisionDatabase(db: DbRec): Promise<void> {
  if (sys.isSim) {
    simDrop(db.engine, db.name);
    simCreate(db.engine, db.name);
  }
  if (db.engine === 'mysql') {
    await mysqlAdmin.run(`CREATE DATABASE ${myId(db.name)} CHARACTER SET ${db.charset} COLLATE ${db.collation}`, { accountId: db.account_id });
    await ensureManager(db);
    return;
  }
  await pgUpsertRole(db.account_id, ownerRole(db.id), null, { login: false });
  await pgAdmin.run(`CREATE DATABASE ${pgId(db.name)} OWNER ${pgId(ownerRole(db.id))} ENCODING 'UTF8' TEMPLATE template0;\nREVOKE ALL ON DATABASE ${pgId(db.name)} FROM PUBLIC;`, { accountId: db.account_id });
  await pgAdmin.run(`ALTER SCHEMA public OWNER TO ${pgId(ownerRole(db.id))};\nREVOKE ALL ON SCHEMA public FROM PUBLIC;`, { accountId: db.account_id, db: db.name });
  await ensureManager(db);
}

async function deprovisionDatabase(db: DbRec): Promise<void> {
  const users = all<UserRec>('SELECT u.* FROM db_users u JOIN db_grants g ON g.user_id = u.id WHERE g.database_id = ?', db.id);
  if (db.engine === 'mysql') {
    for (const u of users) for (const h of mysqlHosts(db.account_id)) await myRevoke(db.account_id, db.name, u.username, h);
    await mysqlAdmin.run(`DROP DATABASE IF EXISTS ${myId(db.name)}; DROP USER IF EXISTS ${principal(managerUserName(db.id), 'localhost')};`, { accountId: db.account_id });
  } else {
    await pgAdmin.run(`DROP DATABASE IF EXISTS ${pgId(db.name)} WITH (FORCE);\nDROP ROLE IF EXISTS ${pgId(managerUserName(db.id))};\nDROP ROLE IF EXISTS ${pgId(ownerRole(db.id))};`, { accountId: db.account_id });
  }
  if (sys.isSim) simDrop(db.engine, db.name);
  ensured.delete(`${db.engine}:${db.id}`);
}

export async function createDatabase(account: AccountRow, o: CreateDbInput): Promise<DbRec> {
  assertFeature(account, o.engine);
  assertSafeName(o.name);
  return withLock(`dbacct:${account.id}`, async () => {
    if (get('SELECT 1 FROM db_databases WHERE engine = ? AND name = ?', o.engine, o.name)) {
      throw httpError.conflict({ id: `Database "${o.name}" sudah ada. Gunakan nama lain.`, en: `Database "${o.name}" already exists. Choose another name.` });
    }
    assertLimit(account, 'max_databases', countDatabases(account.id));
    const cs = resolveCharset(o.engine, o.charset, o.collation);
    const id = insert('db_databases', { account_id: account.id, engine: o.engine, name: o.name, charset: cs.charset, collation: cs.collation });
    const row = getDb(id)!;
    try {
      await provisionDatabase(row);
    } catch (e) {
      const conflict = e instanceof Error && 'status' in e && (e as any).status === 409;
      if (!conflict) await deprovisionDatabase(row).catch(() => {});
      run('DELETE FROM db_databases WHERE id = ?', id);
      throw dbError(e);
    }
    await refreshSize(row).catch(() => {});
    return getDb(id)!;
  });
}

export async function dropDatabaseRow(db: DbRec, opts: { dropUsers?: boolean } = {}): Promise<{ droppedUsers: string[] }> {
  return withLock(`dbacct:${db.account_id}`, async () => {
    const users = all<UserRec>('SELECT u.* FROM db_users u JOIN db_grants g ON g.user_id = u.id WHERE g.database_id = ?', db.id);
    await deprovisionDatabase(db);
    tx(() => {
      run('DELETE FROM db_grants WHERE database_id = ?', db.id);
      run('DELETE FROM db_databases WHERE id = ?', db.id);
    });
    const dropped: string[] = [];
    if (opts.dropUsers) {
      for (const u of users) {
        if (scalar('SELECT COUNT(*) FROM db_grants WHERE user_id = ?', u.id) === 0) {
          await deleteUser(u);
          dropped.push(u.username);
        }
      }
    }
    if (db.engine === 'postgresql') await rebuildPgHba().catch(() => {});
    return { droppedUsers: dropped };
  });
}

// ---------------------------------------------------------------------------------------------
// Users
// ---------------------------------------------------------------------------------------------

export async function createUser(account: AccountRow, o: { engine: DbEngine; username: string; password: string }): Promise<UserRec> {
  assertFeature(account, o.engine);
  assertSafeName(o.username);
  return withLock(`dbacct:${account.id}`, async () => {
    if (get('SELECT 1 FROM db_users WHERE engine = ? AND username = ?', o.engine, o.username)) {
      throw httpError.conflict({ id: `Pengguna database "${o.username}" sudah ada. Gunakan nama lain.`, en: `Database user "${o.username}" already exists. Choose another name.` });
    }
    const hash = passwordHash(o.engine, o.password);
    const id = insert('db_users', { account_id: account.id, engine: o.engine, username: o.username, password_hash: hash, password_changed_at: new Date().toISOString().slice(0, 19).replace('T', ' ') });
    try {
      const suspended = accountSuspended(account.id);
      if (o.engine === 'mysql') for (const h of mysqlHosts(account.id)) await myUpsertUser(account.id, o.username, hash, h, suspended ? ' ACCOUNT LOCK' : '');
      else await pgUpsertRole(account.id, o.username, hash, { login: !suspended });
    } catch (e) {
      await dropUserOnServer(getUser(id)!).catch(() => {});
      run('DELETE FROM db_users WHERE id = ?', id);
      throw dbError(e);
    }
    return getUser(id)!;
  });
}

async function dropUserOnServer(u: UserRec): Promise<void> {
  if (u.engine === 'mysql') {
    const hosts = new Set(['localhost', ...remoteHostSpecs(u.account_id, 'mysql').map((h) => h.mysql)]);
    await mysqlAdmin.run([...hosts].map((h) => `DROP USER IF EXISTS ${principal(u.username, h)}`).join('; '), { accountId: u.account_id });
  } else {
    for (const g of grantsOfUser(u.id)) {
      const db = getDb(g.database_id);
      if (db) await pgAdmin.run(pgRevokeScript(db, u.username), { accountId: u.account_id, db: db.name }).catch(() => {});
    }
    await pgAdmin.run(`DROP ROLE IF EXISTS ${pgId(u.username)}`, { accountId: u.account_id });
  }
}

export async function deleteUser(u: UserRec): Promise<void> {
  await dropUserOnServer(u);
  tx(() => {
    run('DELETE FROM db_grants WHERE user_id = ?', u.id);
    run('DELETE FROM db_users WHERE id = ?', u.id);
  });
  if (u.engine === 'postgresql') await rebuildPgHba().catch(() => {});
}

export async function setPassword(u: UserRec, password: string): Promise<void> {
  const hash = passwordHash(u.engine, password);
  if (u.engine === 'mysql') for (const h of mysqlHosts(u.account_id)) await myUpsertUser(u.account_id, u.username, hash, h);
  else await pgUpsertRole(u.account_id, u.username, hash, { login: !effectiveLocked(u) });
  run("UPDATE db_users SET password_hash = ?, password_changed_at = datetime('now') WHERE id = ?", hash, u.id);
}

/** Push the effective lock state of one user to the server. */
async function applyLock(u: UserRec, locked: boolean): Promise<void> {
  if (u.engine === 'mysql') {
    await mysqlAdmin.run(mysqlHosts(u.account_id).map((h) => `ALTER USER ${principal(u.username, h)} ACCOUNT ${locked ? 'LOCK' : 'UNLOCK'}`).join('; '), { accountId: u.account_id });
  } else {
    await pgAdmin.run(`ALTER ROLE ${pgId(u.username)} ${locked ? 'NOLOGIN' : 'LOGIN'}`, { accountId: u.account_id });
  }
}

export async function setLocked(u: UserRec, locked: boolean): Promise<void> {
  await applyLock(u, locked || accountSuspended(u.account_id));
  run('UPDATE db_users SET locked = ? WHERE id = ?', locked ? 1 : 0, u.id);
  if (u.engine === 'postgresql') await rebuildPgHba().catch(() => {});
}

// ---------------------------------------------------------------------------------------------
// Grants
// ---------------------------------------------------------------------------------------------

export async function setGrant(db: DbRec, user: UserRec, input: string[]): Promise<string[]> {
  if (db.engine !== user.engine || db.account_id !== user.account_id) throw httpError.badRequest({ id: 'Pengguna dan database harus memakai mesin yang sama.', en: 'The user and database must use the same engine.' });
  const privs = normalizePrivileges(db.engine, input);
  if (db.engine === 'mysql') for (const h of mysqlHosts(db.account_id)) await myGrant(db.account_id, db.name, user.username, h, privs);
  else await pgAdmin.run(pgRevokeScript(db, user.username) + pgGrantScript(db, user.username, privs), { accountId: db.account_id, db: db.name });
  run('INSERT INTO db_grants (database_id, user_id, privileges) VALUES (?, ?, ?) ON CONFLICT(database_id, user_id) DO UPDATE SET privileges = excluded.privileges', db.id, user.id, JSON.stringify(privs));
  if (db.engine === 'postgresql') await rebuildPgHba().catch(() => {});
  return privs;
}

export async function removeGrant(db: DbRec, user: UserRec): Promise<void> {
  if (db.engine === 'mysql') for (const h of mysqlHosts(db.account_id)) await myRevoke(db.account_id, db.name, user.username, h);
  else await pgAdmin.run(pgRevokeScript(db, user.username), { accountId: db.account_id, db: db.name });
  run('DELETE FROM db_grants WHERE database_id = ? AND user_id = ?', db.id, user.id);
  if (db.engine === 'postgresql') await rebuildPgHba().catch(() => {});
}

// ---------------------------------------------------------------------------------------------
// Remote hosts
// ---------------------------------------------------------------------------------------------

export async function addRemoteHost(account: AccountRow, engine: DbEngine, input: string, note: string | null): Promise<HostRec> {
  const policy = getPolicy();
  if (!policy.allow_remote) throw httpError.forbidden({ id: 'Akses database dari luar server dinonaktifkan oleh administrator.', en: 'Remote database access is disabled by the administrator.' });
  const spec = parseRemoteHost(input, { allowAny: policy.allow_any_host });
  return withLock(`dbacct:${account.id}`, async () => {
    if (get('SELECT 1 FROM db_remote_hosts WHERE account_id = ? AND engine = ? AND host = ?', account.id, engine, spec.raw)) {
      throw httpError.conflict({ id: `Host "${spec.raw}" sudah terdaftar.`, en: `Host "${spec.raw}" is already registered.` });
    }
    if (scalar('SELECT COUNT(*) FROM db_remote_hosts WHERE account_id = ? AND engine = ?', account.id, engine) >= policy.max_remote_hosts) {
      throw httpError.limit({ id: `Maksimal ${policy.max_remote_hosts} host akses jarak jauh per akun.`, en: `At most ${policy.max_remote_hosts} remote hosts per account.` });
    }
    const id = insert('db_remote_hosts', { account_id: account.id, engine, host: spec.raw, note });
    try {
      if (engine === 'mysql') {
        for (const u of all<UserRec>("SELECT * FROM db_users WHERE account_id = ? AND engine = 'mysql'", account.id)) {
          await myUpsertUser(account.id, u.username, u.password_hash, spec.mysql);
          if (effectiveLocked(u)) await mysqlAdmin.run(`ALTER USER ${principal(u.username, spec.mysql)} ACCOUNT LOCK`, { accountId: account.id });
          for (const g of grantsOfUser(u.id)) {
            const d = getDb(g.database_id);
            if (d) await myGrant(account.id, d.name, u.username, spec.mysql, g.privileges);
          }
        }
      } else await rebuildPgHba();
    } catch (e) {
      run('DELETE FROM db_remote_hosts WHERE id = ?', id);
      if (engine === 'mysql') await dropHostUsers(account.id, spec.mysql).catch(() => {});
      else await rebuildPgHba().catch(() => {});
      throw dbError(e);
    }
    return get<HostRec>('SELECT * FROM db_remote_hosts WHERE id = ?', id)!;
  });
}

const dropHostUsers = async (accountId: number, host: string) => {
  const users = all<UserRec>("SELECT * FROM db_users WHERE account_id = ? AND engine = 'mysql'", accountId);
  if (users.length) await mysqlAdmin.run(users.map((u) => `DROP USER IF EXISTS ${principal(u.username, host)}`).join('; '), { accountId });
};

export async function removeRemoteHost(h: HostRec): Promise<void> {
  const spec = parseRemoteHost(h.host, { allowAny: true });
  if (h.engine === 'mysql') await dropHostUsers(h.account_id, spec.mysql);
  run('DELETE FROM db_remote_hosts WHERE id = ?', h.id);
  if (h.engine === 'postgresql') await rebuildPgHba();
}

// ---------------------------------------------------------------------------------------------
// pg_hba.conf (remote PostgreSQL access) — fully regenerated from the panel tables
// ---------------------------------------------------------------------------------------------

export const pgConfDir = () => `/etc/postgresql/${getPolicy().pg_version}/main`;
export const PG_HBA_FILE = 'krevia_hba.conf';

export function buildPgHba(): string {
  const lines = ['# Managed by Krevia Panel - do not edit, this file is regenerated.', '# type  database  user  address  method'];
  if (getPolicy().allow_remote) {
    const rows = all<any>(
      `SELECT d.name AS db, u.username AS usr, d.account_id AS acc FROM db_grants g JOIN db_databases d ON d.id = g.database_id JOIN db_users u ON u.id = g.user_id
        JOIN accounts a ON a.id = d.account_id WHERE d.engine = 'postgresql' AND u.locked = 0 AND a.status <> 'suspended' ORDER BY d.account_id, d.name, u.username`,
    );
    const hosts = new Map<number, HostSpec[]>();
    for (const r of rows) {
      if (!hosts.has(r.acc)) hosts.set(r.acc, remoteHostSpecs(r.acc, 'postgresql'));
      for (const h of hosts.get(r.acc)!) lines.push(`host    ${pgId(r.db)}    ${pgId(r.usr)}    ${h.pg}    scram-sha-256`);
    }
  }
  return lines.join('\n') + '\n';
}

export async function rebuildPgHba(): Promise<void> {
  const file = `${pgConfDir()}/${PG_HBA_FILE}`;
  const content = buildPgHba();
  const previous = await sys.readFile(file);
  if (previous === content) return;
  await sys.writeFile(file, content, { mode: 0o640, owner: 'postgres', mkdir: true });
  const bad = await pgAdmin.query('SELECT count(*) AS n FROM pg_hba_file_rules WHERE error IS NOT NULL', { simulate: () => [{ n: '0' }] });
  if (Number(bad[0]?.n ?? 0) > 0) {
    if (previous === null) await sys.remove(file);
    else await sys.writeFile(file, previous, { mode: 0o640, owner: 'postgres' });
    throw httpError.server({ id: 'Aturan akses PostgreSQL tidak valid, perubahan dibatalkan.', en: 'The generated PostgreSQL access rules are invalid; the change was rolled back.' });
  }
  await sys.service('postgresql', 'reload');
}

// ---------------------------------------------------------------------------------------------
// Sizes
// ---------------------------------------------------------------------------------------------

function simStats(db: DbRec): { size: number; tables: number } {
  let tables = 0;
  if (simExists(db.engine, db.name)) {
    const h = simOpenInternal(db.engine, db.name);
    try {
      tables = Number((h.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%'").get() as any).n);
    } finally {
      h.close();
    }
  }
  return { size: simSize(db.engine, db.name), tables };
}

export async function refreshSizes(rows: DbRec[]): Promise<void> {
  if (!rows.length) return;
  const stats = new Map<number, { size: number; tables?: number }>();
  if (sys.isSim) for (const r of rows) stats.set(r.id, simStats(r));
  else {
    const my = rows.filter((r) => r.engine === 'mysql');
    if (my.length) {
      const res = await mysqlAdmin.query(
        `SELECT table_schema AS name, COUNT(*) AS tables_n, COALESCE(SUM(data_length + index_length), 0) AS size FROM information_schema.tables WHERE table_schema IN (${my.map((r) => myStr(r.name)).join(',')}) GROUP BY table_schema`,
      );
      for (const r of my) {
        const x = res.find((y) => y.name === r.name);
        stats.set(r.id, { size: Number(x?.size ?? 0), tables: Number(x?.tables_n ?? 0) });
      }
    }
    const pgr = rows.filter((r) => r.engine === 'postgresql');
    if (pgr.length) {
      const res = await pgAdmin.query(`SELECT datname AS name, pg_database_size(datname) AS size FROM pg_database WHERE datname IN (${pgr.map((r) => pgStr(r.name)).join(',')})`);
      for (const r of pgr) stats.set(r.id, { size: Number(res.find((y) => y.name === r.name)?.size ?? 0) });
    }
  }
  tx(() => {
    for (const [id, s] of stats) run("UPDATE db_databases SET size_bytes = ?, tables_count = COALESCE(?, tables_count), size_updated_at = datetime('now') WHERE id = ?", s.size, s.tables ?? null, id);
  });
}
export const refreshSize = (db: DbRec) => refreshSizes([db]);

/** Used by the periodic timer: update size of every database (in chunks). */
export async function scanAllSizes(): Promise<number> {
  const rows = all<DbRec>('SELECT * FROM db_databases ORDER BY id');
  for (let i = 0; i < rows.length; i += 200) await refreshSizes(rows.slice(i, i + 200));
  return rows.length;
}

// ---------------------------------------------------------------------------------------------
// Table maintenance (MariaDB CHECK / REPAIR / OPTIMIZE; emulated in sim)
// ---------------------------------------------------------------------------------------------

export async function maintain(db: DbRec, action: 'check' | 'repair' | 'optimize', timeoutS: number): Promise<{ table: string; status: string; message: string }[]> {
  const conn = await openManager(db, timeoutS);
  try {
    const tables = (await conn.tables()).filter((t) => t.type === 'table');
    const out: { table: string; status: string; message: string }[] = [];
    for (const t of tables) {
      if (conn.dialect.id === 'sqlite') {
        const sql = action === 'check' ? `PRAGMA integrity_check(${conn.dialect.q(t.name)})` : action === 'repair' ? `REINDEX ${conn.dialect.q(t.name)}` : `ANALYZE ${conn.dialect.q(t.name)}`;
        const res = await conn.run(sql, { maxRows: 5, timeoutMs: timeoutS * 1000 });
        out.push({ table: t.name, status: 'OK', message: action === 'check' ? String(res.rows[0]?.[0] ?? 'ok') : 'OK' });
      } else {
        const res = await conn.run(`${action.toUpperCase()} TABLE ${conn.dialect.q(t.name)}`, { maxRows: 20, timeoutMs: timeoutS * 1000 });
        const last = res.rows[res.rows.length - 1] ?? [];
        out.push({ table: t.name, status: String(last[2] ?? 'status'), message: String(last[3] ?? '') });
      }
    }
    return out;
  } finally {
    await conn.close().catch(() => {});
  }
}

// ---------------------------------------------------------------------------------------------
// Backups
// ---------------------------------------------------------------------------------------------

const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
export const backupDirOf = (accountId: number) => `${BACKUP_DIR}/${accountId}`;

/** Reserve a backup row (status "creating"); the file is written by `runBackup`. */
export async function reserveBackup(db: DbRec, kind: string, note: string | null): Promise<BackupRec> {
  const keep = getPolicy().backup_keep;
  let existing = all<BackupRec>('SELECT * FROM db_backups WHERE database_id = ? ORDER BY id', db.id);
  for (const old of existing.filter((b) => b.kind !== 'manual')) {
    if (existing.length < keep) break;
    await removeBackup(old);
    existing = existing.filter((b) => b.id !== old.id);
  }
  if (existing.length >= keep) {
    throw httpError.limit({ id: `Batas cadangan per database tercapai (${keep}). Hapus cadangan lama terlebih dahulu.`, en: `The backup limit per database was reached (${keep}). Delete an old backup first.` });
  }
  const file = `${backupDirOf(db.account_id)}/${db.engine === 'mysql' ? 'mysql' : 'pgsql'}-${db.name}-${stamp()}-${randomAlnum(4)}.sql.gz`;
  const id = insert('db_backups', { account_id: db.account_id, database_id: db.id, engine: db.engine, db_name: db.name, file, status: 'creating', kind, note });
  return get<BackupRec>('SELECT * FROM db_backups WHERE id = ?', id)!;
}

export async function runBackup(backupId: number): Promise<BackupRec> {
  const b = get<BackupRec>('SELECT * FROM db_backups WHERE id = ?', backupId);
  if (!b) throw new Error('backup row missing');
  const tmp = b.file.replace(/\.gz$/, '');
  try {
    await dumpToFile({ engine: b.engine, name: b.db_name, accountId: b.account_id }, tmp);
    const size = await gzipFile(tmp, b.file);
    run("UPDATE db_backups SET status = 'ready', size_bytes = ?, error = NULL WHERE id = ?", size, b.id);
  } catch (e: any) {
    await sys.remove(b.file).catch(() => {});
    run("UPDATE db_backups SET status = 'failed', error = ? WHERE id = ?", String(e?.message ?? e).slice(0, 500), b.id);
    throw e;
  } finally {
    await sys.remove(tmp).catch(() => {});
  }
  return get<BackupRec>('SELECT * FROM db_backups WHERE id = ?', b.id)!;
}

export async function removeBackup(b: BackupRec): Promise<void> {
  await sys.remove(b.file).catch(() => {});
  run('DELETE FROM db_backups WHERE id = ?', b.id);
}

/** Restore a .sql / .sql.gz (server path) into an existing database. */
export async function loadIntoDatabase(db: DbRec, srcServerPath: string, onProgress?: (n: number) => void): Promise<{ statements: number }> {
  const policy = getPolicy();
  try {
    return await restoreFile(
      { engine: db.engine, name: db.name, accountId: db.account_id, open: sys.isSim ? undefined : (((s: number) => openManager(db, s)) as any) },
      srcServerPath,
      { maxBytes: policy.max_upload_mb * 1024 * 1024 * 20, onProgress },
    );
  } finally {
    await refreshSize(db).catch(() => {});
  }
}

// ---------------------------------------------------------------------------------------------
// Account teardown / reconciliation
// ---------------------------------------------------------------------------------------------

export async function dropEverything(account: Pick<AccountRow, 'id'>): Promise<void> {
  for (const db of all<DbRec>('SELECT * FROM db_databases WHERE account_id = ?', account.id)) await dropDatabaseRow(db, { dropUsers: false }).catch(() => {});
  for (const u of all<UserRec>('SELECT * FROM db_users WHERE account_id = ?', account.id)) await deleteUser(u).catch(() => {});
  for (const h of all<HostRec>('SELECT * FROM db_remote_hosts WHERE account_id = ?', account.id)) await removeRemoteHost(h).catch(() => {});
  await sys.remove(backupDirOf(account.id), { recursive: true }).catch(() => {});
  await sys.remove(`${UPLOAD_DIR}/${account.id}`, { recursive: true }).catch(() => {});
  run('DELETE FROM db_backups WHERE account_id = ?', account.id);
}

/** account.suspended / account.unsuspended: lock (or restore) every database login of the account on the server. */
export async function applySuspension(account: Pick<AccountRow, 'id'>, suspended: boolean): Promise<{ users: number; errors: string[] }> {
  const errors: string[] = [];
  const users = all<UserRec>('SELECT * FROM db_users WHERE account_id = ? ORDER BY id', account.id);
  for (const u of users) {
    try {
      await applyLock(u, suspended || !!u.locked);
    } catch (e: any) {
      errors.push(`${u.username}: ${e?.message ?? e}`);
    }
  }
  if (users.some((u) => u.engine === 'postgresql')) await rebuildPgHba().catch((e) => errors.push(`pg_hba: ${e?.message ?? e}`));
  return { users: users.length, errors };
}

/** Re-apply every database, user, grant and remote host to the servers (idempotent repair). */
export async function syncAll(log: (s: string) => void = () => {}): Promise<{ databases: number; users: number; grants: number }> {
  let nd = 0;
  let nu = 0;
  let ng = 0;
  for (const db of all<DbRec>('SELECT * FROM db_databases ORDER BY id')) {
    try {
      if (sys.isSim && !simExists(db.engine, db.name)) simCreate(db.engine, db.name);
      if (db.engine === 'mysql') {
        await mysqlAdmin.run(`CREATE DATABASE IF NOT EXISTS ${myId(db.name)} CHARACTER SET ${db.charset} COLLATE ${db.collation}`, { accountId: db.account_id });
      } else {
        await pgUpsertRole(db.account_id, ownerRole(db.id), null, { login: false });
        const exists = await pgAdmin.query(`SELECT 1 AS x FROM pg_database WHERE datname = ${pgStr(db.name)}`, { simulate: () => [{ x: '1' }] });
        if (!exists.length) await pgAdmin.run(`CREATE DATABASE ${pgId(db.name)} OWNER ${pgId(ownerRole(db.id))} ENCODING 'UTF8' TEMPLATE template0;\nREVOKE ALL ON DATABASE ${pgId(db.name)} FROM PUBLIC;`, { accountId: db.account_id });
      }
      ensured.delete(`${db.engine}:${db.id}`);
      await ensureManager(db);
      nd++;
    } catch (e: any) {
      log(`database ${db.name}: ${e?.message ?? e}`);
    }
  }
  for (const u of all<UserRec>('SELECT * FROM db_users ORDER BY id')) {
    try {
      const locked = effectiveLocked(u);
      if (u.engine === 'mysql') for (const h of mysqlHosts(u.account_id)) await myUpsertUser(u.account_id, u.username, u.password_hash, h, ` ACCOUNT ${locked ? 'LOCK' : 'UNLOCK'}`);
      else await pgUpsertRole(u.account_id, u.username, u.password_hash, { login: !locked });
      nu++;
    } catch (e: any) {
      log(`user ${u.username}: ${e?.message ?? e}`);
      continue;
    }
    for (const g of grantsOfUser(u.id)) {
      const db = getDb(g.database_id);
      if (!db) continue;
      try {
        if (u.engine === 'mysql') for (const h of mysqlHosts(u.account_id)) await myGrant(u.account_id, db.name, u.username, h, g.privileges);
        else await pgAdmin.run(pgRevokeScript(db, u.username) + pgGrantScript(db, u.username, g.privileges), { accountId: u.account_id, db: db.name });
        ng++;
      } catch (e: any) {
        log(`grant ${u.username} on ${db.name}: ${e?.message ?? e}`);
      }
    }
  }
  await rebuildPgHba().catch((e) => log(`pg_hba: ${e?.message ?? e}`));
  return { databases: nd, users: nu, grants: ng };
}

// ---------------------------------------------------------------------------------------------
// Names for programmatic creation (apps / backups modules)
// ---------------------------------------------------------------------------------------------

export function uniqueNames(account: AccountRow, engine: DbEngine, hint: string): string {
  const base = (hint || 'db').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 10) || 'db';
  for (let i = 1; i < 1000; i++) {
    const suffix = i === 1 ? base : `${base}${i}`;
    const name = fullName(account.username, suffix).slice(0, 32);
    const taken = get('SELECT 1 FROM db_databases WHERE engine = ? AND name = ?', engine, name) || get('SELECT 1 FROM db_users WHERE engine = ? AND username = ?', engine, name);
    if (!taken) return name;
  }
  throw httpError.conflict({ id: 'Tidak dapat membuat nama database yang unik.', en: 'Could not generate a unique database name.' });
}
