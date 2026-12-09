import { useApi } from '@/lib/query';
import { t, type Msg } from '@/lib/i18n';

export type Engine = 'mysql' | 'postgresql';

export interface EngineMeta {
  engine: Engine;
  label: string;
  enabled: boolean;
  privileges: string[];
  charsets: Record<string, string[]> | null;
  host: string;
  port: number;
  remote_host: string;
  remote_port: number;
}

export interface DbMeta {
  prefix: string;
  max_name_length: number;
  limits: { max_databases: number; used: number };
  features: { databases: boolean; postgresql: boolean; remote_mysql: boolean; db_manager: boolean };
  engines: EngineMeta[];
  policy: { allow_remote: boolean; allow_any_host: boolean; max_remote_hosts: number; backup_keep: number; max_upload_mb: number; manager_max_rows: number };
  phpmyadmin_url: string | null;
}

export interface DbGrantRef { user_id: number; username: string; privileges: string[] }
export interface Database {
  id: number;
  engine: Engine;
  name: string;
  charset: string;
  collation: string | null;
  size_bytes: number;
  tables_count: number;
  size_updated_at: string | null;
  created_at: string;
  users: DbGrantRef[];
}
export interface Connection { host: string; port: number; remote_host: string; remote_port: number }
export interface DatabaseDetailData extends Database { connection: Connection }

export interface DbUser {
  id: number;
  engine: Engine;
  username: string;
  locked: boolean;
  password_changed_at: string | null;
  created_at: string;
  databases: { database_id: number; name: string; privileges: string[] }[];
}

export interface RemoteHost { id: number; engine: Engine; host: string; kind: string; note: string | null; created_at: string }
export interface RemoteResponse {
  items: RemoteHost[];
  allowed: boolean;
  allow_any_host: boolean;
  max_hosts: number;
  connection: { mysql: Connection; postgresql: Connection };
}

export interface Backup {
  id: number;
  database_id: number;
  engine: Engine;
  database: string;
  file_name: string;
  size_bytes: number;
  status: 'creating' | 'ready' | 'failed';
  kind: 'manual' | 'pre-restore';
  note: string | null;
  error: string | null;
  created_at: string;
}

export interface JobRef { job: { id: number } }

export const dbBase = (accountId: number | string) => `/api/accounts/${accountId}/databases`;

export const ENGINE_LABEL: Record<Engine, string> = { mysql: 'MariaDB', postgresql: 'PostgreSQL' };

/** Account database meta (prefix, limits, features, policy). Cached by the query layer. */
export function useDbMeta(accountId: number) {
  return useApi<DbMeta>(`${dbBase(accountId)}/meta`);
}

/** Engines the package allows, in display order. */
export function enabledEngines(meta?: DbMeta): Engine[] {
  if (!meta) return [];
  const list = meta.engines.filter((e) => e.enabled).map((e) => e.engine);
  return list;
}

/** Plain-language description for each privilege (Indonesian first). */
export const PRIVILEGE_HELP: Record<string, Msg> = {
  SELECT: { id: 'Membaca data', en: 'Read data' },
  INSERT: { id: 'Menambah data', en: 'Add data' },
  UPDATE: { id: 'Mengubah data', en: 'Change data' },
  DELETE: { id: 'Menghapus data', en: 'Delete data' },
  CREATE: { id: 'Membuat tabel', en: 'Create tables' },
  DROP: { id: 'Menghapus tabel', en: 'Drop tables' },
  ALTER: { id: 'Mengubah struktur tabel', en: 'Alter tables' },
  INDEX: { id: 'Mengelola indeks', en: 'Manage indexes' },
  REFERENCES: { id: 'Relasi antar tabel', en: 'Foreign keys' },
  TRIGGER: { id: 'Membuat trigger', en: 'Create triggers' },
  TRUNCATE: { id: 'Mengosongkan tabel', en: 'Empty tables' },
  TEMPORARY: { id: 'Tabel sementara', en: 'Temporary tables' },
  'CREATE TEMPORARY TABLES': { id: 'Tabel sementara', en: 'Temporary tables' },
  'CREATE VIEW': { id: 'Membuat view', en: 'Create views' },
  'SHOW VIEW': { id: 'Melihat view', en: 'Show views' },
  'CREATE ROUTINE': { id: 'Membuat prosedur', en: 'Create routines' },
  'ALTER ROUTINE': { id: 'Mengubah prosedur', en: 'Alter routines' },
  EXECUTE: { id: 'Menjalankan prosedur', en: 'Execute routines' },
  EVENT: { id: 'Menjadwalkan event', en: 'Scheduled events' },
  'LOCK TABLES': { id: 'Mengunci tabel', en: 'Lock tables' },
};

/** Common privilege bundles for quick selection. */
export function privilegePresets(engine: Engine, all: string[]): { key: string; label: string; privileges: string[] }[] {
  const pick = (names: string[]) => names.filter((n) => all.includes(n));
  const rw = engine === 'mysql' ? ['SELECT', 'INSERT', 'UPDATE', 'DELETE'] : ['SELECT', 'INSERT', 'UPDATE', 'DELETE'];
  return [
    { key: 'all', label: t('Semua hak akses', 'Full access'), privileges: ['ALL'] },
    { key: 'rw', label: t('Baca & tulis data', 'Read & write data'), privileges: pick(rw) },
    { key: 'ro', label: t('Hanya baca', 'Read only'), privileges: pick(['SELECT']) },
  ];
}

export function isAll(privs: string[], all: string[]) {
  return privs.includes('ALL') || (all.length > 0 && all.every((p) => privs.includes(p)));
}

/** Validate a name suffix client-side (mirrors the server rule). */
export function validateSuffix(suffix: string, meta: DbMeta | undefined, what: Msg): Msg | null {
  const max = meta ? meta.max_name_length - meta.prefix.length : 16;
  if (!suffix) return { id: 'Wajib diisi', en: 'Required' };
  if (!/^[a-z0-9][a-z0-9_]*$/.test(suffix)) {
    return { id: `Nama ${what.id} hanya boleh huruf kecil, angka dan garis bawah (_).`, en: `The ${what.en} name may only contain lowercase letters, digits and underscores (_).` };
  }
  if (suffix.length > max) return { id: `Maksimal ${max} karakter.`, en: `At most ${max} characters.` };
  return null;
}

export function stripPrefix(name: string, prefix: string) {
  return name.toLowerCase().startsWith(prefix.toLowerCase()) ? name.slice(prefix.length) : name;
}
