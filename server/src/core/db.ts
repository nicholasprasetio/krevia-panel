/**
 * Thin, synchronous SQLite layer on top of Node's built-in `node:sqlite`.
 *
 *   all<T>(sql, ...params)   -> T[]
 *   get<T>(sql, ...params)   -> T | undefined
 *   run(sql, ...params)      -> { changes, lastInsertRowid }
 *   insert(table, data)      -> new id   (objects/arrays are JSON-encoded, booleans -> 0/1)
 *   update(table, id, data)  -> changes
 *   tx(() => { ... })        -> runs inside a transaction (nestable via savepoints)
 *
 * Params may be positional (`?`) or a single object for named params (`:name`, `$name`, `@name`).
 */
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';
import { config } from '../config.ts';

export const db = new DatabaseSync(config.dbPath);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
  PRAGMA synchronous = NORMAL;
`);

export type Row = Record<string, any>;
export type Param = SQLInputValue | boolean | undefined | object;

const cache = new Map<string, StatementSync>();
function stmt(sql: string): StatementSync {
  let s = cache.get(sql);
  if (!s) {
    s = db.prepare(sql);
    if (cache.size > 500) cache.clear();
    cache.set(sql, s);
  }
  return s;
}

function toSql(v: Param): SQLInputValue {
  if (v === undefined || v === null) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'number' || typeof v === 'string' || typeof v === 'bigint') return v;
  if (v instanceof Uint8Array) return v;
  if (v instanceof Date) return v.toISOString();
  return JSON.stringify(v);
}

function isNamed(params: Param[]): params is [Record<string, Param>] {
  return (
    params.length === 1 &&
    params[0] !== null &&
    typeof params[0] === 'object' &&
    !(params[0] instanceof Uint8Array) &&
    !(params[0] instanceof Date) &&
    !Array.isArray(params[0])
  );
}

function exec<T>(sql: string, params: Param[], fn: (s: StatementSync, p: any[]) => T): T {
  const s = stmt(sql);
  if (isNamed(params)) {
    const named: Record<string, SQLInputValue> = {};
    for (const [k, v] of Object.entries(params[0])) named[k] = toSql(v as Param);
    return fn(s, [named]);
  }
  return fn(s, params.map(toSql));
}

export function all<T = Row>(sql: string, ...params: Param[]): T[] {
  return exec(sql, params, (s, p) => s.all(...p)) as T[];
}

export function get<T = Row>(sql: string, ...params: Param[]): T | undefined {
  return exec(sql, params, (s, p) => s.get(...p)) as T | undefined;
}

export function run(sql: string, ...params: Param[]): { changes: number; lastInsertRowid: number } {
  const r = exec(sql, params, (s, p) => s.run(...p));
  return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) };
}

/** Count helper: value of the first column of the first row. */
export function scalar<T = number>(sql: string, ...params: Param[]): T {
  const row = get<Row>(sql, ...params);
  return (row ? Object.values(row)[0] : null) as T;
}

const IDENT = /^[a-z_][a-z0-9_]*$/i;
function ident(name: string): string {
  if (!IDENT.test(name)) throw new Error(`Invalid SQL identifier: ${name}`);
  return name;
}

export function insert(table: string, data: Record<string, Param>): number {
  const keys = Object.keys(data).filter((k) => data[k] !== undefined);
  const sql = `INSERT INTO ${ident(table)} (${keys.map(ident).join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`;
  return run(sql, ...keys.map((k) => data[k])).lastInsertRowid;
}

export function update(table: string, id: number | string, data: Record<string, Param>, idColumn = 'id'): number {
  const keys = Object.keys(data).filter((k) => data[k] !== undefined);
  if (!keys.length) return 0;
  const hasUpdatedAt = tableHasColumn(table, 'updated_at') && !keys.includes('updated_at');
  const sets = keys.map((k) => `${ident(k)} = ?`);
  if (hasUpdatedAt) sets.push(`updated_at = datetime('now')`);
  const sql = `UPDATE ${ident(table)} SET ${sets.join(', ')} WHERE ${ident(idColumn)} = ?`;
  return run(sql, ...keys.map((k) => data[k]), id).changes;
}

const columnCache = new Map<string, Set<string>>();
export function tableColumns(table: string): Set<string> {
  let cols = columnCache.get(table);
  if (!cols) {
    cols = new Set(all<{ name: string }>(`PRAGMA table_info(${ident(table)})`).map((c) => c.name));
    columnCache.set(table, cols);
  }
  return cols;
}
export function tableHasColumn(table: string, column: string): boolean {
  return tableColumns(table).has(column);
}

/** Add a column if it does not exist yet (for additive schema changes in modules). */
export function ensureColumn(table: string, column: string, definition: string) {
  if (!tableHasColumn(table, column)) {
    db.exec(`ALTER TABLE ${ident(table)} ADD COLUMN ${ident(column)} ${definition}`);
    columnCache.delete(table);
  }
}

let depth = 0;
/** Run fn inside a transaction. Nested calls use savepoints. */
export function tx<T>(fn: () => T): T {
  const sp = `sp_${depth}`;
  db.exec(depth === 0 ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${sp}`);
  depth++;
  try {
    const result = fn();
    if (result instanceof Promise) throw new Error('tx() callback must be synchronous');
    depth--;
    db.exec(depth === 0 ? 'COMMIT' : `RELEASE ${sp}`);
    return result;
  } catch (err) {
    depth--;
    db.exec(depth === 0 ? 'ROLLBACK' : `ROLLBACK TO ${sp}; RELEASE ${sp}`);
    throw err;
  }
}

/** Parse a JSON column safely. */
export function json<T>(text: unknown, fallback: T): T {
  if (text === null || text === undefined || text === '') return fallback;
  if (typeof text !== 'string') return text as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

/** Execute a multi-statement SQL script (used for module schemas). */
export function execScript(sql: string) {
  db.exec(sql);
  columnCache.clear();
}

/** Simple pagination helper. */
export function paginate<T = Row>(
  baseSql: string,
  params: Param[],
  opts: { page?: number; perPage?: number; orderBy?: string },
): { items: T[]; total: number; page: number; perPage: number; pages: number } {
  const page = Math.max(1, Number(opts.page) || 1);
  const perPage = Math.min(500, Math.max(1, Number(opts.perPage) || 25));
  const total = Number(scalar(`SELECT COUNT(*) FROM (${baseSql})`, ...params) ?? 0);
  const order = opts.orderBy ? ` ORDER BY ${opts.orderBy}` : '';
  const items = all<T>(`${baseSql}${order} LIMIT ${perPage} OFFSET ${(page - 1) * perPage}`, ...params);
  return { items, total, page, perPage, pages: Math.max(1, Math.ceil(total / perPage)) };
}
