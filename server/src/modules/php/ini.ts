/**
 * php.ini directive allow-list (customer INI editor + server-wide defaults) and PHP-FPM pool settings.
 * Everything here is pure: validation, normalisation and rendering — no I/O.
 */
import type { Bi } from './catalog.ts';

export type IniKind = 'size' | 'int' | 'bool' | 'enum' | 'timezone';

export interface IniDef {
  key: string;
  group: 'basic' | 'advanced';
  kind: IniKind;
  label: Bi;
  description: Bi;
  /** stock PHP default (string form) */
  php_default: string;
  /** size: bytes, int: number */
  min?: number;
  max?: number;
  /** wider ceiling for server-wide defaults (staff) */
  serverMax?: number;
  unit?: string;
  options?: { value: string; label: string }[];
  /** admin = php_admin_value (scripts cannot override with ini_set), user = php_value */
  lock: 'admin' | 'user';
  /** only staff may set it (server-wide defaults) */
  staff?: boolean;
}

const K = 1024;
const M = K * K;
const G = M * K;

const tzList = (() => {
  try {
    const list = (Intl as any).supportedValuesOf('timeZone') as string[];
    return new Set([...list, 'UTC']);
  } catch {
    return new Set(['UTC', 'Asia/Jakarta', 'Asia/Makassar', 'Asia/Jayapura', 'Asia/Singapore', 'Asia/Kuala_Lumpur', 'Asia/Tokyo', 'Europe/London', 'America/New_York']);
  }
})();

