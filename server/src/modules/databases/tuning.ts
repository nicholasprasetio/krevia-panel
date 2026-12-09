/**
 * Server-level administration: MariaDB / PostgreSQL tunables with presets, bind/listen policy, health, root password.
 * Managed config files (one per engine, fully regenerated, validated before use, previous content restored on failure):
 *   /etc/mysql/mariadb.conf.d/60-krevia.cnf            (validated with `mariadbd --defaults-file=<candidate> --verbose --help`)
 *   /etc/postgresql/<v>/main/conf.d/60-krevia.conf     (validated through pg_file_settings)
 */
import { httpError, type Msg } from '../../core/http.ts';
import { getSetting, registerSettingDefaults, setSetting } from '../../core/settings.ts';
import { sys } from '../../core/system.ts';
import { getPolicy, mysqlAdmin, pgAdmin } from './admin.ts';
import { dbError } from './admin.ts';
import { myStr, parseSize, pgId, pgStr, passwordHash, type DbEngine } from './lib.ts';
import { pgConfDir } from './ops.ts';

export const MYSQL_CNF = '/etc/mysql/mariadb.conf.d/60-krevia.cnf';
export const pgConfFile = () => `${pgConfDir()}/conf.d/60-krevia.conf`;

export type TunableType = 'int' | 'size' | 'bool' | 'float';
export interface Tunable {
  key: string;
  type: TunableType;
  min?: number;
  max?: number;
  /** can be changed at runtime without a restart */
  dynamic: boolean;
  label: Msg;
  description: Msg;
}

const T = (key: string, type: TunableType, dynamic: boolean, min: number | undefined, max: number | undefined, id: string, en: string, did: string, den: string): Tunable => ({
  key, type, dynamic, min, max, label: { id, en }, description: { id: did, en: den },
});
const MB = 1024 ** 2;
const GB = 1024 ** 3;

