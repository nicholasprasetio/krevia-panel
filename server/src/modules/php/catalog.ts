/**
 * Static knowledge of the PHP module: known PHP releases, installable extension packages
 * and the realistic module list used in sim mode.
 */

export interface Bi {
  id: string;
  en: string;
}

export interface PhpRelease {
  version: string;
  /** end of security support (YYYY-MM-DD) */
  eol: string;
  /** distro = Ubuntu 26.04 archive, ppa = ppa:ondrej/php */
  source: 'distro' | 'ppa';
  /** full version string reported in sim mode */
  full: string;
}

export const PHP_RELEASES: PhpRelease[] = [
  { version: '7.4', eol: '2022-11-28', source: 'ppa', full: '7.4.33' },
  { version: '8.0', eol: '2023-11-26', source: 'ppa', full: '8.0.30' },
  { version: '8.1', eol: '2025-12-31', source: 'ppa', full: '8.1.34' },
  { version: '8.2', eol: '2026-12-31', source: 'ppa', full: '8.2.30' },
  { version: '8.3', eol: '2027-12-31', source: 'ppa', full: '8.3.29' },
  { version: '8.4', eol: '2028-12-31', source: 'ppa', full: '8.4.16' },
  { version: '8.5', eol: '2029-12-31', source: 'distro', full: '8.5.4' },
];

export const VERSION_RE = /^\d\.\d{1,2}$/;

export function releaseOf(version: string): PhpRelease | undefined {
  return PHP_RELEASES.find((r) => r.version === version);
}

export function compareVersions(a: string, b: string): number {
  const [a1, a2] = a.split('.').map(Number);
  const [b1, b2] = b.split('.').map(Number);
  return a1 - b1 || a2 - b2;
}

export function sortVersions(list: string[]): string[] {
  return [...list].sort(compareVersions);
}

export function eolInfo(release: PhpRelease | undefined, now = new Date()) {
  if (!release) return { eol_date: null as string | null, eol: false, eol_soon: false };
  const end = new Date(`${release.eol}T23:59:59Z`);
  const days = (end.getTime() - now.getTime()) / 86_400_000;
  return { eol_date: release.eol, eol: days < 0, eol_soon: days >= 0 && days <= 180 };
}

export interface ExtensionDef {
  /** apt package suffix: php8.4-<key> */
  key: string;
  label: Bi;
  group: 'core' | 'database' | 'media' | 'cache' | 'dev' | 'other';
  description: Bi;
  /** module names this package adds to `php -m` */
  modules: string[];
  /** installed by default together with a new PHP version */
  default?: boolean;
  /** package only exists for versions where this returns true */
  appliesTo?: (version: string) => boolean;
  /** extension is loaded as a zend_extension (shown in [Zend Modules]) */
  zend?: boolean;
}

const before85 = (v: string) => compareVersions(v, '8.5') < 0;

