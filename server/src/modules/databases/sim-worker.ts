/**
 * Worker thread that runs SQL against one simulated database (a SQLite file in the sandbox).
 * Running in a worker lets the parent enforce a hard time limit (terminate) so a runaway query
 * (e.g. an endless recursive CTE) can never block the panel.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { DatabaseSync, constants } from 'node:sqlite';

interface Job {
  file: string;
  statements: { sql: string; params?: unknown[] }[];
  maxRows: number;
  trusted: boolean;
  stopOnError: boolean;
}

const READ_PRAGMAS = new Set(['table_info', 'table_xinfo', 'table_list', 'index_list', 'index_info', 'index_xinfo', 'foreign_key_list', 'integrity_check', 'quick_check', 'foreign_keys', 'user_version']);
const BAD_FUNCTIONS = new Set(['load_extension', 'readfile', 'writefile', 'edit', 'fts3_tokenizer']);

const q = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** Translate the most common MySQL helper statements so the demo DB manager feels familiar. Returns [sql, trusted]. */
function translate(sql: string): [string, boolean] {
  const s = sql.trim().replace(/;+$/, '');
  let m: RegExpExecArray | null;
  if (/^show\s+(full\s+)?tables$/i.test(s)) return [`SELECT name AS "Tables_in_database" FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY 1`, true];
  if ((m = /^(?:describe|desc|show\s+(?:full\s+)?columns\s+from|show\s+(?:full\s+)?fields\s+from)\s+[`"]?([A-Za-z0-9_]+)[`"]?$/i.exec(s))) {
    return [`SELECT name AS "Field", type AS "Type", CASE "notnull" WHEN 1 THEN 'NO' ELSE 'YES' END AS "Null", CASE WHEN pk > 0 THEN 'PRI' ELSE '' END AS "Key", dflt_value AS "Default" FROM pragma_table_info(${q(m[1])})`, true];
  }
  if ((m = /^show\s+create\s+table\s+[`"]?([A-Za-z0-9_]+)[`"]?$/i.exec(s))) return [`SELECT name AS "Table", sql AS "Create Table" FROM sqlite_master WHERE name = ${q(m[1])}`, true];
  if ((m = /^show\s+(?:index|indexes|keys)\s+from\s+[`"]?([A-Za-z0-9_]+)[`"]?$/i.exec(s))) return [`SELECT * FROM pragma_index_list(${q(m[1])})`, true];
  if (/^select\s+version\s*\(\s*\)$/i.test(s)) return [`SELECT sqlite_version() AS "version()"`, true];
  return [sql, false];
}

function run(job: Job) {
  const db = new DatabaseSync(job.file);
  const results: any[] = [];
  const guard = () =>
    db.setAuthorizer((code: number, a1: any) => {
      if (code === constants.SQLITE_ATTACH || code === constants.SQLITE_DETACH) return 1;
      if (code === constants.SQLITE_PRAGMA) return READ_PRAGMAS.has(String(a1).toLowerCase()) ? 0 : 1;
      if (code === constants.SQLITE_FUNCTION && BAD_FUNCTIONS.has(String(a1).toLowerCase())) return 1;
      return 0;
    });
  try {
    for (const st of job.statements) {
      const started = Date.now();
      try {
        let [sql, internal] = translate(st.sql);
        const trusted = job.trusted || internal;
        if (!trusted && /^\s*(?:\/\*.*?\*\/\s*|--[^\n]*\n\s*)*vacuum\b/is.test(sql)) throw new Error('VACUUM tidak diizinkan di sini. / VACUUM is not allowed here.');
        if (trusted) db.setAuthorizer(null);
        else guard();
        const stmt = db.prepare(sql);
        const cols = stmt.columns();
        if (cols.length > 0) {
          stmt.setReturnArrays(true);
          const rows: unknown[][] = [];
          let truncated = false;
          for (const r of stmt.iterate(...((st.params ?? []) as any[]))) {
            if (rows.length >= job.maxRows) {
              truncated = true;
              break;
            }
            rows.push(r as unknown as unknown[]);
          }
          results.push({ columns: cols.map((c: any) => c.name), rows, affected: null, insert_id: null, truncated, duration_ms: Date.now() - started });
        } else {
          const r: any = stmt.run(...((st.params ?? []) as any[]));
          results.push({ columns: [], rows: [], affected: Number(r.changes), insert_id: r.lastInsertRowid ? String(r.lastInsertRowid) : null, truncated: false, duration_ms: Date.now() - started });
        }
      } catch (e: any) {
        results.push({ error: String(e?.message ?? e) });
        if (job.stopOnError) break;
      }
    }
  } finally {
    try {
      db.close();
    } catch {
      /* ignore */
    }
  }
  return results;
}

try {
  parentPort!.postMessage({ results: run(workerData as Job) });
} catch (e: any) {
  parentPort!.postMessage({ fatal: String(e?.message ?? e) });
}