export const MYSQL_TUNABLES: Tunable[] = [
  T('max_connections', 'int', true, 20, 10000, 'Koneksi maksimum', 'Max connections', 'Jumlah koneksi bersamaan yang diizinkan ke server.', 'Maximum number of simultaneous connections.'),
  T('max_user_connections', 'int', true, 0, 10000, 'Koneksi maksimum per pengguna', 'Max connections per user', '0 berarti tanpa batas per pengguna.', '0 means unlimited per user.'),
  T('innodb_buffer_pool_size', 'size', true, 8 * MB, 1024 * GB, 'Buffer pool InnoDB', 'InnoDB buffer pool', 'Memori cache data InnoDB. Umumnya 50–70% RAM server.', 'InnoDB data cache. Usually 50–70% of server RAM.'),
  T('innodb_log_file_size', 'size', true, 8 * MB, 64 * GB, 'Ukuran log InnoDB', 'InnoDB log file size', 'Ukuran redo log; lebih besar = tulis lebih cepat.', 'Redo log size; larger = faster writes.'),
  T('max_allowed_packet', 'size', true, MB, GB, 'Paket maksimum', 'Max allowed packet', 'Ukuran maksimum satu perintah/baris (penting untuk impor besar).', 'Largest single statement/row (matters for big imports).'),
  T('table_open_cache', 'int', true, 400, 524288, 'Cache tabel terbuka', 'Table open cache', 'Jumlah tabel yang dijaga tetap terbuka.', 'Number of tables kept open.'),
  T('thread_cache_size', 'int', true, 0, 16384, 'Cache thread', 'Thread cache size', 'Thread koneksi yang dipakai ulang.', 'Reusable connection threads.'),
  T('tmp_table_size', 'size', true, MB, 64 * GB, 'Ukuran tabel sementara', 'Temporary table size', 'Batas tabel sementara di memori.', 'Limit for in-memory temporary tables.'),
  T('max_heap_table_size', 'size', true, 16384, 64 * GB, 'Ukuran tabel MEMORY', 'Max heap table size', 'Batas ukuran tabel MEMORY.', 'Limit for MEMORY tables.'),
  T('wait_timeout', 'int', true, 10, 31536000, 'Batas waktu koneksi diam (detik)', 'Idle timeout (seconds)', 'Koneksi diam lebih lama dari ini akan ditutup.', 'Idle connections older than this are closed.'),
  T('interactive_timeout', 'int', true, 10, 31536000, 'Batas waktu sesi interaktif (detik)', 'Interactive timeout (seconds)', 'Sama seperti di atas untuk klien interaktif.', 'Same as above for interactive clients.'),
  T('slow_query_log', 'bool', true, undefined, undefined, 'Catat query lambat', 'Slow query log', 'Catat query yang lebih lama dari batas ke log.', 'Log queries slower than the threshold.'),
  T('long_query_time', 'float', true, 0, 3600, 'Batas query lambat (detik)', 'Slow query threshold (s)', 'Query lebih lama dari ini dianggap lambat.', 'Queries slower than this are logged.'),
];
export const PG_TUNABLES: Tunable[] = [
  T('max_connections', 'int', false, 10, 5000, 'Koneksi maksimum', 'Max connections', 'Jumlah koneksi bersamaan (perlu restart).', 'Simultaneous connections (needs restart).'),
  T('shared_buffers', 'size', false, 128 * 1024, 512 * GB, 'Shared buffers', 'Shared buffers', 'Cache bersama, umumnya 25% RAM (perlu restart).', 'Shared cache, usually 25% of RAM (needs restart).'),
  T('work_mem', 'size', true, 64 * 1024, 16 * GB, 'Work mem', 'Work mem', 'Memori per operasi sort/hash.', 'Memory per sort/hash operation.'),
  T('maintenance_work_mem', 'size', true, MB, 64 * GB, 'Maintenance work mem', 'Maintenance work mem', 'Memori untuk VACUUM dan CREATE INDEX.', 'Memory for VACUUM and CREATE INDEX.'),
  T('effective_cache_size', 'size', true, 8 * 1024, 1024 * GB, 'Effective cache size', 'Effective cache size', 'Perkiraan cache OS + PostgreSQL untuk perencana query.', 'Planner estimate of OS + PostgreSQL cache.'),
  T('log_min_duration_statement', 'int', true, -1, 86_400_000, 'Catat query lambat (ms)', 'Log slow statements (ms)', '-1 = nonaktif, 0 = semua query.', '-1 = off, 0 = all statements.'),
  T('idle_in_transaction_session_timeout', 'int', true, 0, 86_400_000, 'Batas transaksi diam (ms)', 'Idle-in-transaction timeout (ms)', '0 = nonaktif.', '0 = off.'),
];
const TUNABLES: Record<DbEngine, Tunable[]> = { mysql: MYSQL_TUNABLES, postgresql: PG_TUNABLES };

type Values = Record<string, number | boolean>;
export interface Preset {
  key: string;
  label: Msg;
  ram: string;
  mysql: Values;
  postgresql: Values;
}
export const PRESETS: Preset[] = [
  {
    key: 'small', ram: '≤ 2 GB', label: { id: 'Kecil (VPS 1–2 GB)', en: 'Small (1–2 GB VPS)' },
    mysql: { max_connections: 100, innodb_buffer_pool_size: 256 * MB, innodb_log_file_size: 64 * MB, tmp_table_size: 32 * MB, max_heap_table_size: 32 * MB, table_open_cache: 2000, thread_cache_size: 16 },
    postgresql: { max_connections: 100, shared_buffers: 256 * MB, work_mem: 4 * MB, maintenance_work_mem: 64 * MB, effective_cache_size: 768 * MB },
  },
  {
    key: 'medium', ram: '4 GB', label: { id: 'Sedang (4 GB)', en: 'Medium (4 GB)' },
    mysql: { max_connections: 200, innodb_buffer_pool_size: GB, innodb_log_file_size: 256 * MB, tmp_table_size: 64 * MB, max_heap_table_size: 64 * MB, table_open_cache: 4000, thread_cache_size: 32 },
    postgresql: { max_connections: 150, shared_buffers: GB, work_mem: 8 * MB, maintenance_work_mem: 256 * MB, effective_cache_size: 3 * GB },
  },
  {
    key: 'large', ram: '8 GB', label: { id: 'Besar (8 GB)', en: 'Large (8 GB)' },
    mysql: { max_connections: 400, innodb_buffer_pool_size: 3 * GB, innodb_log_file_size: 512 * MB, tmp_table_size: 128 * MB, max_heap_table_size: 128 * MB, table_open_cache: 8000, thread_cache_size: 64 },
    postgresql: { max_connections: 250, shared_buffers: 2 * GB, work_mem: 16 * MB, maintenance_work_mem: 512 * MB, effective_cache_size: 6 * GB },
  },
  {
    key: 'xlarge', ram: '≥ 16 GB', label: { id: 'Sangat besar (16 GB+)', en: 'Extra large (16 GB+)' },
    mysql: { max_connections: 800, innodb_buffer_pool_size: 8 * GB, innodb_log_file_size: GB, tmp_table_size: 256 * MB, max_heap_table_size: 256 * MB, table_open_cache: 16000, thread_cache_size: 128 },
    postgresql: { max_connections: 400, shared_buffers: 4 * GB, work_mem: 32 * MB, maintenance_work_mem: GB, effective_cache_size: 12 * GB },
  },
];

