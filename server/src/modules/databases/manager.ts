/**
 * Built-in database manager (phpMyAdmin/phpPgAdmin replacement).
 *
 * A ManagerConn is always confined to ONE database:
 *   - linux/mysql: connects as the internal user `kpm-<id>` that only holds privileges on that database
 *   - linux/postgresql: connects as the internal role `kpm-<id>` (owner of that database, no other rights)
 *   - sim: the SQLite file of that database
 */
import mysqlP from 'mysql2/promise';
import pg from 'pg';
import { httpError } from '../../core/http.ts';
import { MYSQL_SOCKET } from './admin.ts';
import { csvRow, pgId, splitSql, type DbEngine } from './lib.ts';
import { simExec } from './sim.ts';

export type Cell = string | number | boolean | null;

export interface ResultSet {
  columns: string[];
  rows: Cell[][];
  affected: number | null;
  insert_id: string | null;
  truncated: boolean;
  duration_ms: number;
}
export interface TableInfo {
  name: string;
  type: 'table' | 'view';
  engine: string | null;
  rows: number | null;
  size_bytes: number | null;
  collation: string | null;
  comment: string | null;
  updated_at: string | null;
}
export interface ColumnInfo {
  name: string;
  type: string;
  nullable: boolean;
  key: 'PRI' | 'UNI' | 'MUL' | '';
  default: string | null;
  extra: string;
  comment: string;
  /** 1-based position in the primary key, 0 when not part of it */
  pk: number;
}
export interface IndexInfo {
  name: string;
  unique: boolean;
  primary: boolean;
  columns: string[];
  type: string | null;
}
export interface FkInfo {
  name: string;
  columns: string[];
  ref_table: string;
  ref_columns: string[];
}

export interface RunOpts {
  maxRows: number;
  timeoutMs: number;
  params?: unknown[];
}
export interface Dialect {
  id: 'mysql' | 'postgresql' | 'sqlite';
  q(id: string): string;
  param(i: number): string;
  text(col: string): string;
  like: string;
}
const dialects: Record<string, Dialect> = {
  mysql: { id: 'mysql', q: (s) => `\`${s.replace(/`/g, '``')}\``, param: () => '?', text: (c) => `CAST(${c} AS CHAR)`, like: 'LIKE' },
  postgresql: { id: 'postgresql', q: (s) => pgId(s), param: (i) => `$${i}`, text: (c) => `${c}::text`, like: 'ILIKE' },
  sqlite: { id: 'sqlite', q: (s) => `"${s.replace(/"/g, '""')}"`, param: () => '?', text: (c) => `CAST(${c} AS TEXT)`, like: 'LIKE' },
};

export interface ManagerConn {
  readonly dialect: Dialect;
  run(sql: string, opts: RunOpts): Promise<ResultSet>;
  tables(): Promise<TableInfo[]>;
  columns(table: string): Promise<ColumnInfo[]>;
  indexes(table: string): Promise<IndexInfo[]>;
  foreignKeys(table: string): Promise<FkInfo[]>;
  createSql(table: string): Promise<string>;
  close(): Promise<void>;
}

// ---------------------------------------------------------------------------------------------
// Cell serialisation (JSON-safe, bounded)
// ---------------------------------------------------------------------------------------------

const MAX_CELL = 20_000;
export function cell(v: unknown): Cell {
  if (v === null || v === undefined) return null;
  if (typeof v === 'bigint') return v.toString();
  if (typeof v === 'number') return Number.isFinite(v) ? v : String(v);
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') return v.length > MAX_CELL ? `${v.slice(0, MAX_CELL)}… (+${v.length - MAX_CELL})` : v;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString().replace('T', ' ').replace(/\.000Z$/, '').replace('Z', '');
  if (v instanceof Uint8Array) {
    const head = Buffer.from(v.subarray(0, 32)).toString('hex');
    return `0x${head}${v.length > 32 ? `… (${v.length} bytes)` : ''}`;
  }
  if (Array.isArray(v) || typeof v === 'object') return cell(JSON.stringify(v));
  return String(v);
}
const cells = (row: unknown[]) => row.map(cell);