export const INI_DEFS: IniDef[] = [
  // ---- basic -------------------------------------------------------------------------------
  { key: 'memory_limit', group: 'basic', kind: 'size', lock: 'admin', php_default: '128M', min: 16 * M, max: 2 * G, serverMax: 8 * G,
    label: { id: 'Batas memori (memory_limit)', en: 'Memory limit (memory_limit)' },
    description: { id: 'Memori maksimum yang boleh dipakai satu proses PHP. Dibatasi oleh memori paket hosting Anda.', en: 'Maximum memory a single PHP process may use. Capped by your hosting package memory.' } },
  { key: 'upload_max_filesize', group: 'basic', kind: 'size', lock: 'admin', php_default: '2M', min: 1 * M, max: 2 * G, serverMax: 4 * G,
    label: { id: 'Ukuran unggahan maksimum (upload_max_filesize)', en: 'Max upload size (upload_max_filesize)' },
    description: { id: 'Ukuran maksimum satu berkas yang diunggah lewat PHP. Harus lebih kecil atau sama dengan post_max_size.', en: 'Maximum size of a single uploaded file. Must be less than or equal to post_max_size.' } },
  { key: 'post_max_size', group: 'basic', kind: 'size', lock: 'admin', php_default: '8M', min: 1 * M, max: 2 * G, serverMax: 4 * G,
    label: { id: 'Ukuran POST maksimum (post_max_size)', en: 'Max POST size (post_max_size)' },
    description: { id: 'Ukuran maksimum seluruh data formulir (termasuk berkas yang diunggah).', en: 'Maximum size of the whole form submission (including uploaded files).' } },
  { key: 'max_execution_time', group: 'basic', kind: 'int', lock: 'admin', php_default: '30', min: 1, max: 600, serverMax: 3600, unit: 's',
    label: { id: 'Waktu eksekusi maksimum (max_execution_time)', en: 'Max execution time (max_execution_time)' },
    description: { id: 'Lama maksimum (detik) sebuah skrip boleh berjalan sebelum dihentikan.', en: 'Maximum seconds a script may run before it is stopped.' } },
  { key: 'max_input_time', group: 'basic', kind: 'int', lock: 'admin', php_default: '-1', min: -1, max: 600, serverMax: 3600, unit: 's',
    label: { id: 'Waktu membaca input (max_input_time)', en: 'Max input time (max_input_time)' },
    description: { id: 'Lama maksimum (detik) PHP membaca data masukan. -1 mengikuti max_execution_time.', en: 'Maximum seconds PHP may spend parsing input. -1 follows max_execution_time.' } },
  { key: 'max_input_vars', group: 'basic', kind: 'int', lock: 'admin', php_default: '1000', min: 100, max: 100_000, serverMax: 200_000,
    label: { id: 'Jumlah variabel input maksimum (max_input_vars)', en: 'Max input variables (max_input_vars)' },
    description: { id: 'Jumlah maksimum variabel formulir yang diterima. Naikkan untuk menu WordPress besar atau formulir panjang.', en: 'Maximum number of form variables accepted. Raise it for large WordPress menus or long forms.' } },
  { key: 'display_errors', group: 'basic', kind: 'bool', lock: 'user', php_default: 'off',
    label: { id: 'Tampilkan pesan error (display_errors)', en: 'Display errors (display_errors)' },
    description: { id: 'Tampilkan error PHP di halaman. Matikan di situs produksi; error tetap dicatat di log.', en: 'Print PHP errors on the page. Keep it off in production; errors are still logged.' } },
  { key: 'error_reporting', group: 'basic', kind: 'enum', lock: 'user', php_default: '32767',
    options: [
      { value: '32767', label: 'E_ALL' },
      { value: '22527', label: 'E_ALL & ~E_DEPRECATED & ~E_STRICT' },
      { value: '24567', label: 'E_ALL & ~E_NOTICE & ~E_DEPRECATED' },
      { value: '7', label: 'E_ERROR | E_WARNING | E_PARSE' },
    ],
    label: { id: 'Tingkat pelaporan error (error_reporting)', en: 'Error reporting level (error_reporting)' },
    description: { id: 'Jenis error yang dilaporkan.', en: 'Which kinds of errors are reported.' } },
  { key: 'date.timezone', group: 'basic', kind: 'timezone', lock: 'user', php_default: 'UTC',
    label: { id: 'Zona waktu (date.timezone)', en: 'Timezone (date.timezone)' },
    description: { id: 'Zona waktu bawaan untuk fungsi tanggal PHP, misalnya Asia/Jakarta.', en: 'Default timezone for PHP date functions, e.g. Asia/Jakarta.' } },
  { key: 'file_uploads', group: 'basic', kind: 'bool', lock: 'admin', php_default: 'on',
    label: { id: 'Izinkan unggah berkas (file_uploads)', en: 'Allow file uploads (file_uploads)' },
    description: { id: 'Mengizinkan atau melarang unggah berkas lewat HTTP.', en: 'Enable or disable HTTP file uploads.' } },
  { key: 'allow_url_fopen', group: 'basic', kind: 'bool', lock: 'admin', php_default: 'on',
    label: { id: 'Buka URL sebagai berkas (allow_url_fopen)', en: 'Open URLs as files (allow_url_fopen)' },
    description: { id: 'Izinkan fopen/file_get_contents membuka alamat http(s). Matikan jika tidak diperlukan agar lebih aman.', en: 'Allow fopen/file_get_contents to open http(s) URLs. Turn it off if unused for extra safety.' } },
  // ---- advanced ----------------------------------------------------------------------------
  { key: 'short_open_tag', group: 'advanced', kind: 'bool', lock: 'admin', php_default: 'off',
    label: { id: 'Tag pendek <? (short_open_tag)', en: 'Short open tag <? (short_open_tag)' },
    description: { id: 'Izinkan <? sebagai pembuka PHP. Hanya untuk aplikasi lama.', en: 'Allow <? as a PHP opening tag. Legacy applications only.' } },
  { key: 'max_file_uploads', group: 'advanced', kind: 'int', lock: 'admin', php_default: '20', min: 1, max: 1000,
    label: { id: 'Jumlah berkas per unggahan (max_file_uploads)', en: 'Files per upload (max_file_uploads)' },
    description: { id: 'Jumlah berkas maksimum dalam satu permintaan unggah.', en: 'Maximum number of files in a single upload request.' } },
  { key: 'default_socket_timeout', group: 'advanced', kind: 'int', lock: 'user', php_default: '60', min: 1, max: 600, unit: 's',
    label: { id: 'Timeout koneksi (default_socket_timeout)', en: 'Socket timeout (default_socket_timeout)' },
    description: { id: 'Batas waktu (detik) membaca dari koneksi jaringan.', en: 'Seconds to wait when reading from a network socket.' } },
  { key: 'zlib.output_compression', group: 'advanced', kind: 'bool', lock: 'user', php_default: 'off',
    label: { id: 'Kompresi output (zlib.output_compression)', en: 'Output compression (zlib.output_compression)' },
    description: { id: 'Kompres output PHP dengan gzip.', en: 'Gzip-compress PHP output.' } },
  { key: 'output_buffering', group: 'advanced', kind: 'enum', lock: 'admin', php_default: '0',
    options: [{ value: '0', label: 'Off' }, { value: '4096', label: '4096' }, { value: '8192', label: '8192' }, { value: '16384', label: '16384' }, { value: '32768', label: '32768' }],
    label: { id: 'Output buffering (output_buffering)', en: 'Output buffering (output_buffering)' },
    description: { id: 'Ukuran buffer output dalam byte. Off = tanpa buffer.', en: 'Output buffer size in bytes. Off = no buffering.' } },
  { key: 'default_charset', group: 'advanced', kind: 'enum', lock: 'user', php_default: 'UTF-8',
    options: [{ value: 'UTF-8', label: 'UTF-8' }, { value: 'ISO-8859-1', label: 'ISO-8859-1' }, { value: 'Windows-1252', label: 'Windows-1252' }],
    label: { id: 'Set karakter bawaan (default_charset)', en: 'Default charset (default_charset)' },
    description: { id: 'Set karakter bawaan pada header Content-Type.', en: 'Default charset used in the Content-Type header.' } },
  { key: 'session.gc_maxlifetime', group: 'advanced', kind: 'int', lock: 'user', php_default: '1440', min: 60, max: 2_592_000, unit: 's',
    label: { id: 'Masa hidup sesi (session.gc_maxlifetime)', en: 'Session lifetime (session.gc_maxlifetime)' },
    description: { id: 'Detik sebelum data sesi yang tidak aktif dianggap kedaluwarsa.', en: 'Seconds before inactive session data is considered garbage.' } },
  { key: 'session.cookie_lifetime', group: 'advanced', kind: 'int', lock: 'user', php_default: '0', min: 0, max: 31_536_000, unit: 's',
    label: { id: 'Masa hidup cookie sesi (session.cookie_lifetime)', en: 'Session cookie lifetime (session.cookie_lifetime)' },
    description: { id: 'Detik cookie sesi berlaku. 0 = sampai browser ditutup.', en: 'Seconds the session cookie lives. 0 = until the browser closes.' } },
  { key: 'session.use_strict_mode', group: 'advanced', kind: 'bool', lock: 'user', php_default: 'off',
    label: { id: 'Mode sesi ketat (session.use_strict_mode)', en: 'Strict session mode (session.use_strict_mode)' },
    description: { id: 'Tolak ID sesi yang tidak dibuat oleh server (lebih aman).', en: 'Reject session IDs not created by the server (safer).' } },
  { key: 'session.cookie_samesite', group: 'advanced', kind: 'enum', lock: 'user', php_default: '',
    options: [{ value: 'Lax', label: 'Lax' }, { value: 'Strict', label: 'Strict' }, { value: 'None', label: 'None' }],
    label: { id: 'SameSite cookie sesi (session.cookie_samesite)', en: 'Session cookie SameSite (session.cookie_samesite)' },
    description: { id: 'Atribut SameSite untuk cookie sesi.', en: 'SameSite attribute of the session cookie.' } },
  { key: 'realpath_cache_size', group: 'advanced', kind: 'size', lock: 'admin', php_default: '4096K', min: 16 * K, max: 16 * M,
    label: { id: 'Cache path (realpath_cache_size)', en: 'Realpath cache (realpath_cache_size)' },
    description: { id: 'Ukuran cache path berkas. Naikkan untuk aplikasi dengan banyak berkas (Laravel, Magento).', en: 'File path cache size. Raise it for file-heavy applications (Laravel, Magento).' } },
  { key: 'realpath_cache_ttl', group: 'advanced', kind: 'int', lock: 'admin', php_default: '120', min: 0, max: 86_400, unit: 's',
    label: { id: 'Umur cache path (realpath_cache_ttl)', en: 'Realpath cache TTL (realpath_cache_ttl)' },
    description: { id: 'Detik cache path disimpan.', en: 'Seconds the path cache is kept.' } },
  { key: 'opcache.enable', group: 'advanced', kind: 'bool', lock: 'admin', php_default: 'on',
    label: { id: 'Aktifkan OPcache (opcache.enable)', en: 'Enable OPcache (opcache.enable)' },
    description: { id: 'Cache bytecode PHP. Matikan hanya saat debugging.', en: 'PHP bytecode cache. Turn it off only while debugging.' } },
  { key: 'opcache.memory_consumption', group: 'advanced', kind: 'int', lock: 'admin', php_default: '128', min: 32, max: 1024, serverMax: 4096, unit: 'MB',
    label: { id: 'Memori OPcache (opcache.memory_consumption)', en: 'OPcache memory (opcache.memory_consumption)' },
    description: { id: 'Memori (MB) untuk menyimpan bytecode.', en: 'Memory (MB) used to store bytecode.' } },
  { key: 'opcache.max_accelerated_files', group: 'advanced', kind: 'int', lock: 'admin', php_default: '10000', min: 200, max: 1_000_000,
    label: { id: 'Berkas OPcache maksimum (opcache.max_accelerated_files)', en: 'OPcache max files (opcache.max_accelerated_files)' },
    description: { id: 'Jumlah maksimum skrip yang disimpan di cache.', en: 'Maximum number of scripts kept in the cache.' } },
  { key: 'opcache.revalidate_freq', group: 'advanced', kind: 'int', lock: 'admin', php_default: '2', min: 0, max: 3600, unit: 's',
    label: { id: 'Interval cek berkas (opcache.revalidate_freq)', en: 'File check interval (opcache.revalidate_freq)' },
    description: { id: 'Detik antar pengecekan perubahan berkas.', en: 'Seconds between file-change checks.' } },
  { key: 'opcache.validate_timestamps', group: 'advanced', kind: 'bool', lock: 'admin', php_default: 'on',
    label: { id: 'Cek perubahan berkas (opcache.validate_timestamps)', en: 'Check file changes (opcache.validate_timestamps)' },
    description: { id: 'Jika dimatikan, perubahan kode baru terbaca setelah PHP di-reload.', en: 'When off, code changes are only picked up after PHP is reloaded.' } },
  { key: 'pcre.backtrack_limit', group: 'advanced', kind: 'int', lock: 'user', php_default: '1000000', min: 1000, max: 100_000_000,
    label: { id: 'Batas backtrack regex (pcre.backtrack_limit)', en: 'Regex backtrack limit (pcre.backtrack_limit)' },
    description: { id: 'Batas backtracking ekspresi reguler PCRE.', en: 'PCRE regular-expression backtracking limit.' } },
  { key: 'pcre.jit', group: 'advanced', kind: 'bool', lock: 'user', php_default: 'on',
    label: { id: 'PCRE JIT (pcre.jit)', en: 'PCRE JIT (pcre.jit)' },
    description: { id: 'Kompilasi JIT untuk ekspresi reguler.', en: 'JIT compilation for regular expressions.' } },
  // ---- staff only (server-wide defaults) ----------------------------------------------------
  { key: 'expose_php', group: 'advanced', kind: 'bool', lock: 'admin', staff: true, php_default: 'on',
    label: { id: 'Tampilkan versi PHP di header (expose_php)', en: 'Expose PHP in headers (expose_php)' },
    description: { id: 'Menambahkan header X-Powered-By. Disarankan dimatikan.', en: 'Adds the X-Powered-By header. Recommended off.' } },
  { key: 'max_input_nesting_level', group: 'advanced', kind: 'int', lock: 'admin', staff: true, php_default: '64', min: 8, max: 256,
    label: { id: 'Kedalaman input (max_input_nesting_level)', en: 'Input nesting depth (max_input_nesting_level)' },
    description: { id: 'Kedalaman maksimum array pada variabel input.', en: 'Maximum array nesting depth of input variables.' } },
];

