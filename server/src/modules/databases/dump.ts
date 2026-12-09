/**
 * Dump / restore plumbing: plain-SQL dumps (real mariadb-dump / pg_dump on Linux, an equivalent generator for the
 * SQLite files of sim mode), gzip helpers and restore of `.sql` / `.sql.gz` files through the confined connection.
 */
import { createReadStream, createWriteStream, readFileSync, statSync } from 'node:fs';
import { open } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';
import { sys } from '../../core/system.ts';
import { MYSQL_SOCKET, PG_SOCKET_DIR } from './admin.ts';
import type { DbEngine } from './lib.ts';
import { loadSqlFile, sanitizeForSqlite, stripDefiner, type FileDialect } from './restore.ts';
import { simExec, simExists, simOpenInternal } from './sim.ts';

export const BACKUP_DIR = '/var/lib/krevia/db-backups';
export const UPLOAD_DIR = '/var/lib/krevia/db-uploads';
export const SIM_DUMP_MARKER = '-- Krevia sim dump (sqlite)';

const sqlLit = (v: unknown): string => {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number' || typeof v === 'bigint') return String(v);
  if (v instanceof Uint8Array) return `X'${Buffer.from(v).toString('hex')}'`;
  return `'${String(v).replace(/'/g, "''")}'`;
};

/** SQL text that recreates a sim database (schema + rows). */
export function simDumpSql(engine: DbEngine, name: string): string {
  const out: string[] = [SIM_DUMP_MARKER, `-- Database: ${name} (${engine === 'mysql' ? 'MariaDB' : 'PostgreSQL'} emulation)`, `-- Generated: ${new Date().toISOString()}`, ''];
  if (!simExists(engine, name)) return out.join('\n');
  const db = simOpenInternal(engine, name);
  try {
    const objs = db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 WHEN 'view' THEN 2 ELSE 3 END, rowid").all() as any[];
    out.push('PRAGMA foreign_keys = OFF;', 'BEGIN;');
    for (const o of objs.filter((x) => x.type === 'table')) {
      out.push(`DROP TABLE IF EXISTS "${o.name.replace(/"/g, '""')}";`, `${o.sql};`);
      const cols = (db.prepare(`PRAGMA table_info("${o.name.replace(/"/g, '""')}")`).all() as any[]).map((c) => `"${String(c.name).replace(/"/g, '""')}"`);
      for (const row of db.prepare(`SELECT * FROM "${o.name.replace(/"/g, '""')}"`).iterate() as Iterable<Record<string, unknown>>) {
        out.push(`INSERT INTO "${o.name.replace(/"/g, '""')}" (${cols.join(', ')}) VALUES (${Object.values(row).map(sqlLit).join(', ')});`);
      }
      out.push('');
    }
    for (const o of objs.filter((x) => x.type !== 'table')) out.push(`${o.sql};`);
    out.push('COMMIT;', 'PRAGMA foreign_keys = ON;', '');
  } finally {
    db.close();
  }
  return out.join('\n');
}

/** Write a plain .sql dump of one database to a server path. */
export async function dumpToFile(o: { engine: DbEngine; name: string; accountId?: number | null }, destServerPath: string): Promise<void> {
  await sys.mkdir(path.posix.dirname(destServerPath), { mode: 0o700 });
  const dest = sys.path(destServerPath);
  if (o.engine === 'mysql') {
    await sys.exec(
      'mariadb-dump',
      [`--socket=${MYSQL_SOCKET}`, '--user=root', '--single-transaction', '--quick', '--routines', '--events', '--triggers', '--hex-blob', '--default-character-set=utf8mb4', `--result-file=${dest}`, '--', o.name],
      { accountId: o.accountId, timeoutMs: 3_600_000 },
    );
  } else {
    await sys.exec('pg_dump', ['-h', PG_SOCKET_DIR, '-U', 'postgres', '--no-owner', '--no-privileges', '--clean', '--if-exists', '--encoding=UTF8', '-f', dest, '-d', o.name], {
      accountId: o.accountId,
      timeoutMs: 3_600_000,
      env: { PGCONNECT_TIMEOUT: '5' },
    });
  }
  if (sys.isSim) await sys.writeFile(destServerPath, simDumpSql(o.engine, o.name), { mode: 0o600 });
  else await sys.chmod(destServerPath, 0o600);
}