export interface TuningState {
  preset: string;
  values: Values;
}
registerSettingDefaults<Record<DbEngine, TuningState>>('databases_tuning', {
  mysql: { preset: 'small', values: { ...PRESETS[0].mysql } },
  postgresql: { preset: 'small', values: { ...PRESETS[0].postgresql } },
});
export const getTuning = () => getSetting<Record<DbEngine, TuningState>>('databases_tuning');

/** Validate + normalise user supplied values (sizes accept 512M, 2G, plain bytes). */
export function normalizeValues(engine: DbEngine, input: Record<string, unknown>): Values {
  const out: Values = {};
  const defs = new Map(TUNABLES[engine].map((t) => [t.key, t]));
  const fields: Record<string, string> = {};
  for (const [k, raw] of Object.entries(input)) {
    const t = defs.get(k);
    if (!t) {
      fields[k] = 'Pengaturan tidak dikenal. / Unknown setting.';
      continue;
    }
    let v: number | boolean | null;
    if (t.type === 'bool') v = raw === true || raw === 1 || raw === '1' || raw === 'true' ? true : raw === false || raw === 0 || raw === '0' || raw === 'false' ? false : null;
    else if (t.type === 'size') v = typeof raw === 'number' ? Math.floor(raw) : parseSize(String(raw));
    else {
      const n = Number(raw);
      v = raw === '' || raw === null || !Number.isFinite(n) ? null : t.type === 'int' ? Math.trunc(n) : n;
    }
    if (v === null) fields[k] = 'Nilai tidak valid. / Invalid value.';
    else if (typeof v === 'number' && ((t.min !== undefined && v < t.min) || (t.max !== undefined && v > t.max))) fields[k] = `Di luar rentang yang diizinkan. / Out of the allowed range.`;
    else out[k] = v;
  }
  if (Object.keys(fields).length) throw httpError.badRequest({ id: 'Beberapa pengaturan tidak valid.', en: 'Some settings are invalid.' }, { fields });
  return out;
}

const mysqlValue = (t: Tunable, v: number | boolean) => (t.type === 'bool' ? (v ? 1 : 0) : v);
const pgValue = (t: Tunable, v: number | boolean) => (t.type === 'size' ? `${Math.max(1, Math.floor(Number(v) / 1024))}kB` : t.type === 'bool' ? (v ? 'on' : 'off') : String(v));

export function renderMysqlConf(values: Values): string {
  const lines = ['# Managed by Krevia Panel - do not edit, this file is regenerated.', '[mysqld]', `bind-address = ${getPolicy().allow_remote ? '0.0.0.0' : '127.0.0.1'}`];
  for (const t of MYSQL_TUNABLES) if (t.key in values) lines.push(`${t.key} = ${mysqlValue(t, values[t.key])}`);
  return lines.join('\n') + '\n';
}
export function renderPgConf(values: Values): string {
  const lines = ['# Managed by Krevia Panel - do not edit, this file is regenerated.', `listen_addresses = '${getPolicy().allow_remote ? '*' : 'localhost'}'`];
  for (const t of PG_TUNABLES) if (t.key in values) lines.push(`${t.key} = '${pgValue(t, values[t.key])}'`);
  return lines.join('\n') + '\n';
}