// ---------------------------------------------------------------------------------------------
// MariaDB / MySQL
// ---------------------------------------------------------------------------------------------

class MysqlConn implements ManagerConn {
  readonly dialect = dialects.mysql;
  private c: mysqlP.Connection;
  constructor(c: mysqlP.Connection) {
    this.c = c;
  }

  static async open(user: string, password: string, database: string, timeoutS: number): Promise<MysqlConn> {
    const c = await mysqlP.createConnection({
      socketPath: MYSQL_SOCKET, user, password, database, connectTimeout: 5000, dateStrings: true, supportBigNumbers: true, bigNumberStrings: true, multipleStatements: false,
    });
    await c.query(`SET SESSION max_statement_time = ${Math.max(1, Math.floor(timeoutS))}`).catch(() => {});
    return new MysqlConn(c);
  }
  /**
   * Streams the result: only the first `maxRows` rows of the first result set are kept in memory, the rest is
   * read and discarded (a `SELECT *` on a huge table can never exhaust the panel's memory).
   */
  async run(sql: string, o: RunOpts): Promise<ResultSet> {
    const started = Date.now();
    const raw = (this.c as any).connection;
    return new Promise<ResultSet>((resolve, reject) => {
      let settled = false;
      let columns: string[] | null = null;
      let firstSet = -1;
      const rows: Cell[][] = [];
      let truncated = false;
      let header: any = null;
      const q = raw.query({ sql, values: o.params as any, rowsAsArray: true, timeout: o.timeoutMs });
      q.on('error', (e: unknown) => {
        if (settled) return;
        settled = true;
        reject(e);
      });
      q.on('fields', (f: any[] | undefined) => {
        if (columns === null && Array.isArray(f)) columns = f.map((x) => x.name);
      });
      q.on('result', (r: any, index: number = 0) => {
        if (Array.isArray(r)) {
          if (firstSet < 0) firstSet = index;
          if (index !== firstSet) return; // CALL: keep the first result set only
          if (rows.length < o.maxRows) rows.push(cells(r));
          else truncated = true;
        } else if (header === null && columns === null) header = r;
      });
      q.on('end', () => {
        if (settled) return;
        settled = true;
        const dur = Date.now() - started;
        if (columns !== null) resolve({ columns, rows, affected: null, insert_id: null, truncated, duration_ms: dur });
        else resolve({ columns: [], rows: [], affected: Number(header?.affectedRows ?? 0), insert_id: header?.insertId ? String(header.insertId) : null, truncated: false, duration_ms: dur });
      });
    });
  }
  private async meta(sql: string, values: unknown[] = []): Promise<Record<string, any>[]> {
    const [rows] = await this.c.query({ sql, values: values as any });
    return rows as any;
  }
  async tables(): Promise<TableInfo[]> {
    const rows = await this.meta(
      `SELECT TABLE_NAME AS name, TABLE_TYPE AS type, ENGINE AS engine, TABLE_ROWS AS rows_est, (DATA_LENGTH + INDEX_LENGTH) AS size_bytes, TABLE_COLLATION AS collation, TABLE_COMMENT AS comment, UPDATE_TIME AS updated_at FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME`,
    );
    return rows.map((r) => ({
      name: r.name, type: /VIEW/i.test(r.type) ? 'view' : 'table', engine: r.engine ?? null, rows: r.rows_est === null ? null : Number(r.rows_est),
      size_bytes: r.size_bytes === null ? null : Number(r.size_bytes), collation: r.collation ?? null, comment: r.comment || null, updated_at: r.updated_at ?? null,
    }));
  }
  async columns(table: string): Promise<ColumnInfo[]> {
    const rows = await this.meta(`SHOW FULL COLUMNS FROM ${this.dialect.q(table)}`);
    const pkRows = await this.meta(`SHOW INDEX FROM ${this.dialect.q(table)}`).catch(() => []);
    const pk = pkRows.filter((r) => r.Key_name === 'PRIMARY').sort((a, b) => a.Seq_in_index - b.Seq_in_index).map((r) => r.Column_name as string);
    return rows.map((r) => ({
      name: r.Field, type: r.Type, nullable: r.Null === 'YES', key: (r.Key || '') as ColumnInfo['key'], default: r.Default === null ? null : String(r.Default),
      extra: r.Extra || '', comment: r.Comment || '', pk: pk.indexOf(r.Field) + 1,
    }));
  }
  async indexes(table: string): Promise<IndexInfo[]> {
    const rows = await this.meta(`SHOW INDEX FROM ${this.dialect.q(table)}`);
    const map = new Map<string, IndexInfo>();
    for (const r of rows.sort((a, b) => a.Seq_in_index - b.Seq_in_index)) {
      const ix: IndexInfo = map.get(r.Key_name) ?? { name: r.Key_name, unique: !Number(r.Non_unique), primary: r.Key_name === 'PRIMARY', columns: [], type: r.Index_type ?? null };
      ix.columns.push(r.Column_name ?? r.Expression ?? '');
      map.set(r.Key_name, ix);
    }
    return [...map.values()];
  }
  async foreignKeys(table: string): Promise<FkInfo[]> {
    const rows = await this.meta(
      `SELECT CONSTRAINT_NAME AS name, COLUMN_NAME AS col, REFERENCED_TABLE_NAME AS ref_table, REFERENCED_COLUMN_NAME AS ref_col FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND REFERENCED_TABLE_NAME IS NOT NULL ORDER BY CONSTRAINT_NAME, ORDINAL_POSITION`,
      [table],
    );
    const map = new Map<string, FkInfo>();
    for (const r of rows) {
      const fk: FkInfo = map.get(r.name) ?? { name: r.name, columns: [], ref_table: r.ref_table, ref_columns: [] };
      fk.columns.push(r.col);
      fk.ref_columns.push(r.ref_col);
      map.set(r.name, fk);
    }
    return [...map.values()];
  }
  async createSql(table: string): Promise<string> {
    const rows = await this.meta(`SHOW CREATE TABLE ${this.dialect.q(table)}`);
    return String(rows[0]?.['Create Table'] ?? rows[0]?.['Create View'] ?? '');
  }
  async close() {
    await this.c.end().catch(() => {});
  }
}

