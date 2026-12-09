/**
 * Streaming SQL file reader used to restore dumps.
 *
 * SECURITY: uploaded SQL is NEVER piped into the `mysql` / `psql` clients (their client-side commands such as
 * `\!` or `system` would run shell commands as root). Instead the file is split into statements here and every
 * statement is executed over a normal protocol connection that is confined to the target database
 * (kpm-<id> user/role, or the SQLite sandbox in sim mode).
 */
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { pipeline, type Readable } from 'node:stream';
import { createGunzip } from 'node:zlib';

export type FileDialect = 'mysql' | 'postgresql' | 'sqlite';

async function* fileLines(file: string, maxBytes: number): AsyncGenerator<string> {
  let src: Readable = createReadStream(file);
  if (/\.gz$/i.test(file)) src = pipeline(src, createGunzip(), () => {}) as unknown as Readable;
  const rl = createInterface({ input: src, crlfDelay: Infinity });
  let seen = 0;
  for await (const line of rl) {
    seen += line.length + 1;
    if (seen > maxBytes) {
      src.destroy();
      throw new Error('SQL_TOO_LARGE');
    }
    yield line;
  }
}

const unescapeCopy = (s: string) =>
  s.replace(/\\(.)/gs, (_, c: string) => ({ n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', '\\': '\\' } as Record<string, string>)[c] ?? c);
const pgLiteral = (v: string) => (v === '\\N' ? 'NULL' : `'${unescapeCopy(v).replace(/'/g, "''").replace(/\0/g, '')}'`);

/** Yields complete SQL statements (without the trailing delimiter). PostgreSQL `COPY … FROM stdin` blocks become INSERTs. */
export async function* readStatements(file: string, dialect: FileDialect, maxBytes: number): AsyncGenerator<string> {
  let delim = ';';
  let buf = '';
  let code = false;
  let mode: 'n' | 'sq' | 'dq' | 'bt' | 'blk' | 'dollar' = 'n';
  let backslash = false;
  let tag = '';
  let copy: { target: string; cols: string; rows: string[] } | null = null;

  const copyInsert = (c: NonNullable<typeof copy>) =>
    `INSERT INTO ${c.target}${c.cols ? ` (${c.cols})` : ''} VALUES ${c.rows.map((r) => `(${r.split('\t').map(pgLiteral).join(', ')})`).join(', ')}`;

  for await (const line of fileLines(file, maxBytes)) {
    if (copy) {
      if (line === '\\.') {
        if (copy.rows.length) yield copyInsert(copy);
        copy = null;
      } else {
        copy.rows.push(line);
        if (copy.rows.length >= 200) {
          yield copyInsert(copy);
          copy.rows = [];
        }
      }
      continue;
    }
    // psql meta-commands (pg_dump 18 emits a restrict line first and an unrestrict line last) are never executed. Only
    // comments can precede one in the buffer, so test "no code yet" rather than "empty buffer".
    if (mode === 'n' && !code && dialect === 'postgresql' && /^\s*\\/.test(line)) continue;
    if (mode === 'n' && !buf.trim()) {
      if (dialect === 'mysql') {
        const m = /^\s*DELIMITER\s+(\S+)\s*$/i.exec(line);
        if (m) {
          delim = m[1];
          continue;
        }
      }
      if (dialect === 'postgresql' && /^\s*\\/.test(line)) continue; // psql meta-command: never executed
      if (!line.trim()) continue;
    }
    let i = 0;
    const n = line.length;
    while (i < n) {
      const c = line[i];
      if (mode === 'n') {
        if (line.startsWith(delim, i)) {
          const stmt = buf.trim();
          buf = '';
          i += delim.length;
          const had = code;
          code = false;
          if (!had || !stmt) continue;
          // pg_dump puts a "-- Data for Name: ..." comment block directly before every COPY: it is part of the buffered statement
          const cm = dialect === 'postgresql' ? /^COPY\s+(\S+?)\s*(?:\(([^)]*)\))?\s+FROM\s+stdin\b/is.exec(stmt.replace(/^(?:\s*--[^\n]*(?:\n|$))+/, '').trimStart()) : null;
          if (cm) copy = { target: cm[1], cols: cm[2] ?? '', rows: [] };
          else yield stmt;
          continue;
        }
        if (c === "'") {
          backslash = dialect === 'mysql' || /(?:^|[^A-Za-z0-9_])[eE]$/.test(buf);
          mode = 'sq';
        } else if (c === '"') {
          backslash = dialect === 'mysql';
          mode = 'dq';
        } else if (c === '`') mode = 'bt';
        else if ((c === '-' && line[i + 1] === '-') || (c === '#' && dialect === 'mysql')) {
          buf += line.slice(i);
          i = n;
          continue;
        } else if (c === '/' && line[i + 1] === '*') {
          mode = 'blk';
          if (line[i + 2] === '!') code = true;
          buf += '/*';
          i += 2;
          continue;
        } else if (c === '$' && dialect === 'postgresql') {
          const m = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(line.slice(i, i + 80));
          if (m) {
            mode = 'dollar';
            tag = m[0];
            buf += tag;
            i += tag.length;
            code = true;
            continue;
          }
        }
        buf += c;
        if (!/\s/.test(c)) code = true;
        i++;
      } else if (mode === 'blk') {
        const e = line.indexOf('*/', i);
        if (e < 0) {
          buf += line.slice(i);
          i = n;
        } else {
          buf += line.slice(i, e + 2);
          i = e + 2;
          mode = 'n';
        }
      } else if (mode === 'dollar') {
        const e = line.indexOf(tag, i);
        if (e < 0) {
          buf += line.slice(i);
          i = n;
        } else {
          buf += line.slice(i, e + tag.length);
          i = e + tag.length;
          mode = 'n';
        }
      } else {
        const q = mode === 'sq' ? "'" : mode === 'dq' ? '"' : '`';
        if (backslash && mode !== 'bt' && c === '\\') {
          buf += line.slice(i, i + 2);
          i += 2;
          continue;
        }
        buf += c;
        i++;
        if (c === q) mode = 'n';
      }
    }
    buf += '\n';
  }
  if (code && buf.trim()) yield buf.trim();
}

/**
 * Remove `DEFINER=user@host` clauses (MariaDB dumps of views/triggers/routines). The confined manager login may not
 * create objects for another definer, so the object is created with the restoring login as definer instead.
 */
export function stripDefiner(stmt: string): string {
  return stmt.replace(/\bDEFINER\s*=\s*(?:`[^`]*`|'[^']*'|[^\s@]+)\s*@\s*(?:`[^`]*`|'[^']*'|[^\s*]+)\s*/gi, '');
}

/** Statements that real MySQL dumps contain but SQLite (sim mode) cannot run. */
export function sanitizeForSqlite(stmt: string): string | null {
  if (/^(SET|LOCK\s+TABLES|UNLOCK\s+TABLES|USE|FLUSH|START\s+TRANSACTION|COMMIT|BEGIN)\b/i.test(stmt)) return null;
  if (/^\/\*!\d+/.test(stmt)) return null;
  if (/^(CREATE|DROP)\s+(DATABASE|SCHEMA)\b/i.test(stmt)) return null;
  return stmt
    .replace(/\)\s*ENGINE\s*=\s*\w+[^;]*$/is, ')')
    .replace(/\bAUTO_INCREMENT(\s*=\s*\d+)?/gi, '')
    .replace(/\bUNSIGNED\b/gi, '')
    .replace(/\s+(?:DEFAULT\s+)?(?:CHARSET|CHARACTER\s+SET)\s*=?\s*\w+/gi, '')
    .replace(/\s+COLLATE\s*=?\s*\w+/gi, '');
}

export interface LoadOptions {
  maxBytes: number;
  /** statements per call to `run` (sim batches, real engines run one by one) */
  batch?: number;
  /** errors of these statements are ignored (SET …) */
  tolerate?: (stmt: string) => boolean;
  onProgress?: (count: number) => void;
}

export class RestoreError extends Error {
  statementNo: number;
  snippet: string;
  constructor(statementNo: number, snippet: string, message: string) {
    super(message);
    this.statementNo = statementNo;
    this.snippet = snippet;
  }
}

export async function loadSqlFile(file: string, dialect: FileDialect, run: (stmts: string[]) => Promise<void>, o: LoadOptions): Promise<{ statements: number }> {
  const batchSize = o.batch ?? 1;
  let pending: string[] = [];
  let count = 0;
  const flush = async () => {
    if (!pending.length) return;
    const chunk = pending;
    pending = [];
    try {
      await run(chunk);
    } catch (e: any) {
      if (chunk.length === 1 && o.tolerate?.(chunk[0])) return;
      throw new RestoreError(count, chunk[0].slice(0, 200), String(e?.sqlMessage ?? e?.message ?? e));
    }
  };
  for await (const stmt of readStatements(file, dialect, o.maxBytes)) {
    count++;
    pending.push(stmt);
    if (pending.length >= batchSize) await flush();
    if (count % 500 === 0) o.onProgress?.(count);
  }
  await flush();
  return { statements: count };
}