export interface ApplyResult {
  applied: string[];
  restart_required: boolean;
  restart_keys: string[];
}

/** Write + validate + apply the managed config for one engine. */
export async function applyTuning(engine: DbEngine, values: Values): Promise<ApplyResult> {
  const defs = TUNABLES[engine];
  const file = engine === 'mysql' ? MYSQL_CNF : pgConfFile();
  const content = engine === 'mysql' ? renderMysqlConf(values) : renderPgConf(values);
  const previous = await sys.readFile(file);
  const restore = async () => {
    if (previous === null) await sys.remove(file).catch(() => {});
    else await sys.writeFile(file, previous, { mode: 0o644 });
  };
  const bindChanged = previous !== null && previous.split('\n').find((l) => /^(bind-address|listen_addresses)/.test(l)) !== content.split('\n').find((l) => /^(bind-address|listen_addresses)/.test(l));

  if (engine === 'mysql') {
    const cand = '/var/lib/krevia/tmp/mariadb-candidate.cnf';
    await sys.writeFile(cand, content, { mode: 0o600, mkdir: true });
    try {
      const r = await sys.exec('mariadbd', [`--defaults-file=${sys.path(cand)}`, '--verbose', '--help'], { allowFail: true, timeoutMs: 30_000 });
      if (r.code !== 0) throw httpError.badRequest({ id: 'MariaDB menolak konfigurasi ini. Periksa kembali nilainya.', en: 'MariaDB rejected this configuration. Check the values.' }, { output: (r.stderr || r.stdout).slice(0, 400) });
    } finally {
      await sys.remove(cand).catch(() => {});
    }
    await sys.writeFile(file, content, { mode: 0o644, mkdir: true });
    try {
      for (const t of defs) if (t.dynamic && t.key in values) await mysqlAdmin.run(`SET GLOBAL ${t.key} = ${Number(mysqlValue(t, values[t.key]))}`);
    } catch (e) {
      await restore();
      throw dbError(e);
    }
  } else {
    await sys.writeFile(file, content, { mode: 0o644, owner: 'postgres', mkdir: true });
    try {
      await pgAdmin.run('SELECT pg_reload_conf();');
      const bad = await pgAdmin.query(`SELECT count(*) AS n FROM pg_file_settings WHERE sourcefile = ${pgStr(file)} AND error IS NOT NULL AND error <> 'setting could not be applied'`, { simulate: () => [{ n: '0' }] });
      if (Number(bad[0]?.n ?? 0) > 0) throw httpError.badRequest({ id: 'PostgreSQL menolak konfigurasi ini. Periksa kembali nilainya.', en: 'PostgreSQL rejected this configuration. Check the values.' });
    } catch (e) {
      await restore();
      await pgAdmin.run('SELECT pg_reload_conf();').catch(() => {});
      throw e instanceof Error && 'status' in e ? e : dbError(e);
    }
  }
  const restartKeys = defs.filter((t) => !t.dynamic && t.key in values).map((t) => t.key);
  return { applied: Object.keys(values), restart_required: restartKeys.length > 0 || bindChanged, restart_keys: restartKeys };
}

export const saveTuning = (engine: DbEngine, state: TuningState) => setSetting('databases_tuning', { ...getTuning(), [engine]: state });

// ---------------------------------------------------------------------------------------------
// Health
// ---------------------------------------------------------------------------------------------

export interface Health {
  engine: DbEngine;
  running: boolean;
  version: string | null;
  uptime_s: number | null;
  connections: number | null;
  max_connections: number | null;
  slow_queries: number | null;
  queries_total: number | null;
  size_bytes: number | null;
  databases: number | null;
  error?: string;
}

const BOOT = Date.now();
const wave = (min: number, max: number, period: number) => Math.round(min + ((Math.sin(Date.now() / period) + 1) / 2) * (max - min));