const DEF_BY_KEY = new Map(INI_DEFS.map((d) => [d.key, d]));

export function iniDef(key: string): IniDef | undefined {
  return DEF_BY_KEY.get(key);
}

export type IniScope = 'account' | 'server';

/** Definitions that may be set in a scope (customers never see staff-only ones). */
export function defsFor(scope: IniScope): IniDef[] {
  return scope === 'server' ? INI_DEFS : INI_DEFS.filter((d) => !d.staff);
}

// ---- size helpers ---------------------------------------------------------------------------

export function parseSize(input: string): number | null {
  const m = /^\s*(\d{1,12})\s*([KMG]?)B?\s*$/i.exec(input);
  if (!m) return null;
  const n = Number(m[1]);
  const unit = m[2].toUpperCase();
  const mult = unit === 'G' ? G : unit === 'M' ? M : unit === 'K' ? K : 1;
  return n * mult;
}

export function formatSize(bytes: number): string {
  if (bytes >= G && bytes % G === 0) return `${bytes / G}G`;
  if (bytes >= M && bytes % M === 0) return `${bytes / M}M`;
  if (bytes >= K && bytes % K === 0) return `${bytes / K}K`;
  return String(bytes);
}

export interface Ceiling {
  /** memory_limit ceiling in bytes (package memory) */
  memoryBytes?: number | null;
}

