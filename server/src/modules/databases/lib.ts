/**
 * Pure helpers of the databases module: names, privileges, password verifiers, identifier quoting,
 * SQL statement splitting, remote-host parsing, CSV, a keyed async lock.
 */
import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import mysql from 'mysql2';
import pg from 'pg';
import { z } from 'zod';
import { httpError, type Msg } from '../../core/http.ts';
import { normalizeDomain } from '../../core/validators.ts';

export type DbEngine = 'mysql' | 'postgresql';
export const ENGINES = ['mysql', 'postgresql'] as const;
export const zEngine = z.enum(ENGINES, { message: 'Pilih mysql atau postgresql. / Choose mysql or postgresql.' });
export const defaultPort = (e: DbEngine) => (e === 'mysql' ? 3306 : 5432);
export const engineLabel = (e: DbEngine) => (e === 'mysql' ? 'MariaDB' : 'PostgreSQL');

/** Maximum length of a full database / user name (`<account>_<suffix>`). */
export const MAX_NAME = 32;

export const MYSQL_PRIVS = [
  'ALTER', 'ALTER ROUTINE', 'CREATE', 'CREATE ROUTINE', 'CREATE TEMPORARY TABLES', 'CREATE VIEW', 'DELETE', 'DROP',
  'EVENT', 'EXECUTE', 'INDEX', 'INSERT', 'LOCK TABLES', 'REFERENCES', 'SELECT', 'SHOW VIEW', 'TRIGGER', 'UPDATE',
] as const;
export const PG_PRIVS = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', 'CREATE', 'TEMPORARY'] as const;
export const PRIVILEGES: Record<DbEngine, readonly string[]> = { mysql: MYSQL_PRIVS, postgresql: PG_PRIVS };

export const CHARSETS: Record<string, string[]> = {
  utf8mb4: ['utf8mb4_unicode_ci', 'utf8mb4_general_ci', 'utf8mb4_unicode_520_ci', 'utf8mb4_bin'],
  latin1: ['latin1_swedish_ci', 'latin1_general_ci'],
  ascii: ['ascii_general_ci'],
};
export const DEFAULT_CHARSET = 'utf8mb4';
export const DEFAULT_COLLATION = 'utf8mb4_unicode_ci';

/** Resolve charset/collation for a new MySQL database (whitelisted). PostgreSQL is always UTF8. */
export function resolveCharset(engine: DbEngine, charset?: string | null, collation?: string | null): { charset: string; collation: string | null } {
  if (engine === 'postgresql') return { charset: 'UTF8', collation: null };
  const cs = (charset || DEFAULT_CHARSET).toLowerCase();
  const list = CHARSETS[cs];
  if (!list) throw httpError.badRequest({ id: 'Set karakter tidak didukung.', en: 'Unsupported character set.' });
  const co = (collation || list[0]).toLowerCase();
  if (!list.includes(co)) throw httpError.badRequest({ id: 'Kolasi tidak cocok dengan set karakter.', en: 'The collation does not match the character set.' });
  return { charset: cs, collation: co };
}

/** Normalise a privilege list: validates, de-duplicates, orders; a full list collapses to ["ALL"]. */
export function normalizePrivileges(engine: DbEngine, input: string[]): string[] {
  const valid = PRIVILEGES[engine];
  const wanted = new Set<string>();
  for (const raw of input) {
    const p = String(raw).trim().toUpperCase().replace(/\s+/g, ' ');
    if (p === 'ALL' || p === 'ALL PRIVILEGES') return ['ALL'];
    if (!valid.includes(p)) {
      throw httpError.badRequest({ id: `Hak akses "${raw}" tidak dikenal.`, en: `Unknown privilege "${raw}".` });
    }
    wanted.add(p);
  }
  if (!wanted.size) throw httpError.badRequest({ id: 'Pilih minimal satu hak akses.', en: 'Select at least one privilege.' });
  if (wanted.size === valid.length) return ['ALL'];
  return valid.filter((p) => wanted.has(p));
}

export const expandPrivileges = (engine: DbEngine, privs: string[]): string[] => (privs.includes('ALL') ? [...PRIVILEGES[engine]] : privs);