export const EXTENSIONS: ExtensionDef[] = [
  { key: 'mysql', label: { id: 'MySQL / MariaDB', en: 'MySQL / MariaDB' }, group: 'database', default: true,
    description: { id: 'mysqli dan PDO MySQL — wajib untuk WordPress dan hampir semua CMS.', en: 'mysqli and PDO MySQL — required by WordPress and most CMSs.' },
    modules: ['mysqli', 'mysqlnd', 'pdo_mysql'] },
  { key: 'pgsql', label: { id: 'PostgreSQL', en: 'PostgreSQL' }, group: 'database',
    description: { id: 'Koneksi ke PostgreSQL (pgsql dan PDO PostgreSQL).', en: 'PostgreSQL connectivity (pgsql and PDO PostgreSQL).' },
    modules: ['pgsql', 'pdo_pgsql'] },
  { key: 'sqlite3', label: { id: 'SQLite', en: 'SQLite' }, group: 'database', default: true,
    description: { id: 'Database SQLite berbasis file.', en: 'File-based SQLite databases.' },
    modules: ['sqlite3', 'pdo_sqlite'] },
  { key: 'curl', label: { id: 'cURL', en: 'cURL' }, group: 'core', default: true,
    description: { id: 'Permintaan HTTP keluar (API, pembayaran, pembaruan).', en: 'Outgoing HTTP requests (APIs, payments, updates).' },
    modules: ['curl'] },
  { key: 'mbstring', label: { id: 'Multibyte String', en: 'Multibyte String' }, group: 'core', default: true,
    description: { id: 'Penanganan teks UTF-8 dan karakter non-Latin.', en: 'UTF-8 and non-Latin text handling.' },
    modules: ['mbstring'] },
  { key: 'xml', label: { id: 'XML / DOM / XSL', en: 'XML / DOM / XSL' }, group: 'core', default: true,
    description: { id: 'DOM, SimpleXML, XMLReader/Writer dan XSL.', en: 'DOM, SimpleXML, XMLReader/Writer and XSL.' },
    modules: ['dom', 'libxml', 'SimpleXML', 'xml', 'xmlreader', 'xmlwriter', 'xsl'] },
  { key: 'zip', label: { id: 'ZIP', en: 'ZIP' }, group: 'core', default: true,
    description: { id: 'Membaca dan membuat arsip ZIP (instalasi plugin/tema).', en: 'Read and write ZIP archives (plugin/theme installs).' },
    modules: ['zip'] },
  { key: 'intl', label: { id: 'Internationalization', en: 'Internationalization' }, group: 'core', default: true,
    description: { id: 'Format tanggal, angka, dan mata uang sesuai lokal (ICU).', en: 'Locale-aware date, number and currency formatting (ICU).' },
    modules: ['intl'] },
  { key: 'bcmath', label: { id: 'BCMath', en: 'BCMath' }, group: 'core', default: true,
    description: { id: 'Perhitungan angka presisi tinggi.', en: 'Arbitrary precision mathematics.' },
    modules: ['bcmath'] },
  { key: 'gmp', label: { id: 'GMP', en: 'GMP' }, group: 'core',
    description: { id: 'Matematika bilangan besar (kriptografi).', en: 'Big-number math (cryptography).' },
    modules: ['gmp'] },
  { key: 'soap', label: { id: 'SOAP', en: 'SOAP' }, group: 'core', default: true,
    description: { id: 'Klien dan server web service SOAP.', en: 'SOAP web service client and server.' },
    modules: ['soap'] },
  { key: 'readline', label: { id: 'Readline', en: 'Readline' }, group: 'core', default: true,
    description: { id: 'Input interaktif untuk PHP CLI.', en: 'Interactive input for the PHP CLI.' },
    modules: ['readline'] },
  { key: 'opcache', label: { id: 'OPcache', en: 'OPcache' }, group: 'cache', default: true, zend: true, appliesTo: before85,
    description: { id: 'Cache bytecode — mempercepat PHP secara signifikan (sudah bawaan di PHP 8.5).', en: 'Bytecode cache — significantly speeds up PHP (built in since PHP 8.5).' },
    modules: ['Zend OPcache'] },
  { key: 'gd', label: { id: 'GD (gambar)', en: 'GD (images)' }, group: 'media', default: true,
    description: { id: 'Memproses gambar JPEG, PNG, WebP, AVIF.', en: 'Process JPEG, PNG, WebP and AVIF images.' },
    modules: ['gd'] },
  { key: 'imagick', label: { id: 'ImageMagick', en: 'ImageMagick' }, group: 'media', default: true,
    description: { id: 'Pengolahan gambar lanjutan (thumbnail WordPress yang lebih baik).', en: 'Advanced image processing (better WordPress thumbnails).' },
    modules: ['imagick'] },
  { key: 'redis', label: { id: 'Redis', en: 'Redis' }, group: 'cache', default: true,
    description: { id: 'Object cache dan session lewat Redis.', en: 'Object cache and sessions through Redis.' },
    modules: ['redis'] },
  { key: 'memcached', label: { id: 'Memcached', en: 'Memcached' }, group: 'cache',
    description: { id: 'Klien Memcached.', en: 'Memcached client.' },
    modules: ['memcached'] },
  { key: 'apcu', label: { id: 'APCu', en: 'APCu' }, group: 'cache',
    description: { id: 'Cache data in-memory per server.', en: 'Per-server in-memory user cache.' },
    modules: ['apcu'] },
  { key: 'igbinary', label: { id: 'igbinary', en: 'igbinary' }, group: 'cache',
    description: { id: 'Serializer biner yang lebih ringkas.', en: 'Compact binary serializer.' },
    modules: ['igbinary'] },
  { key: 'msgpack', label: { id: 'MessagePack', en: 'MessagePack' }, group: 'cache',
    description: { id: 'Serializer MessagePack.', en: 'MessagePack serializer.' },
    modules: ['msgpack'] },
  { key: 'mongodb', label: { id: 'MongoDB', en: 'MongoDB' }, group: 'database',
    description: { id: 'Driver MongoDB.', en: 'MongoDB driver.' },
    modules: ['mongodb'] },
  { key: 'ldap', label: { id: 'LDAP', en: 'LDAP' }, group: 'other',
    description: { id: 'Autentikasi ke direktori LDAP / Active Directory.', en: 'LDAP / Active Directory authentication.' },
    modules: ['ldap'] },
  { key: 'imap', label: { id: 'IMAP', en: 'IMAP' }, group: 'other',
    description: { id: 'Membaca email lewat IMAP/POP3.', en: 'Read email over IMAP/POP3.' },
    modules: ['imap'] },
  { key: 'tidy', label: { id: 'Tidy', en: 'Tidy' }, group: 'other',
    description: { id: 'Merapikan dan memperbaiki HTML.', en: 'Clean up and repair HTML.' },
    modules: ['tidy'] },
  { key: 'yaml', label: { id: 'YAML', en: 'YAML' }, group: 'other',
    description: { id: 'Membaca dan menulis YAML.', en: 'Parse and emit YAML.' },
    modules: ['yaml'] },
  { key: 'ssh2', label: { id: 'SSH2', en: 'SSH2' }, group: 'other',
    description: { id: 'Koneksi SSH/SFTP dari PHP.', en: 'SSH/SFTP connections from PHP.' },
    modules: ['ssh2'] },
  { key: 'snmp', label: { id: 'SNMP', en: 'SNMP' }, group: 'other',
    description: { id: 'Monitoring perangkat jaringan lewat SNMP.', en: 'Network device monitoring over SNMP.' },
    modules: ['snmp'] },
  { key: 'xdebug', label: { id: 'Xdebug', en: 'Xdebug' }, group: 'dev', zend: true,
    description: { id: 'Debugger dan profiler untuk pengembangan (jangan aktifkan di produksi).', en: 'Debugger and profiler for development (do not enable in production).' },
    modules: ['xdebug'] },
];

