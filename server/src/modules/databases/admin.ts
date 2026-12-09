/**
 * Administrative access to the database servers (root over the MariaDB unix socket, postgres over the
 * PostgreSQL unix socket) plus the module policy. In sim mode nothing is contacted: every statement is
 * recorded through `sys.exec` (table system_commands) exactly like the command that would run on Linux.
 */
import mysqlP from 'mysql2/promise';
import { HttpError, httpError } from '../../core/http.ts';
import { getSetting, registerSettingDefaults } from '../../core/settings.ts';
import { allowCommands, sys } from '../../core/system.ts';
import { parseCsv, type DbEngine } from './lib.ts';

allowCommands(['mariadbd']);

export const MYSQL_SOCKET = '/run/mysqld/mysqld.sock';
export const PG_SOCKET_DIR = '/var/run/postgresql';

// ---------------------------------------------------------------------------------------------
// Policy (admin → Databases → Remote access policy / limits)
// ---------------------------------------------------------------------------------------------

export interface DbPolicy {
  /** allow remote (non-localhost) connections at all; also controls bind-address / listen_addresses / firewall */
  allow_remote: boolean;
  /** allow the `%` wildcard and very wide ranges as remote host */
  allow_any_host: boolean;
  max_remote_hosts: number;
  /** backups kept per database (oldest are pruned) */
  backup_keep: number;
  max_upload_mb: number;
  manager_max_rows: number;
  manager_timeout_s: number;
  export_max_rows: number;
  /** PostgreSQL major version (config directory /etc/postgresql/<v>/main) */
  pg_version: string;
}
registerSettingDefaults<DbPolicy>('databases', {
  allow_remote: false,
  allow_any_host: false,
  max_remote_hosts: 20,
  backup_keep: 5,
  max_upload_mb: 512,
  manager_max_rows: 1000,
  manager_timeout_s: 30,
  export_max_rows: 1_000_000,
  pg_version: '18',
});
export const getPolicy = () => getSetting<DbPolicy>('databases');

// ---------------------------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------------------------

export function dbError(e: unknown): HttpError {
  if (e instanceof HttpError) return e;
  const err = e as any;
  const code = err?.errno ?? err?.code;
  const text = String(err?.sqlMessage ?? err?.stderr ?? err?.message ?? '');
  if ([1007, 1396, 1062, 1050].includes(code) || /already exists/i.test(text)) {
    return httpError.conflict({ id: 'Objek dengan nama ini sudah ada di server database.', en: 'An object with this name already exists on the database server.' });
  }
  if (code === 'ECONNREFUSED' || code === 'ENOENT' || /could not connect|connection refused|no such file or directory/i.test(text)) {
    return httpError.server({ id: 'Server database tidak dapat dihubungi. Pastikan layanan MariaDB/PostgreSQL berjalan.', en: 'The database server cannot be reached. Make sure MariaDB/PostgreSQL is running.' });
  }
  return httpError.server({ id: 'Server database menolak perintah ini.', en: 'The database server rejected the command.' }, { code: typeof code === 'string' || typeof code === 'number' ? code : undefined });
}

// ---------------------------------------------------------------------------------------------
// MariaDB
// ---------------------------------------------------------------------------------------------

export interface ExecOpts {
  accountId?: number | null;
  /** statement contains a password hash: do not store it in the command log */
  sensitive?: boolean;
}
export type Rows = Record<string, any>[];

export const mysqlAdmin = {
  /** Run one or more statements as root. */
  async run(sql: string, o: ExecOpts = {}): Promise<void> {
    if (sys.isSim) {
      await sys.exec('mariadb', ['--protocol=socket', `--socket=${MYSQL_SOCKET}`, '--user=root', '--batch', '-e', sql], { accountId: o.accountId, sensitive: o.sensitive });
      return;
    }
    const conn = await mysqlP.createConnection({ socketPath: MYSQL_SOCKET, user: 'root', multipleStatements: true, connectTimeout: 5000 }).catch((e) => {
      throw dbError(e);
    });
    try {
      await conn.query(sql);
    } catch (e) {
      throw dbError(e);
    } finally {
      await conn.end().catch(() => {});
    }
  },
  /** Run a single query as root and return rows. `simulate` supplies data in sim mode. */
  async query(sql: string, o: ExecOpts & { simulate?: () => Rows } = {}): Promise<Rows> {
    if (sys.isSim) {
      await sys.exec('mariadb', ['--protocol=socket', `--socket=${MYSQL_SOCKET}`, '--user=root', '--batch', '-e', sql], { accountId: o.accountId });
      return o.simulate?.() ?? [];
    }
    const conn = await mysqlP.createConnection({ socketPath: MYSQL_SOCKET, user: 'root', connectTimeout: 5000, dateStrings: true, supportBigNumbers: true, bigNumberStrings: true }).catch((e) => {
      throw dbError(e);
    });
    try {
      const [rows] = await conn.query(sql);
      return Array.isArray(rows) ? (rows as Rows) : [];
    } catch (e) {
      throw dbError(e);
    } finally {
      await conn.end().catch(() => {});
    }
  },
};

// ---------------------------------------------------------------------------------------------
// PostgreSQL (psql as postgres over the unix socket; the panel's root user maps to postgres through pg_ident)
// ---------------------------------------------------------------------------------------------

const psqlArgs = (db: string, extra: string[] = []) => ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-h', PG_SOCKET_DIR, '-U', 'postgres', '-d', db, ...extra];

export const pgAdmin = {
  /** Run a script (one statement per transaction, so CREATE DATABASE works) in database `db`. */
  async run(sql: string, o: ExecOpts & { db?: string } = {}): Promise<void> {
    try {
      await sys.exec('psql', psqlArgs(o.db ?? 'postgres', ['-f', '-']), { input: sql, accountId: o.accountId, sensitive: o.sensitive, timeoutMs: 300_000, env: { PGCONNECT_TIMEOUT: '5' } });
    } catch (e) {
      throw dbError(e);
    }
  },
  async query(sql: string, o: ExecOpts & { db?: string; simulate?: () => Rows } = {}): Promise<Rows> {
    try {
      const res = await sys.exec('psql', psqlArgs(o.db ?? 'postgres', ['--csv', '-f', '-']), {
        input: sql,
        accountId: o.accountId,
        env: { PGCONNECT_TIMEOUT: '5' },
        simulate: () => ({ stdout: '' }),
      });
      return sys.isSim ? (o.simulate?.() ?? []) : parseCsv(res.stdout);
    } catch (e) {
      throw dbError(e);
    }
  },
};

export const adminFor = (engine: DbEngine) => (engine === 'mysql' ? mysqlAdmin : pgAdmin);