// ---------------------------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------------------------

/** Zod field for the part after `<account>_`. Accepts the full name too (prefix is stripped). */
export function nameField(prefixUser: string) {
  const prefix = `${prefixUser}_`;
  return z
    .string()
    .trim()
    .toLowerCase()
    .transform((v) => (v.startsWith(prefix) ? v.slice(prefix.length) : v))
    .pipe(
      z
        .string()
        .min(1, { message: 'Nama wajib diisi. / Name is required.' })
        .max(MAX_NAME - prefix.length, {
          message: `Nama terlalu panjang, maksimal ${MAX_NAME - prefix.length} karakter setelah "${prefix}". / Name too long, max ${MAX_NAME - prefix.length} characters after "${prefix}".`,
        })
        .regex(/^[a-z0-9][a-z0-9_]*$/, {
          message: 'Gunakan huruf kecil, angka, atau garis bawah (_), diawali huruf atau angka. / Use lowercase letters, digits or underscore, starting with a letter or digit.',
        }),
    );
}

export const fullName = (accountUsername: string, suffix: string) => `${accountUsername}_${suffix}`;
export const suffixOf = (accountUsername: string, full: string) => full.slice(accountUsername.length + 1);

/** Strict final guard before any name reaches a SQL statement. */
export function assertSafeName(name: string): string {
  if (!/^[a-z][a-z0-9]{2,15}_[a-z0-9][a-z0-9_]{0,30}$/.test(name) || name.length > MAX_NAME) throw new Error(`unsafe database identifier: ${name}`);
  return name;
}

/** Internal manager role/user that is strictly confined to one database. Contains `-` so customers can never create the same name. */
export const managerUserName = (databaseId: number) => `kpm-${databaseId}`;

// ---------------------------------------------------------------------------------------------
// Password verifiers (plain passwords are never stored)
// ---------------------------------------------------------------------------------------------

const sha1 = (b: string | Buffer) => createHash('sha1').update(b).digest();
/** MariaDB/MySQL mysql_native_password hash: `*` + HEX(SHA1(SHA1(password))). */
export function mysqlNativeHash(password: string): string {
  return `*${sha1(sha1(password)).toString('hex').toUpperCase()}`;
}
/** PostgreSQL SCRAM-SHA-256 verifier accepted by `CREATE ROLE … PASSWORD '<verifier>'`. */
export function scramVerifier(password: string): string {
  const salt = randomBytes(16);
  const iterations = 4096;
  const salted = pbkdf2Sync(Buffer.from(password.normalize('NFKC')), salt, iterations, 32, 'sha256');
  const hmac = (key: Buffer, msg: string) => createHmac('sha256', key).update(msg).digest();
  const storedKey = createHash('sha256').update(hmac(salted, 'Client Key')).digest();
  const serverKey = hmac(salted, 'Server Key');
  return `SCRAM-SHA-256$${iterations}:${salt.toString('base64')}$${storedKey.toString('base64')}:${serverKey.toString('base64')}`;
}
export const passwordHash = (engine: DbEngine, password: string) => (engine === 'mysql' ? mysqlNativeHash(password) : scramVerifier(password));
export const isValidHash = (engine: DbEngine, h: string) => (engine === 'mysql' ? /^\*[0-9A-F]{40}$/.test(h) : /^SCRAM-SHA-256\$\d+:[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/.test(h));
/** Deterministic secret for the internal manager login (derived from the panel secret, never stored). */
export const derivedPassword = (secret: string, purpose: string) => createHmac('sha256', secret).update(purpose).digest('base64url').slice(0, 40);

// ---------------------------------------------------------------------------------------------
// Quoting
// ---------------------------------------------------------------------------------------------

function noNul(s: string): string {
  if (s.includes('\0')) throw new Error('NUL byte in SQL literal');
  return s;
}
export const myId = (s: string) => mysql.escapeId(noNul(s));
export const myStr = (s: string) => mysql.escape(noNul(s));
/** Database name as used in a GRANT ... ON `db`.* statement: `_` and `%` are wildcards there and must be escaped. */
export const myGrantDb = (s: string) => `\`${noNul(s).replace(/`/g, '``').replace(/([_%\\])/g, '\\$1')}\``;
export const pgId = (s: string) => pg.escapeIdentifier(noNul(s));
export const pgStr = (s: string) => pg.escapeLiteral(noNul(s));
export const quoteId = (engine: DbEngine, s: string) => (engine === 'mysql' ? myId(s) : pgId(s));