// ---------------------------------------------------------------------------------------------
// PostgreSQL
// ---------------------------------------------------------------------------------------------

class PgConn implements ManagerConn {
  readonly dialect = dialects.postgresql;
  private c: pg.Client;
  constructor(c: pg.Client) {
    this.c = c;
  }

  static async open(user: string, password: string, database: string, timeoutS: number): Promise<PgConn> {
    const c = new pg.Client({
      // no client-side query_timeout: it would make pg buffer every row (see run()); statement_timeout is enforced
      // by the server and run() adds its own watchdog
      host: '127.0.0.1', port: 5432, user, password, database, connectionTimeoutMillis: 5000, statement_timeout: timeoutS * 1000,
      application_name: 'krevia-db-manager',
    });
    await c.connect();
    await c.query('SET search_path = public');
    return new PgConn(c);
  }
  /** Rows are streamed through a 'row' listener, so only the first `maxRows` rows are ever kept in memory. */
  async run(sql: string, o: RunOpts): Promise<ResultSet> {
    const started = Date.now();
    return new Promise<ResultSet>((resolve, reject) => {
      let settled = false;
      const rows: Cell[][] = [];
      let truncated = false;
      const q = new pg.Query({ text: sql, values: o.params as any, rowMode: 'array' } as any) as any;
      const watchdog = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error('Query dihentikan karena melebihi batas waktu. / The query was stopped because it exceeded the time limit.'));
        void this.c.end().catch(() => {});
      }, o.timeoutMs + 5000);
      q.on('row', (row: unknown[]) => {
        if (rows.length < o.maxRows) rows.push(cells(row));
        else truncated = true;
      });
      q.on('error', (e: unknown) => {
        clearTimeout(watchdog);
        if (settled) return;
        settled = true;
        reject(e);
      });
      q.on('end', (r: any) => {
        clearTimeout(watchdog);
        if (settled) return;
        settled = true;
        const res = Array.isArray(r) ? r[r.length - 1] : r;
        const dur = Date.now() - started;
        if (res?.fields?.length) resolve({ columns: res.fields.map((f: any) => f.name), rows, affected: null, insert_id: null, truncated, duration_ms: dur });
        else resolve({ columns: [], rows: [], affected: res?.rowCount ?? 0, insert_id: null, truncated: false, duration_ms: dur });
      });
      this.c.query(q as any);
    });
  }
  private async meta(sql: string, values: unknown[] = []): Promise<Record<string, any>[]> {
    return (await this.c.query(sql, values as any[])).rows;
  }
  private reg = (table: string) => `${pgId('public')}.${pgId(table)}`;
  async tables(): Promise<TableInfo[]> {
    const rows = await this.meta(
      `SELECT c.relname AS name, c.relkind AS kind, GREATEST(c.reltuples, 0)::bigint AS rows_est, pg_total_relation_size(c.oid) AS size_bytes, obj_description(c.oid, 'pg_class') AS comment
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind IN ('r','p','v','m','f') ORDER BY c.relname`,
    );
    return rows.map((r) => ({
      name: r.name, type: r.kind === 'v' || r.kind === 'm' ? 'view' : 'table', engine: 'heap', rows: Number(r.rows_est), size_bytes: Number(r.size_bytes), collation: null, comment: r.comment ?? null, updated_at: null,
    }));
  }
  async columns(table: string): Promise<ColumnInfo[]> {
    const rows = await this.meta(
      `SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type, NOT a.attnotnull AS nullable, pg_get_expr(d.adbin, d.adrelid) AS "default",
              col_description(a.attrelid, a.attnum) AS comment, a.attidentity AS identity, a.attgenerated AS generated
         FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        WHERE a.attrelid = to_regclass($1) AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`,
      [this.reg(table)],
    );
    const pkRows = await this.meta(
      `SELECT a.attname AS name, k.ord::int AS ord FROM pg_index i JOIN LATERAL unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord) ON true
         JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum WHERE i.indrelid = to_regclass($1) AND i.indisprimary`,
      [this.reg(table)],
    ).catch(() => []);
    const pk = new Map(pkRows.map((r) => [r.name as string, Number(r.ord)]));
    return rows.map((r) => ({
      name: r.name, type: r.type, nullable: !!r.nullable, key: pk.has(r.name) ? 'PRI' : '', default: r.default ?? null,
      extra: [r.identity ? 'identity' : '', r.generated ? 'generated' : ''].filter(Boolean).join(' '), comment: r.comment ?? '', pk: pk.get(r.name) ?? 0,
    }));
  }
  async indexes(table: string): Promise<IndexInfo[]> {
    const rows = await this.meta(`SELECT indexname AS name, indexdef AS def FROM pg_indexes WHERE schemaname = 'public' AND tablename = $1 ORDER BY indexname`, [table]);
    const primary = new Set((await this.meta(`SELECT conname FROM pg_constraint WHERE conrelid = to_regclass($1) AND contype = 'p'`, [this.reg(table)])).map((r) => r.conname));
    return rows.map((r) => {
      const def = String(r.def);
      const cols = /\((.*)\)\s*(?:WHERE.*)?$/.exec(def)?.[1] ?? '';
      return { name: r.name, unique: /CREATE UNIQUE INDEX/i.test(def), primary: primary.has(r.name), columns: cols.split(',').map((s) => s.trim().replace(/^"|"$/g, '')), type: /USING (\w+)/.exec(def)?.[1] ?? null };
    });
  }
  async foreignKeys(table: string): Promise<FkInfo[]> {
    const rows = await this.meta(`SELECT conname AS name, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = to_regclass($1) AND contype = 'f'`, [this.reg(table)]);
    const list = (s: string) => s.split(',').map((x) => x.trim().replace(/^"|"$/g, ''));
    return rows.flatMap((r) => {
      const m = /FOREIGN KEY \((.*?)\) REFERENCES (.*?)\((.*?)\)/.exec(String(r.def));
      return m ? [{ name: r.name, columns: list(m[1]), ref_table: m[2].replace(/^public\./, '').replace(/"/g, ''), ref_columns: list(m[3]) }] : [];
    });
  }
  async createSql(table: string): Promise<string> {
    const info = (await this.tables()).find((t) => t.name === table);
    if (info?.type === 'view') {
      const v = await this.meta(`SELECT pg_get_viewdef(to_regclass($1), true) AS def`, [this.reg(table)]);
      return `CREATE VIEW ${pgId(table)} AS\n${String(v[0]?.def ?? '').trim()}`;
    }
    const cols = await this.columns(table);
    const pk = cols.filter((c) => c.pk).sort((a, b) => a.pk - b.pk).map((c) => pgId(c.name));
    const lines = cols.map((c) => `  ${pgId(c.name)} ${c.type}${c.nullable ? '' : ' NOT NULL'}${c.default !== null ? ` DEFAULT ${c.default}` : ''}`);
    if (pk.length) lines.push(`  PRIMARY KEY (${pk.join(', ')})`);
    return `CREATE TABLE ${pgId(table)} (\n${lines.join(',\n')}\n);`;
  }
  async close() {
    await this.c.end().catch(() => {});
  }
}

// ---------------------------------------------------------------------------------------------
// Sim (SQLite)
// ---------------------------------------------------------------------------------------------

class SimConn implements ManagerConn {
  readonly dialect = dialects.sqlite;
  private engine: DbEngine;
  private name: string;
  constructor(engine: DbEngine, name: string) {
    this.engine = engine;
    this.name = name;
  }

  private async internal(sql: string, params: unknown[] = []): Promise<Record<string, any>[]> {
    const [r] = await simExec(this.engine, this.name, [{ sql, params }], { trusted: true, maxRows: 100_000, timeoutMs: 10_000 });
    if (!r || 'error' in r) throw new Error(r && 'error' in r ? r.error : 'sim error');
    return r.rows.map((row) => Object.fromEntries(r.columns.map((c, i) => [c, row[i]])));
  }
  async run(sql: string, o: RunOpts): Promise<ResultSet> {
    const [r] = await simExec(this.engine, this.name, [{ sql, params: o.params }], { maxRows: o.maxRows, timeoutMs: o.timeoutMs });
    if (!r) throw new Error('no result');
    if ('error' in r) throw Object.assign(new Error(r.error), { sqlMessage: r.error });
    return { ...r, rows: r.rows.map(cells) };
  }
  async tables(): Promise<TableInfo[]> {
    const rows = await this.internal(`SELECT name, type FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name`);
    const tables = rows.filter((r) => r.type === 'table');
    // one worker for all row counts + sizes (views are not counted: a customer view may be arbitrarily expensive)
    const stmts = tables.flatMap((r) => [
      { sql: `SELECT COUNT(*) AS n FROM ${this.dialect.q(r.name)}` },
      { sql: 'SELECT SUM(pgsize) AS s FROM dbstat WHERE name = ?', params: [r.name] },
    ]);
    const res = stmts.length ? await simExec(this.engine, this.name, stmts, { trusted: true, maxRows: 1, timeoutMs: 10_000, stopOnError: false }) : [];
    const val = (i: number): number | null => {
      const r = res.length === stmts.length ? res[i] : undefined;
      return r && !('error' in r) && r.rows[0]?.[0] !== null && r.rows[0]?.[0] !== undefined ? Number(r.rows[0][0]) : null;
    };
    return rows.map((r) => {
      const i = tables.indexOf(r);
      return { name: r.name, type: r.type === 'view' ? 'view' : 'table', engine: 'sqlite', rows: i < 0 ? null : val(i * 2), size_bytes: i < 0 ? null : val(i * 2 + 1) || null, collation: null, comment: null, updated_at: null };
    });
  }
  async columns(table: string): Promise<ColumnInfo[]> {
    const rows = await this.internal(`SELECT * FROM pragma_table_xinfo(?)`, [table]);
    return rows.map((r) => ({
      name: r.name, type: r.type || '', nullable: !r.notnull && !r.pk, key: r.pk ? 'PRI' : '', default: r.dflt_value === null ? null : String(r.dflt_value),
      extra: r.hidden === 2 || r.hidden === 3 ? 'generated' : '', comment: '', pk: Number(r.pk) || 0,
    }));
  }
  async indexes(table: string): Promise<IndexInfo[]> {
    const list = await this.internal(`SELECT * FROM pragma_index_list(?)`, [table]);
    const out: IndexInfo[] = [];
    for (const ix of list) {
      const cols = await this.internal(`SELECT name FROM pragma_index_info(?) ORDER BY seqno`, [ix.name]);
      out.push({ name: ix.name, unique: !!ix.unique, primary: ix.origin === 'pk', columns: cols.map((c) => c.name), type: 'btree' });
    }
    return out;
  }
  async foreignKeys(table: string): Promise<FkInfo[]> {
    const rows = await this.internal(`SELECT * FROM pragma_foreign_key_list(?) ORDER BY id, seq`, [table]);
    const map = new Map<number, FkInfo>();
    for (const r of rows) {
      const fk: FkInfo = map.get(r.id) ?? { name: `fk_${table}_${r.id}`, columns: [], ref_table: r.table, ref_columns: [] };
      fk.columns.push(r.from);
      fk.ref_columns.push(r.to);
      map.set(r.id, fk);
    }
    return [...map.values()];
  }
  async createSql(table: string): Promise<string> {
    const rows = await this.internal(`SELECT sql FROM sqlite_master WHERE name = ?`, [table]);
    return String(rows[0]?.sql ?? '');
  }
  async close() {}
}

// ---------------------------------------------------------------------------------------------
// Public helpers
// ---------------------------------------------------------------------------------------------

export function openSimConn(engine: DbEngine, name: string): ManagerConn {
  return new SimConn(engine, name);
}
/** Exported for unit tests (fake drivers); production code uses openMysqlConn / openPgConn. */
export { MysqlConn, PgConn };
export const openMysqlConn = MysqlConn.open;
export const openPgConn = PgConn.open;

/** Friendly message for an error thrown by the customer's own SQL. */
export function sqlErrorMessage(e: any): { message: string; code: string | number | null } {
  const message = String(e?.sqlMessage ?? e?.message ?? e).replace(/\s+/g, ' ').slice(0, 600);
  return { message, code: e?.code ?? e?.errno ?? null };
}

export async function assertTable(conn: ManagerConn, table: string): Promise<TableInfo> {
  const t = (await conn.tables()).find((x) => x.name === table);
  if (!t) throw httpError.notFound({ id: 'Tabel tidak ditemukan di database ini.', en: 'Table not found in this database.' });
  return t;
}

export interface StatementResult extends Partial<ResultSet> {
  statement: string;
  error?: string;
  error_code?: string | number | null;
}

/** Run a script (several statements, split safely). Stops at the first error. */
export async function runScript(conn: ManagerConn, sql: string, o: { maxRows: number; timeoutMs: number; maxStatements?: number }): Promise<{ results: StatementResult[]; ok: boolean }> {
  const statements = splitSql(sql, conn.dialect.id);
  const max = o.maxStatements ?? 100;
  if (!statements.length) throw httpError.badRequest({ id: 'Tidak ada perintah SQL untuk dijalankan.', en: 'There is no SQL statement to run.' });
  if (statements.length > max) throw httpError.badRequest({ id: `Terlalu banyak perintah sekaligus (maksimal ${max}). Gunakan fitur impor untuk berkas besar.`, en: `Too many statements at once (max ${max}). Use import for large files.` });
  const results: StatementResult[] = [];
  for (const statement of statements) {
    try {
      results.push({ statement: statement.length > 2000 ? `${statement.slice(0, 2000)}…` : statement, ...(await conn.run(statement, { maxRows: o.maxRows, timeoutMs: o.timeoutMs })) });
    } catch (e) {
      const { message, code } = sqlErrorMessage(e);
      results.push({ statement: statement.slice(0, 2000), error: message, error_code: code });
      return { results, ok: false };
    }
  }
  return { results, ok: true };
}

const escLike = (s: string) => s.replace(/[!%_]/g, (m) => `!${m}`);

export async function browseTable(
  conn: ManagerConn,
  table: string,
  q: { page: number; perPage: number; sort?: string; order?: 'ASC' | 'DESC'; search?: string; timeoutMs: number },
) {
  const info = await assertTable(conn, table);
  const cols = await conn.columns(table);
  const d = conn.dialect;
  const params: unknown[] = [];
  let where = '';
  if (q.search?.trim()) {
    const like = `%${escLike(q.search.trim())}%`;
    const parts = cols.map((c) => {
      params.push(like);
      return `${d.text(d.q(c.name))} ${d.like} ${d.param(params.length)} ESCAPE '!'`;
    });
    where = ` WHERE ${parts.join(' OR ')}`;
  }
  const sortCol = q.sort && cols.find((c) => c.name === q.sort);
  const pkCols = cols.filter((c) => c.pk).sort((a, b) => a.pk - b.pk);
  const orderBy = sortCol ? ` ORDER BY ${d.q(sortCol.name)} ${q.order === 'DESC' ? 'DESC' : 'ASC'}` : pkCols.length ? ` ORDER BY ${pkCols.map((c) => d.q(c.name)).join(', ')}` : '';
  const total = Number((await conn.run(`SELECT COUNT(*) FROM ${d.q(table)}${where}`, { maxRows: 1, timeoutMs: q.timeoutMs, params })).rows[0]?.[0] ?? 0);
  const offset = (q.page - 1) * q.perPage;
  const res = await conn.run(`SELECT * FROM ${d.q(table)}${where}${orderBy} LIMIT ${q.perPage} OFFSET ${offset}`, { maxRows: q.perPage, timeoutMs: q.timeoutMs, params });
  return {
    table: info.name,
    type: info.type,
    columns: cols.map((c) => ({ name: c.name, type: c.type, pk: c.pk > 0, nullable: c.nullable })),
    rows: res.rows,
    total,
    page: q.page,
    perPage: q.perPage,
    pages: Math.max(1, Math.ceil(total / q.perPage)),
    sort: sortCol ? sortCol.name : null,
    order: q.order ?? 'ASC',
  };
}

export async function tableStructure(conn: ManagerConn, table: string) {
  const info = await assertTable(conn, table);
  const [columns, indexes, foreign_keys, create_sql] = await Promise.all([conn.columns(table), conn.indexes(table), conn.foreignKeys(table), conn.createSql(table)]);
  return { table: info.name, type: info.type, engine: info.engine, rows: info.rows, size_bytes: info.size_bytes, collation: info.collation, comment: info.comment, columns, indexes, foreign_keys, create_sql };
}

/** CSV (UTF-8 with BOM for Excel), produced in batches. */
export async function* exportCsv(conn: ManagerConn, table: string, o: { maxRows: number; timeoutMs: number }): AsyncGenerator<string> {
  await assertTable(conn, table);
  const cols = await conn.columns(table);
  const d = conn.dialect;
  const pk = cols.filter((c) => c.pk).sort((a, b) => a.pk - b.pk).map((c) => d.q(c.name));
  const order = pk.length ? ` ORDER BY ${pk.join(', ')}` : '';
  yield '﻿' + csvRow(cols.map((c) => c.name));
  const batch = 2000;
  for (let offset = 0; offset < o.maxRows; offset += batch) {
    const res = await conn.run(`SELECT * FROM ${d.q(table)}${order} LIMIT ${Math.min(batch, o.maxRows - offset)} OFFSET ${offset}`, { maxRows: batch, timeoutMs: o.timeoutMs });
    if (!res.rows.length) return;
    yield res.rows.map(csvRow).join('');
    if (res.rows.length < batch) return;
  }
}