export interface FieldResult {
  ok: true;
  value: string;
}
export interface FieldError {
  ok: false;
  message: Bi;
}

/** effective [min, max] for a definition in a scope (the memory ceiling of the package included) */
export function boundsOf(def: IniDef, scope: IniScope, ceiling: Ceiling = {}): { min?: number; max?: number } {
  let max = scope === 'server' ? def.serverMax ?? def.max : def.max;
  if (def.key === 'memory_limit' && scope === 'account' && ceiling.memoryBytes && ceiling.memoryBytes > 0) {
    max = Math.max(def.min ?? 0, Math.min(max ?? Infinity, ceiling.memoryBytes));
  }
  return { min: def.min, max };
}

export function validateIniValue(def: IniDef, raw: unknown, scope: IniScope, ceiling: Ceiling = {}): FieldResult | FieldError {
  const bad = (id: string, en: string): FieldError => ({ ok: false, message: { id, en } });
  if (scope === 'account' && def.staff) {
    return bad('Pengaturan ini hanya dapat diubah oleh administrator server.', 'This setting can only be changed by the server administrator.');
  }
  const { min, max } = boundsOf(def, scope, ceiling);
  switch (def.kind) {
    case 'bool': {
      if (typeof raw === 'boolean') return { ok: true, value: raw ? 'on' : 'off' };
      const s = String(raw ?? '').trim().toLowerCase();
      if (['1', 'on', 'true', 'yes'].includes(s)) return { ok: true, value: 'on' };
      if (['0', 'off', 'false', 'no'].includes(s)) return { ok: true, value: 'off' };
      return bad('Pilih Aktif (on) atau Nonaktif (off).', 'Choose on or off.');
    }
    case 'int': {
      const s = typeof raw === 'number' ? String(raw) : String(raw ?? '').trim();
      if (!/^-?\d{1,9}$/.test(s)) return bad('Masukkan bilangan bulat.', 'Enter a whole number.');
      const n = Number(s);
      if (min !== undefined && n < min) return bad(`Nilai minimum adalah ${min}.`, `The minimum value is ${min}.`);
      if (max !== undefined && n > max) return bad(`Nilai maksimum adalah ${max}.`, `The maximum value is ${max}.`);
      return { ok: true, value: String(n) };
    }
    case 'size': {
      if (typeof raw !== 'string' && typeof raw !== 'number') return bad('Masukkan ukuran, misalnya 256M.', 'Enter a size, e.g. 256M.');
      const bytes = parseSize(String(raw));
      if (bytes === null) return bad('Format ukuran tidak valid. Contoh: 128M, 1G, 512K.', 'Invalid size format. Examples: 128M, 1G, 512K.');
      if (min !== undefined && bytes < min) return bad(`Ukuran minimum adalah ${formatSize(min)}.`, `The minimum size is ${formatSize(min)}.`);
      if (max !== undefined && bytes > max) {
        const capped = def.key === 'memory_limit' && scope === 'account' && ceiling.memoryBytes && max === ceiling.memoryBytes;
        return capped
          ? bad(`Melebihi memori paket hosting Anda (maksimum ${formatSize(max)}).`, `Exceeds your hosting package memory (maximum ${formatSize(max)}).`)
          : bad(`Ukuran maksimum adalah ${formatSize(max)}.`, `The maximum size is ${formatSize(max)}.`);
      }
      return { ok: true, value: formatSize(bytes) };
    }
    case 'enum': {
      const s = String(raw ?? '').trim();
      const hit = def.options?.find((o) => o.value.toLowerCase() === s.toLowerCase() || o.label === s);
      if (!hit) return bad(`Pilihan tidak valid. Pilihan yang tersedia: ${def.options?.map((o) => o.label).join(', ')}.`, `Invalid choice. Available: ${def.options?.map((o) => o.label).join(', ')}.`);
      return { ok: true, value: hit.value };
    }
    case 'timezone': {
      const s = String(raw ?? '').trim();
      if (!tzList.has(s)) return bad('Zona waktu tidak dikenal. Contoh: Asia/Jakarta, Asia/Makassar, Asia/Jayapura.', 'Unknown timezone. Examples: Asia/Jakarta, Asia/Makassar, Asia/Jayapura.');
      return { ok: true, value: s };
    }
  }
}