// ---------------------------------------------------------------------------------------------
// SQL splitting (quotes, comments, PostgreSQL dollar quoting)
// ---------------------------------------------------------------------------------------------

function scanQuoted(sql: string, i: number, q: string, backslash: boolean): number {
  let j = i + 1;
  while (j < sql.length) {
    const c = sql[j];
    if (backslash && c === '\\') j += 2;
    else if (c === q) {
      if (sql[j + 1] === q) j += 2;
      else return j + 1;
    } else j++;
  }
  return sql.length;
}

/** Split a script into statements on `;` outside quotes/comments. Empty and comment-only statements are dropped. */
export function splitSql(sql: string, dialect: 'mysql' | 'postgresql' | 'sqlite'): string[] {
  const out: string[] = [];
  const bs = dialect === 'mysql';
  let cur = '';
  let code = false;
  const flush = () => {
    if (code && cur.trim()) out.push(cur.trim());
    cur = '';
    code = false;
  };
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const c = sql[i];
    const d = sql[i + 1];
    let end = -1;
    let isCode = true;
    if (c === "'" || c === '`') end = scanQuoted(sql, i, c, bs);
    else if (c === '"') end = scanQuoted(sql, i, '"', bs);
    else if ((c === '-' && d === '-') || (c === '#' && dialect === 'mysql')) {
      end = sql.indexOf('\n', i);
      end = end < 0 ? n : end;
      isCode = false;
    } else if (c === '/' && d === '*') {
      end = sql.indexOf('*/', i + 2);
      end = end < 0 ? n : end + 2;
      isCode = sql[i + 2] === '!'; // MySQL conditional comments are executable
    } else if (c === '$' && dialect === 'postgresql') {
      const m = /^\$[A-Za-z_][A-Za-z0-9_]*\$|^\$\$/.exec(sql.slice(i, i + 64));
      if (m) {
        const close = sql.indexOf(m[0], i + m[0].length);
        end = close < 0 ? n : close + m[0].length;
      }
    } else if (c === ';') {
      flush();
      i++;
      continue;
    }
    if (end > 0) {
      cur += sql.slice(i, end);
      if (isCode) code = true;
      i = end;
      continue;
    }
    cur += c;
    if (!/\s/.test(c)) code = true;
    i++;
  }
  flush();
  return out;
}

// ---------------------------------------------------------------------------------------------
// Remote access hosts
// ---------------------------------------------------------------------------------------------

export interface HostSpec {
  raw: string;
  kind: 'any' | 'ip' | 'cidr' | 'wildcard' | 'hostname';
  /** value for the MySQL `'user'@'<host>'` part */
  mysql: string;
  /** pg_hba.conf address column (CIDR or hostname) */
  pg: string;
}

const ipv4ToInt = (ip: string) => ip.split('.').reduce((a, b) => (a << 8) + Number(b), 0) >>> 0;
const intToIpv4 = (n: number) => [24, 16, 8, 0].map((s) => (n >>> s) & 255).join('.');