export async function health(engine: DbEngine, tracked: { databases: number; size: number }): Promise<Health> {
  const base: Health = { engine, running: false, version: null, uptime_s: null, connections: null, max_connections: null, slow_queries: null, queries_total: null, size_bytes: tracked.size, databases: tracked.databases };
  try {
    if (engine === 'mysql') {
      const status = await mysqlAdmin.query(
        "SHOW GLOBAL STATUS WHERE Variable_name IN ('Uptime','Threads_connected','Slow_queries','Questions')",
        { simulate: () => [{ Variable_name: 'Uptime', Value: String(6 * 86400 + Math.floor((Date.now() - BOOT) / 1000)) }, { Variable_name: 'Threads_connected', Value: String(wave(4, 19, 90_000)) }, { Variable_name: 'Slow_queries', Value: '37' }, { Variable_name: 'Questions', Value: String(48_210_000 + Math.floor((Date.now() - BOOT) / 20)) }] },
      );
      const vars = await mysqlAdmin.query("SELECT @@version AS version, @@max_connections AS max_connections", { simulate: () => [{ version: '11.8.3-MariaDB-ubu2604', max_connections: String(getTuning().mysql.values.max_connections ?? 100) }] });
      const g = (k: string) => Number(status.find((r) => r.Variable_name === k)?.Value ?? 0);
      return { ...base, running: true, version: String(vars[0]?.version ?? ''), uptime_s: g('Uptime'), connections: g('Threads_connected'), max_connections: Number(vars[0]?.max_connections ?? 0), slow_queries: g('Slow_queries'), queries_total: g('Questions') };
    }
    const rows = await pgAdmin.query(
      "SELECT version() AS version, extract(epoch FROM now() - pg_postmaster_start_time())::bigint AS uptime, (SELECT count(*) FROM pg_stat_activity) AS connections, current_setting('max_connections') AS max_connections, (SELECT COALESCE(sum(xact_commit + xact_rollback), 0) FROM pg_stat_database) AS xacts",
      { simulate: () => [{ version: 'PostgreSQL 18.1 (Ubuntu 18.1-1)', uptime: String(6 * 86400 + Math.floor((Date.now() - BOOT) / 1000)), connections: String(wave(2, 11, 70_000)), max_connections: String(getTuning().postgresql.values.max_connections ?? 100), xacts: '9120450' }] },
    );
    const r = rows[0] ?? {};
    return { ...base, running: true, version: String(r.version ?? ''), uptime_s: Number(r.uptime ?? 0), connections: Number(r.connections ?? 0), max_connections: Number(r.max_connections ?? 0), queries_total: Number(r.xacts ?? 0), slow_queries: null };
  } catch (e: any) {
    return { ...base, error: String(e?.message ?? e) };
  }
}

// ---------------------------------------------------------------------------------------------
// Root / postgres password rotation (the panel itself keeps using the unix socket)
// ---------------------------------------------------------------------------------------------

export async function rotateAdminPassword(engine: DbEngine, password: string): Promise<void> {
  const hash = passwordHash(engine, password);
  if (engine === 'mysql') {
    await mysqlAdmin.run(`ALTER USER 'root'@'localhost' IDENTIFIED VIA unix_socket OR mysql_native_password USING ${myStr(hash)}`, { sensitive: true });
  } else {
    await pgAdmin.run(`ALTER ROLE ${pgId('postgres')} PASSWORD ${pgStr(hash)}`, { sensitive: true });
  }
}

/** Databases that exist on the server but are not tracked by the panel (read-only listing). */
export async function untrackedDatabases(engine: DbEngine, tracked: string[]): Promise<string[]> {
  if (sys.isSim) return [];
  const rows =
    engine === 'mysql'
      ? await mysqlAdmin.query('SHOW DATABASES')
      : await pgAdmin.query("SELECT datname AS \"Database\" FROM pg_database WHERE NOT datistemplate");
  const system = new Set(['information_schema', 'mysql', 'performance_schema', 'sys', 'postgres']);
  return rows.map((r) => String(r.Database ?? Object.values(r)[0])).filter((n) => !system.has(n) && !tracked.includes(n));
}
