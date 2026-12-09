/**
 * Cross-module contract of the `databases` module (docs/FEATURES.md) used by `apps` and `backups`.
 * The exported names and signatures must stay exactly as they are.
 */
import { auditSystem } from '../../core/audit.ts';
import { all } from '../../core/db.ts';
import { httpError } from '../../core/http.ts';
import type { AccountRow } from '../../core/types.ts';
import { randomPassword } from '../../core/util.ts';
import { dumpToFile } from './dump.ts';
import { defaultPort } from './lib.ts';
import type { DbEngine } from './lib.ts';
import { createDatabase, createUser, dropDatabaseRow, findDbByName, loadIntoDatabase, setGrant, uniqueNames, type DbRec } from './ops.ts';

export type { DbEngine } from './lib.ts';
export interface CreatedDatabase {
  engine: DbEngine;
  database: string;
  username: string;
  password: string;
  host: string;
  port: number;
}

/** Create a database + a user with the same name and ALL privileges (used by the app installer). */
export async function createDatabaseWithUser(account: AccountRow, opts: { engine?: DbEngine; nameHint?: string } = {}): Promise<CreatedDatabase> {
  const engine = opts.engine ?? 'mysql';
  const name = uniqueNames(account, engine, opts.nameHint ?? 'db');
  const password = randomPassword(20);
  const db = await createDatabase(account, { engine, name });
  try {
    const user = await createUser(account, { engine, username: name, password });
    await setGrant(db, user, ['ALL']);
  } catch (e) {
    await dropDatabaseRow(db, { dropUsers: true }).catch(() => {});
    throw e;
  }
  auditSystem('databases.create', { accountId: account.id, target: name, details: { engine, via: 'service' } });
  return { engine, database: name, username: name, password, host: 'localhost', port: defaultPort(engine) };
}

/** Drop a database (and optionally the users that have no other database). Unknown database = no-op. */
export async function dropDatabase(account: AccountRow, engine: DbEngine, database: string, opts: { dropUsers?: boolean } = {}): Promise<void> {
  const db = findDbByName(account.id, engine, database);
  if (!db) return;
  await dropDatabaseRow(db, { dropUsers: opts.dropUsers });
  auditSystem('databases.delete', { accountId: account.id, target: database, details: { engine, via: 'service' } });
}

export function listAccountDatabases(account: AccountRow): { engine: DbEngine; name: string; size_mb: number }[] {
  return all<DbRec>('SELECT * FROM db_databases WHERE account_id = ? ORDER BY engine, name', account.id).map((d) => ({
    engine: d.engine,
    name: d.name,
    size_mb: Math.round((d.size_bytes / (1024 * 1024)) * 100) / 100,
  }));
}

/** Writes a plain .sql dump to destServerPath. */
export async function dumpDatabase(account: AccountRow, engine: DbEngine, database: string, destServerPath: string): Promise<void> {
  const db = findDbByName(account.id, engine, database);
  if (!db) throw httpError.notFound({ id: 'Database tidak ditemukan.', en: 'Database not found.' });
  await dumpToFile({ engine, name: db.name, accountId: account.id }, destServerPath);
}

/** Creates the database if missing, then loads the .sql (or .sql.gz) file. */
export async function restoreDatabase(account: AccountRow, engine: DbEngine, database: string, srcServerPath: string): Promise<void> {
  let db = findDbByName(account.id, engine, database);
  if (!db) {
    if (!database.startsWith(`${account.username}_`)) throw httpError.badRequest({ id: `Nama database harus diawali "${account.username}_".`, en: `The database name must start with "${account.username}_".` });
    db = await createDatabase(account, { engine, name: database });
  }
  await loadIntoDatabase(db, srcServerPath);
  auditSystem('databases.restore', { accountId: account.id, target: database, details: { engine, via: 'service' } });
}