export type IniMap = Record<string, string>;

export interface IniCheck {
  /** key -> message */
  errors: Record<string, Bi>;
  warnings: Bi[];
}

/** Cross-field checks on the effective values (php defaults < server defaults < overrides). */
export function crossCheck(effective: IniMap): IniCheck {
  const errors: Record<string, Bi> = {};
  const warnings: Bi[] = [];
  const get = (k: string) => effective[k] ?? iniDef(k)?.php_default ?? '';
  const upload = parseSize(get('upload_max_filesize'));
  const post = parseSize(get('post_max_size'));
  const mem = parseSize(get('memory_limit'));
  if (upload !== null && post !== null && post < upload) {
    errors['post_max_size'] = {
      id: `post_max_size (${get('post_max_size')}) tidak boleh lebih kecil dari upload_max_filesize (${get('upload_max_filesize')}), jika tidak unggahan akan gagal.`,
      en: `post_max_size (${get('post_max_size')}) must not be smaller than upload_max_filesize (${get('upload_max_filesize')}), or uploads will fail.`,
    };
  }
  if (post !== null && mem !== null && mem < post) {
    warnings.push({
      id: `memory_limit (${get('memory_limit')}) lebih kecil dari post_max_size (${get('post_max_size')}); unggahan besar bisa kehabisan memori.`,
      en: `memory_limit (${get('memory_limit')}) is smaller than post_max_size (${get('post_max_size')}); large uploads may run out of memory.`,
    });
  }
  return { errors, warnings };
}

