import path from 'node:path';

const MIME: Record<string, string> = {
  html: 'text/html', htm: 'text/html', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript', json: 'application/json',
  xml: 'application/xml', txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', log: 'text/plain', ini: 'text/plain',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp',
  svg: 'image/svg+xml', ico: 'image/x-icon', pdf: 'application/pdf', zip: 'application/zip', gz: 'application/gzip',
  tgz: 'application/gzip', tar: 'application/x-tar', rar: 'application/vnd.rar', '7z': 'application/x-7z-compressed',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', eot: 'application/vnd.ms-fontobject',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  sql: 'application/sql', php: 'application/x-httpd-php',
};

const TEXT_EXT = new Set([
  'html', 'htm', 'css', 'scss', 'sass', 'less', 'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'json', 'xml', 'txt', 'md', 'markdown', 'csv',
  'log', 'ini', 'conf', 'cfg', 'env', 'yml', 'yaml', 'toml', 'sql', 'php', 'phtml', 'inc', 'py', 'rb', 'pl', 'sh', 'bash', 'zsh',
  'htaccess', 'htpasswd', 'svg', 'vue', 'svelte', 'twig', 'tpl', 'blade', 'lock', 'gitignore', 'gitattributes', 'editorconfig',
  'dockerfile', 'makefile', 'rst', 'tex', 'srt', 'vtt', 'webmanifest', 'map', 'po', 'pot', 'properties', 'bat', 'ps1',
]);
const TEXT_NAMES = new Set(['dockerfile', 'makefile', 'license', 'readme', 'changelog', 'authors', 'robots.txt', '.htaccess', '.env', '.gitignore', '.user.ini', 'php.ini', 'composer.lock']);

const KIND: Array<[string, string[]]> = [
  ['image', ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp', 'svg', 'ico']],
  ['video', ['mp4', 'webm', 'mov', 'mkv', 'avi']],
  ['audio', ['mp3', 'wav', 'ogg', 'flac', 'm4a']],
  ['archive', ['zip', 'gz', 'tgz', 'tar', 'rar', '7z', 'bz2', 'xz']],
  ['pdf', ['pdf']],
  ['document', ['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'rtf']],
  ['font', ['woff', 'woff2', 'ttf', 'otf', 'eot']],
  ['code', ['html', 'htm', 'css', 'scss', 'js', 'mjs', 'ts', 'tsx', 'jsx', 'json', 'xml', 'php', 'py', 'rb', 'pl', 'sh', 'sql', 'yml', 'yaml', 'vue']],
  ['text', ['txt', 'md', 'csv', 'log', 'ini', 'conf', 'env', 'htaccess']],
];

export function extOf(name: string): string {
  const lower = name.toLowerCase();
  if (lower.endsWith('.tar.gz')) return 'tar.gz';
  const e = path.posix.extname(lower).replace(/^\./, '');
  // ".htaccess" has no extension according to path.extname
  return e || (lower.startsWith('.') ? lower.slice(1) : '');
}

export function mimeOf(name: string): string {
  const e = extOf(name);
  if (e === 'tar.gz') return 'application/gzip';
  return MIME[e] ?? 'application/octet-stream';
}

export function kindOf(name: string): string {
  const e = extOf(name);
  const tail = e === 'tar.gz' ? 'gz' : e;
  for (const [kind, list] of KIND) if (list.includes(tail)) return kind;
  return 'other';
}

/** Looks like a text file by name (the content endpoint additionally sniffs for NUL bytes). */
export function isTextName(name: string): boolean {
  const lower = name.toLowerCase();
  return TEXT_NAMES.has(lower) || TEXT_EXT.has(extOf(name));
}

/** Types that may be shown inline in the browser (everything else is forced to download). */
const INLINE_SAFE = /^(image\/(png|jpeg|gif|webp|avif|bmp|x-icon|svg\+xml)|application\/pdf|audio\/|video\/)/;
export function inlineMime(name: string): string | null {
  const mime = mimeOf(name);
  if (INLINE_SAFE.test(mime)) return mime;
  if (isTextName(name)) return 'text/plain; charset=utf-8';
  return null;
}

export function permString(mode: number, isDir: boolean, isLink = false): string {
  const bits = 'rwxrwxrwx';
  let out = isLink ? 'l' : isDir ? 'd' : '-';
  for (let i = 0; i < 9; i++) out += mode & (1 << (8 - i)) ? bits[i] : '-';
  return out;
}