export async function gzipFile(srcServerPath: string, destServerPath: string): Promise<number> {
  const dest = sys.path(destServerPath);
  await pipeline(createReadStream(sys.path(srcServerPath)), createGzip({ level: 6 }), createWriteStream(dest, { mode: 0o600 }));
  return statSync(dest).size;
}

/** Look at the head of a dump to see which SQL flavour it is. */
export async function detectDialect(machineFile: string, engine: DbEngine): Promise<FileDialect> {
  const fh = await open(machineFile, 'r');
  try {
    const buf = Buffer.alloc(4096);
    const { bytesRead } = await fh.read(buf, 0, 4096, 0);
    let head = buf.subarray(0, bytesRead);
    if (head[0] === 0x1f && head[1] === 0x8b) {
      // gzip: decompress only the beginning
      const chunks: Buffer[] = [];
      let size = 0;
      await new Promise<void>((resolve) => {
        const rs = createReadStream(machineFile).pipe(createGunzip());
        rs.on('data', (c: Buffer) => {
          chunks.push(c);
          size += c.length;
          if (size > 4096) {
            rs.destroy();
            resolve();
          }
        });
        rs.on('end', () => resolve());
        rs.on('error', () => resolve());
        rs.on('close', () => resolve());
      });
      head = Buffer.concat(chunks).subarray(0, 4096);
    }
    return head.toString('utf8').includes(SIM_DUMP_MARKER) ? 'sqlite' : engine;
  } finally {
    await fh.close();
  }
}

export interface RestoreTarget {
  engine: DbEngine;
  name: string;
  accountId?: number | null;
  /** open the confined (Linux) connection */
  open?: (timeoutS: number) => Promise<{ run(sql: string, o: { maxRows: number; timeoutMs: number }): Promise<unknown>; close(): Promise<void> }>;
}

/** Load a .sql / .sql.gz file into one database. Never hands the file to a mysql/psql client. */
export async function restoreFile(t: RestoreTarget, srcServerPath: string, o: { maxBytes: number; onProgress?: (n: number) => void }): Promise<{ statements: number }> {
  const file = sys.path(srcServerPath);
  const dialect = await detectDialect(file, t.engine);
  if (sys.isSim) {
    return loadSqlFile(
      file,
      dialect,
      async (stmts) => {
        const prepared = stmts.map((s) => (dialect === 'sqlite' ? s : sanitizeForSqlite(s))).filter((s): s is string => !!s);
        if (!prepared.length) return;
        // NOT trusted: the file comes from the customer, so the same authorizer as the SQL console applies
        // (no ATTACH/DETACH, no write PRAGMAs, no extension loading) and the dump cannot reach other files.
        const res = await simExec(t.engine, t.name, prepared.map((sql) => ({ sql })), { trusted: false, stopOnError: true, timeoutMs: 60_000, maxRows: 1 });
        const bad = res.find((r) => 'error' in r) as { error: string } | undefined;
        if (bad) throw new Error(bad.error);
      },
      { maxBytes: o.maxBytes, batch: 200, onProgress: o.onProgress, tolerate: () => true },
    );
  }
  if (!t.open) throw new Error('no connection opener');
  const conn = await t.open(3600);
  try {
    if (t.engine === 'mysql') {
      await conn.run('SET NAMES utf8mb4', { maxRows: 1, timeoutMs: 10_000 });
      await conn.run('SET FOREIGN_KEY_CHECKS = 0', { maxRows: 1, timeoutMs: 10_000 });
    }
    return await loadSqlFile(file, dialect, async ([stmt]) => void (await conn.run(t.engine === 'mysql' ? stripDefiner(stmt) : stmt, { maxRows: 1, timeoutMs: 3_600_000 })), {
      maxBytes: o.maxBytes,
      onProgress: o.onProgress,
      tolerate: (s) => /^\s*(SET|SELECT\s+pg_catalog\.set_config)\b/i.test(s),
    });
  } finally {
    await conn.close().catch(() => {});
  }
}

export const headOf = (machineFile: string, n = 200): string => {
  try {
    return readFileSync(machineFile).subarray(0, n).toString('utf8');
  } catch {
    return '';
  }
};