export function typedValue(def: IniDef, value: string): string | number | boolean {
  if (def.kind === 'bool') return value === 'on';
  if (def.kind === 'int') return Number(value);
  return value;
}

// ---- rendering -------------------------------------------------------------------------------

/** pool.d lines (php_admin_value / php_value / *_flag) for account overrides. */
export function poolIniLines(overrides: IniMap, ceiling: Ceiling = {}): string[] {
  const lines: string[] = [];
  for (const def of INI_DEFS) {
    let value = overrides[def.key];
    if (value === undefined || def.staff) continue;
    if (def.key === 'memory_limit' && ceiling.memoryBytes && ceiling.memoryBytes > 0) {
      const b = parseSize(value);
      if (b !== null && b > ceiling.memoryBytes) value = formatSize(ceiling.memoryBytes);
    }
    const prefix = def.lock === 'admin' ? 'php_admin' : 'php';
    if (def.kind === 'bool') lines.push(`${prefix}_flag[${def.key}] = ${value}`);
    else lines.push(`${prefix}_value[${def.key}] = ${value}`);
  }
  return lines;
}

/** conf.d/99-krevia.ini content: global defaults for one PHP version. */
export function renderGlobalIni(version: string, values: IniMap): string {
  const out = [`; Managed by Krevia Panel — global defaults for PHP ${version}. Do not edit: changes are overwritten.`];
  for (const def of INI_DEFS) {
    const v = values[def.key];
    if (v === undefined) continue;
    if (def.kind === 'bool') out.push(`${def.key} = ${v === 'on' ? 'On' : 'Off'}`);
    else if (def.kind === 'enum' || def.kind === 'timezone') out.push(`${def.key} = "${v}"`);
    else out.push(`${def.key} = ${v}`);
  }
  return out.join('\n') + '\n';
}

/** Editor-mode text for the customer ("key = value" lines). */
export function renderRawIni(overrides: IniMap): string {
  const lines = ['; Pengaturan PHP akun ini (hanya direktif yang diizinkan).', '; PHP settings for this account (allow-listed directives only).'];
  for (const def of INI_DEFS) {
    const v = overrides[def.key];
    if (v === undefined || def.staff) continue;
    lines.push(`${def.key} = ${def.kind === 'bool' ? (v === 'on' ? 'On' : 'Off') : v}`);
  }
  return lines.join('\n') + '\n';
}

export interface RawParse {
  values: Record<string, string>;
  errors: { line: number; message: Bi }[];
}

/** Parse editor-mode text; every directive is checked against the allow-list. */
export function parseRawIni(text: string, scope: IniScope, ceiling: Ceiling = {}): RawParse {
  const values: Record<string, string> = {};
  const errors: RawParse['errors'] = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((rawLine, i) => {
    const line = rawLine.trim();
    const n = i + 1;
    if (!line || line.startsWith(';') || line.startsWith('#')) return;
    const m = /^([A-Za-z0-9_.]+)\s*=\s*(.*)$/.exec(line);
    if (!m) {
      errors.push({ line: n, message: { id: 'Baris tidak valid. Gunakan format "direktif = nilai".', en: 'Invalid line. Use the format "directive = value".' } });
      return;
    }
    const def = iniDef(m[1]);
    if (!def || (scope === 'account' && def.staff)) {
      errors.push({ line: n, message: { id: `Direktif "${m[1]}" tidak diizinkan.`, en: `Directive "${m[1]}" is not allowed.` } });
      return;
    }
    let value = m[2].replace(/\s+;.*$/, '').trim();
    if (/^(".*"|'.*')$/.test(value)) value = value.slice(1, -1);
    const res = validateIniValue(def, value, scope, ceiling);
    if (!res.ok) errors.push({ line: n, message: res.message });
    else values[def.key] = res.value;
  });
  return { values, errors };
}