export function extensionOf(key: string): ExtensionDef | undefined {
  return EXTENSIONS.find((e) => e.key === key);
}

export function extensionsFor(version: string): ExtensionDef[] {
  return EXTENSIONS.filter((e) => !e.appliesTo || e.appliesTo(version));
}

export function defaultExtensionKeys(version: string): string[] {
  return extensionsFor(version).filter((e) => e.default).map((e) => e.key);
}

/** Modules compiled into php<ver>-common/cli/fpm (what `php -m` shows without any extra package). */
export function baseModules(version: string): string[] {
  const mods = [
    'Core', 'ctype', 'date', 'exif', 'FFI', 'fileinfo', 'filter', 'ftp', 'gettext', 'hash', 'iconv', 'json',
    'openssl', 'pcntl', 'pcre', 'PDO', 'Phar', 'posix', 'Reflection', 'session', 'shmop', 'sockets', 'sodium',
    'SPL', 'standard', 'sysvmsg', 'sysvsem', 'sysvshm', 'tokenizer', 'zlib', 'calendar',
  ];
  if (compareVersions(version, '8.2') >= 0) mods.push('random');
  if (compareVersions(version, '8.5') >= 0) mods.push('Zend OPcache', 'uri');
  return mods;
}

export function zendModuleNames(): Set<string> {
  const s = new Set<string>(['Zend OPcache']);
  for (const e of EXTENSIONS) if (e.zend) for (const m of e.modules) s.add(m);
  return s;
}

/** Realistic `php -m` content for sim mode. */
export function simModules(version: string, packages: string[]): string[] {
  const set = new Set(baseModules(version));
  for (const key of packages) {
    const def = extensionOf(key);
    if (def) for (const m of def.modules) set.add(m);
  }
  return [...set].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }));
}

/** Format modules the way `php -m` prints them. */
export function formatPhpM(modules: string[]): string {
  const zend = zendModuleNames();
  const php = modules.filter((m) => !zend.has(m));
  const z = modules.filter((m) => zend.has(m));
  return `[PHP Modules]\n${php.join('\n')}\n\n[Zend Modules]\n${z.join('\n')}\n`;
}

/** Parse `php -m` output into a flat module list. */
export function parsePhpM(stdout: string): string[] {
  const out = new Set<string>();
  for (const raw of stdout.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('[')) continue;
    if (/^[A-Za-z0-9_. -]{1,60}$/.test(line)) out.add(line);
  }
  return [...out].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }));
}

/** Names that exist as separate apt packages for a version (php8.4-fpm, php8.4-cli, ...). */
export const BASE_PACKAGES = ['fpm', 'cli', 'common'] as const;