export function parseRemoteHost(input: string, opts: { allowAny: boolean }): HostSpec {
  const bad = (id: string, en: string) => httpError.badRequest({ id, en });
  const raw = String(input ?? '').trim().toLowerCase();
  if (!raw || raw.length > 120) throw bad('Alamat host tidak valid.', 'Invalid host address.');
  if (['localhost', '127.0.0.1', '::1'].includes(raw)) throw bad('Akses dari localhost sudah otomatis aktif.', 'Access from localhost is always enabled.');
  if (raw === '%') {
    if (!opts.allowAny) throw bad('Akses dari semua alamat (%) tidak diizinkan oleh kebijakan server. Gunakan alamat IP tertentu.', 'Access from any address (%) is disabled by server policy. Use a specific IP address.');
    return { raw, kind: 'any', mysql: '%', pg: '0.0.0.0/0' };
  }
  if (isIP(raw) === 4) return { raw, kind: 'ip', mysql: raw, pg: `${raw}/32` };
  if (isIP(raw) === 6) return { raw, kind: 'ip', mysql: raw, pg: `${raw}/128` };
  const cidr = /^(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})$/.exec(raw);
  if (cidr) {
    const bits = Number(cidr[2]);
    if (isIP(cidr[1]) !== 4 || bits > 32 || bits < 8) throw bad('CIDR tidak valid (gunakan /8 sampai /32).', 'Invalid CIDR (use /8 to /32).');
    if (bits < 16 && !opts.allowAny) throw bad('Rentang IP terlalu luas. Gunakan minimal /16.', 'The IP range is too wide. Use /16 or narrower.');
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    const base = (ipv4ToInt(cidr[1]) & mask) >>> 0;
    return { raw: `${intToIpv4(base)}/${bits}`, kind: 'cidr', mysql: `${intToIpv4(base)}/${intToIpv4(mask)}`, pg: `${intToIpv4(base)}/${bits}` };
  }
  if (/^[0-9.%]+$/.test(raw) && raw.includes('%')) {
    const m = /^((?:\d{1,3}\.){1,3})%$/.exec(raw);
    if (!m || m[1].split('.').filter(Boolean).some((o) => Number(o) > 255)) throw bad('Pola host tidak valid. Contoh yang benar: 192.168.%', 'Invalid host pattern. A valid example: 192.168.%');
    const octets = m[1].split('.').filter(Boolean);
    if (octets.length < 2 && !opts.allowAny) throw bad('Pola host terlalu luas. Gunakan minimal dua oktet, misalnya 192.168.%', 'Host pattern is too wide. Use at least two octets, e.g. 192.168.%');
    const base = [...octets, '0', '0', '0', '0'].slice(0, 4).join('.');
    return { raw, kind: 'wildcard', mysql: raw, pg: `${base}/${octets.length * 8}` };
  }
  const host = normalizeDomain(raw);
  if (host && host.includes('.')) return { raw: host, kind: 'hostname', mysql: host, pg: host };
  throw bad('Alamat host tidak valid. Gunakan IP, CIDR (192.168.1.0/24), pola (192.168.%) atau nama host.', 'Invalid host. Use an IP, CIDR (192.168.1.0/24), a pattern (192.168.%) or a hostname.');
}

// ---------------------------------------------------------------------------------------------
// Misc
// ---------------------------------------------------------------------------------------------

const locks = new Map<string, Promise<unknown>>();
/** Serialise async work per key (limit checks + provisioning must not interleave). */
export async function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(key) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  const tail = next.then(() => undefined, () => undefined);
  locks.set(key, tail);
  try {
    return await next;
  } finally {
    if (locks.get(key) === tail) locks.delete(key);
  }
}

export function csvCell(v: unknown): string {
  if (v === null || v === undefined) return '';
  const s = typeof v === 'string' ? v : typeof v === 'object' ? JSON.stringify(v) : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export const csvRow = (cells: unknown[]) => cells.map(csvCell).join(',') + '\r\n';

/** Minimal RFC 4180 parser (used for `psql --csv` output). Returns objects keyed by header. */
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else q = false;
      } else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      cell = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
    } else cell += c;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  const [head, ...rest] = rows;
  if (!head) return [];
  return rest.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
}

/** Parse "128M", "1G", "512k", plain numbers → bytes. Returns null when invalid. */
export function parseSize(input: string | number): number | null {
  const m = /^(\d+(?:\.\d+)?)\s*([kmgt]?)b?$/i.exec(String(input).trim());
  if (!m) return null;
  const mult = { '': 1, k: 1024, m: 1024 ** 2, g: 1024 ** 3, t: 1024 ** 4 }[m[2].toLowerCase() as '' | 'k' | 'm' | 'g' | 't'];
  return Math.floor(Number(m[1]) * mult);
}

export const msgText = (m: Msg, lang: 'id' | 'en' = 'id') => (typeof m === 'string' ? m : m[lang]);