// ---- PHP-FPM pool ------------------------------------------------------------------------------

export interface PoolSettings {
  pm: 'static' | 'dynamic' | 'ondemand';
  max_children: number;
  start_servers: number;
  min_spare_servers: number;
  max_spare_servers: number;
  /** seconds (ondemand) */
  process_idle_timeout: number;
  max_requests: number;
  /** seconds, 0 = off */
  request_terminate_timeout: number;
}

export type PoolPartial = Partial<PoolSettings>;

/** what core renderPool() writes when nothing is configured */
export const POOL_BASE: PoolSettings = {
  pm: 'ondemand',
  max_children: 10,
  start_servers: 2,
  min_spare_servers: 1,
  max_spare_servers: 3,
  process_idle_timeout: 30,
  max_requests: 500,
  request_terminate_timeout: 0,
};

export const POOL_KEYS = Object.keys(POOL_BASE) as (keyof PoolSettings)[];

export interface PoolFieldMeta {
  key: keyof PoolSettings;
  label: Bi;
  description: Bi;
  min?: number;
  max?: number;
  unit?: string;
  options?: string[];
}

export const POOL_FIELDS: PoolFieldMeta[] = [
  { key: 'pm', options: ['static', 'dynamic', 'ondemand'],
    label: { id: 'Mode proses (pm)', en: 'Process manager (pm)' },
    description: { id: 'ondemand = proses dibuat saat ada permintaan (hemat memori); dynamic = jumlah proses menyesuaikan; static = jumlah proses tetap.', en: 'ondemand = workers spawn on demand (low memory); dynamic = adaptive worker count; static = fixed worker count.' } },
  { key: 'max_children', min: 1, max: 500,
    label: { id: 'Proses maksimum (pm.max_children)', en: 'Max workers (pm.max_children)' },
    description: { id: 'Jumlah maksimum proses PHP yang berjalan bersamaan untuk akun ini.', en: 'Maximum concurrent PHP workers for this account.' } },
  { key: 'start_servers', min: 1, max: 500,
    label: { id: 'Proses awal (pm.start_servers)', en: 'Start workers (pm.start_servers)' },
    description: { id: 'Hanya mode dynamic: jumlah proses saat pool dimulai.', en: 'Dynamic mode only: workers created at pool start.' } },
  { key: 'min_spare_servers', min: 1, max: 500,
    label: { id: 'Proses siaga minimum (pm.min_spare_servers)', en: 'Min spare workers (pm.min_spare_servers)' },
    description: { id: 'Hanya mode dynamic.', en: 'Dynamic mode only.' } },
  { key: 'max_spare_servers', min: 1, max: 500,
    label: { id: 'Proses siaga maksimum (pm.max_spare_servers)', en: 'Max spare workers (pm.max_spare_servers)' },
    description: { id: 'Hanya mode dynamic.', en: 'Dynamic mode only.' } },
  { key: 'process_idle_timeout', min: 1, max: 3600, unit: 's',
    label: { id: 'Batas diam proses (pm.process_idle_timeout)', en: 'Idle timeout (pm.process_idle_timeout)' },
    description: { id: 'Hanya mode ondemand: detik sebelum proses yang menganggur dihentikan.', en: 'Ondemand mode only: seconds before an idle worker is stopped.' } },
  { key: 'max_requests', min: 0, max: 100_000,
    label: { id: 'Permintaan per proses (pm.max_requests)', en: 'Requests per worker (pm.max_requests)' },
    description: { id: 'Proses dimulai ulang setelah melayani sekian permintaan (0 = tanpa batas). Mencegah kebocoran memori.', en: 'Worker is recycled after this many requests (0 = unlimited). Mitigates memory leaks.' } },
  { key: 'request_terminate_timeout', min: 0, max: 3600, unit: 's',
    label: { id: 'Batas waktu permintaan (request_terminate_timeout)', en: 'Request timeout (request_terminate_timeout)' },
    description: { id: 'Hentikan paksa permintaan yang berjalan lebih lama dari ini (0 = nonaktif).', en: 'Hard-kill requests running longer than this (0 = off).' } },
];

export interface PoolCheck {
  settings: PoolSettings;
  errors: Record<string, Bi>;
}

/** Validate raw partial input; returns normalized partial or per-key errors. */
export function validatePoolPartial(input: Record<string, unknown>): { values: PoolPartial; errors: Record<string, Bi> } {
  const values: PoolPartial = {};
  const errors: Record<string, Bi> = {};
  for (const [key, raw] of Object.entries(input)) {
    const meta = POOL_FIELDS.find((f) => f.key === key);
    if (!meta) {
      errors[key] = { id: 'Pengaturan pool tidak dikenal.', en: 'Unknown pool setting.' };
      continue;
    }
    if (raw === null || raw === undefined) continue;
    if (key === 'pm') {
      if (typeof raw !== 'string' || !meta.options!.includes(raw)) {
        errors[key] = { id: 'Pilih static, dynamic, atau ondemand.', en: 'Choose static, dynamic or ondemand.' };
      } else values.pm = raw as PoolSettings['pm'];
      continue;
    }
    const n = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d{1,6}$/.test(raw.trim()) ? Number(raw) : NaN;
    if (!Number.isInteger(n)) {
      errors[key] = { id: 'Masukkan bilangan bulat.', en: 'Enter a whole number.' };
    } else if (meta.min !== undefined && n < meta.min) {
      errors[key] = { id: `Nilai minimum adalah ${meta.min}.`, en: `The minimum value is ${meta.min}.` };
    } else if (meta.max !== undefined && n > meta.max) {
      errors[key] = { id: `Nilai maksimum adalah ${meta.max}.`, en: `The maximum value is ${meta.max}.` };
    } else (values as any)[key] = n;
  }
  return { values, errors };
}

/** Merge layers (later wins), fill dynamic defaults, and verify the combination is something php-fpm accepts. */
export function resolvePool(...layers: PoolPartial[]): PoolCheck {
  const merged: PoolSettings = { ...POOL_BASE };
  const explicit = new Set<string>();
  for (const layer of layers) {
    for (const [k, v] of Object.entries(layer)) {
      if (v !== undefined && v !== null) {
        (merged as any)[k] = v;
        explicit.add(k);
      }
    }
  }
  const errors: Record<string, Bi> = {};
  const mc = merged.max_children;
  if (merged.pm === 'dynamic') {
    if (!explicit.has('min_spare_servers')) merged.min_spare_servers = 1;
    if (!explicit.has('max_spare_servers')) merged.max_spare_servers = Math.min(mc, Math.max(merged.min_spare_servers + 1, Math.ceil(mc / 2)));
    if (!explicit.has('start_servers')) merged.start_servers = Math.min(merged.max_spare_servers, Math.max(merged.min_spare_servers, Math.ceil(mc / 4)));
    if (merged.min_spare_servers > merged.max_spare_servers) {
      errors['min_spare_servers'] = { id: 'pm.min_spare_servers tidak boleh lebih besar dari pm.max_spare_servers.', en: 'pm.min_spare_servers must not exceed pm.max_spare_servers.' };
    }
    if (merged.start_servers < merged.min_spare_servers || merged.start_servers > merged.max_spare_servers) {
      errors['start_servers'] = { id: 'pm.start_servers harus berada di antara pm.min_spare_servers dan pm.max_spare_servers.', en: 'pm.start_servers must be between pm.min_spare_servers and pm.max_spare_servers.' };
    }
    if (merged.max_spare_servers > mc) {
      errors['max_spare_servers'] = { id: 'pm.max_spare_servers tidak boleh lebih besar dari pm.max_children.', en: 'pm.max_spare_servers must not exceed pm.max_children.' };
    }
  }
  return { settings: merged, errors };
}

/** Lines appended to the pool file (they override the defaults core writes). Only emitted when something is customised. */
export function poolFpmLines(layers: PoolPartial[]): string[] {
  const customised = layers.some((l) => Object.values(l).some((v) => v !== undefined && v !== null));
  if (!customised) return [];
  const { settings: s, errors } = resolvePool(...layers);
  if (Object.keys(errors).length) return [];
  const lines = [`pm = ${s.pm}`, `pm.max_children = ${s.max_children}`];
  if (s.pm === 'dynamic') lines.push(`pm.start_servers = ${s.start_servers}`, `pm.min_spare_servers = ${s.min_spare_servers}`, `pm.max_spare_servers = ${s.max_spare_servers}`);
  if (s.pm === 'ondemand') lines.push(`pm.process_idle_timeout = ${s.process_idle_timeout}s`);
  lines.push(`pm.max_requests = ${s.max_requests}`);
  if (s.request_terminate_timeout > 0) lines.push(`request_terminate_timeout = ${s.request_terminate_timeout}s`);
  return lines;
}
