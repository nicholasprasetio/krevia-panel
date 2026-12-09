/**
 * Web-server side of the module: directory privacy (auth_basic), directory indexes (autoindex), hotlink
 * protection (valid_referers) and custom error pages — all rendered into the Nginx vhost through a
 * vhost contributor. The database is the source of truth; htpasswd / error-page files are regenerated from it.
 */
import { createHash, randomBytes } from 'node:crypto';
import path from 'node:path';
import { all, get } from '../../core/db.ts';
import { httpError } from '../../core/http.ts';
import { sys } from '../../core/system.ts';
import type { AccountRow, DomainRow } from '../../core/types.ts';
import { docrootOf, rebuildAccount, rebuildSite, registerVhostContributor, type VhostContext, type VhostFragment } from '../../core/webserver.ts';

export const KREVIA_NGINX_DIR = '/etc/nginx/krevia';
export const htpasswdPath = (username: string, id: number) => `${KREVIA_NGINX_DIR}/htpasswd/${username}/${id}.htpasswd`;
export const errorPageDir = (username: string, domainId: number) => `${KREVIA_NGINX_DIR}/errorpages/${username}/${domainId}`;
export const errorPageFile = (username: string, domainId: number, code: number) => `${errorPageDir(username, domainId)}/kp-error-${code}.html`;

export const ERROR_CODES = [400, 401, 403, 404, 500, 502, 503] as const;
export const DEFAULT_HOTLINK_EXTENSIONS = ['jpg', 'jpeg', 'gif', 'png', 'bmp', 'webp'];
/** Extensions that must never get a static (hotlink) location — nginx would serve their source instead of running them. */
export const FORBIDDEN_EXTENSIONS = new Set(['php', 'php3', 'php4', 'php5', 'php7', 'php8', 'phtml', 'pht', 'phar', 'phps', 'inc', 'cgi', 'pl', 'py', 'sh', 'htaccess', 'htpasswd']);

// ------------------------------------------------------------------ apr1 (Apache MD5) htpasswd hash

const ITOA64 = './0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const md5 = (b: Buffer) => createHash('md5').update(b).digest();
function to64(v: number, n: number): string {
  let out = '';
  for (let i = 0; i < n; i++) {
    out += ITOA64[v & 0x3f];
    v >>>= 6;
  }
  return out;
}

export function apr1(password: string, salt?: string): string {
  const s = Buffer.from(salt ?? Array.from(randomBytes(8), (b) => ITOA64[b & 0x3f]).join(''), 'latin1').subarray(0, 8);
  const pw = Buffer.from(password, 'utf8');
  const alt = md5(Buffer.concat([pw, s, pw]));
  const parts: Buffer[] = [pw, Buffer.from('$apr1$'), s];
  for (let i = pw.length; i > 0; i -= 16) parts.push(alt.subarray(0, Math.min(16, i)));
  for (let i = pw.length; i; i >>= 1) parts.push(i & 1 ? Buffer.from([0]) : pw.subarray(0, 1));
  let final = md5(Buffer.concat(parts));
  for (let i = 0; i < 1000; i++) {
    const c: Buffer[] = [];
    c.push(i & 1 ? pw : final);
    if (i % 3) c.push(s);
    if (i % 7) c.push(pw);
    c.push(i & 1 ? final : pw);
    final = md5(Buffer.concat(c));
  }
  const f = final;
  const enc =
    to64((f[0] << 16) | (f[6] << 8) | f[12], 4) +
    to64((f[1] << 16) | (f[7] << 8) | f[13], 4) +
    to64((f[2] << 16) | (f[8] << 8) | f[14], 4) +
    to64((f[3] << 16) | (f[9] << 8) | f[15], 4) +
    to64((f[4] << 16) | (f[10] << 8) | f[5], 4) +
    to64(f[11], 2);
  return `$apr1$${s.toString('latin1')}$${enc}`;
}

export function verifyApr1(password: string, hash: string): boolean {
  const m = /^\$apr1\$([^$]{1,8})\$/.exec(hash);
  return !!m && apr1(password, m[1]) === hash;
}

// ------------------------------------------------------------------ site / docroot helpers

export function siteDomains(account: AccountRow): DomainRow[] {
  return all<DomainRow>(`SELECT * FROM domains WHERE account_id = ? AND type != 'alias' ORDER BY id`, account.id);
}

/** docroot of a domain relative to the account home ('' = home itself) */
export function docrootRel(account: AccountRow, domain: DomainRow): string {
  const abs = docrootOf(account, domain);
  const rel = path.posix.relative(account.home_dir, abs);
  return rel === '.' ? '' : rel;
}

/** URL path ('' = site root) of a home-relative directory inside a docroot, or null when outside it. */
export function urlPrefix(docRel: string, dirRel: string): string | null {
  if (dirRel === docRel) return '';
  if (docRel === '') return `/${dirRel}`;
  if (dirRel.startsWith(`${docRel}/`)) return `/${dirRel.slice(docRel.length + 1)}`;
  return null;
}

export function webLocations(account: AccountRow, dirRel: string): { domain: string; url: string }[] {
  const out: { domain: string; url: string }[] = [];
  for (const d of siteDomains(account)) {
    const u = urlPrefix(docrootRel(account, d), dirRel);
    if (u !== null) out.push({ domain: d.name, url: `${u}/` });
  }
  return out;
}

const SEG = /^[A-Za-z0-9._~-]+$/;
/** Folder names used in nginx regex locations must be URL-safe; others are refused with a clear message. */
export function assertWebSafePath(dirRel: string) {
  for (const seg of dirRel.split('/')) {
    if (seg && !SEG.test(seg)) {
      throw httpError.badRequest({
        id: `Nama folder "${seg}" memuat karakter yang tidak didukung untuk pengaturan web (hanya huruf, angka, titik, strip, garis bawah). Ganti nama folder dulu.`,
        en: `The folder name "${seg}" contains characters not supported for web settings (letters, digits, dot, dash, underscore only). Rename it first.`,
      });
    }
  }
}

export function assertInsideSite(account: AccountRow, dirRel: string) {
  if (!webLocations(account, dirRel).length) {
    throw httpError.badRequest({
      id: 'Folder ini tidak berada di dalam root situs mana pun, sehingga tidak bisa diakses dari web.',
      en: 'This folder is not inside any website document root, so it cannot be reached from the web.',
    });
  }
}

const rx = (seg: string) => seg.replace(/\./g, '\\.');
const pathRx = (url: string) => url.split('/').filter(Boolean).map(rx).join('/');

// ------------------------------------------------------------------ vhost contributor

interface PrivacyRow {
  id: number;
  path: string;
  label: string;
}

function dirsDeepestFirst<T extends { path: string }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => b.path.length - a.path.length);
}

const cleanRealm = (s: string) => s.replace(/["\\$\r\n;{}]/g, '').slice(0, 80) || 'Area Terbatas';

export function hotlinkHosts(account: AccountRow, extra: string[]): string[] {
  const hosts = new Set<string>();
  for (const d of all<DomainRow>('SELECT name FROM domains WHERE account_id = ?', account.id)) {
    hosts.add(d.name.toLowerCase());
    hosts.add(`*.${d.name.toLowerCase()}`);
  }
  for (const h of extra) {
    hosts.add(h);
    if (!h.startsWith('*.')) hosts.add(`*.${h}`);
  }
  return [...hosts];
}

function fragmentFor(ctx: VhostContext): VhostFragment | null {
  const { account, domain } = ctx;
  const docRel = path.posix.relative(ctx.home, ctx.docroot) === '.' ? '' : path.posix.relative(ctx.home, ctx.docroot);
  const frag: Required<Pick<VhostFragment, 'server' | 'locations' | 'top'>> = { server: [], locations: [], top: [] };

  // --- directory privacy: variable-driven auth_basic so PHP/static handling is untouched
  const privacy = all<PrivacyRow>(
    `SELECT p.id, p.path, p.label FROM files_privacy_dirs p
     WHERE p.account_id = ? AND p.enabled = 1 AND EXISTS (SELECT 1 FROM files_privacy_users u WHERE u.dir_id = p.id)`,
    account.id,
  );
  const guarded: { url: string; row: PrivacyRow }[] = [];
  for (const row of dirsDeepestFirst(privacy)) {
    const u = urlPrefix(docRel, row.path);
    if (u !== null) guarded.push({ url: u, row });
  }
  if (guarded.length) {
    const vRealm = `$kp_ab_${domain.id}`;
    const vFile = `$kp_af_${domain.id}`;
    const match = (url: string) => (url === '' ? '~^/' : `~^/${pathRx(url)}(?:/|$)`);
    frag.top.push(
      `map $uri ${vRealm} {`,
      '    default off;',
      '    ~^/\\.well-known/acme-challenge/ off;',
      ...guarded.map((g) => `    ${match(g.url)} "${cleanRealm(g.row.label)}";`),
      '}',
      `map $uri ${vFile} {`,
      '    default "";',
      ...guarded.map((g) => `    ${match(g.url)} ${htpasswdPath(account.username, g.row.id)};`),
      '}',
    );
    frag.server.push(`auth_basic ${vRealm};`, `auth_basic_user_file ${vFile};`);
  }

  // --- directory indexes (autoindex on/off per folder; deepest rule wins because regex locations are ordered)
  const fallback = '/index.php?$args';
  const idx = dirsDeepestFirst(all<{ path: string; mode: 'on' | 'off' }>('SELECT path, mode FROM files_indexes WHERE account_id = ?', account.id));
  for (const row of idx) {
    const u = urlPrefix(docRel, row.path);
    if (u === null) continue;
    const re = u === '' ? '^(?:/.*)?/$' : `^/${pathRx(u)}(?:/.*)?/$`;
    // try_files keeps CMS pretty URLs ending in "/" (WordPress permalinks) working: only real folders are listed,
    // anything else falls through to the front controller exactly like the default `location /`.
    frag.locations.push(`location ~ ${re} { try_files $uri/ ${fallback}; autoindex ${row.mode}; autoindex_exact_size off; autoindex_localtime on; }`);
    if (u !== '') frag.locations.push(`location = ${u} { return 301 $scheme://$host${u}/$is_args$args; }`);
  }

  // --- hotlink protection (per account, all sites)
  const hot = get<{ enabled: number; allowed_urls: string; extensions: string; allow_direct: number; redirect_url: string | null }>(
    'SELECT * FROM files_hotlink WHERE account_id = ?',
    account.id,
  );
  if (hot?.enabled) {
    const exts = (JSON.parse(hot.extensions || '[]') as string[]).filter((e) => /^[a-z0-9]{1,10}$/.test(e) && !FORBIDDEN_EXTENSIONS.has(e));
    if (exts.length) {
      const hosts = hotlinkHosts(account, JSON.parse(hot.allowed_urls || '[]'));
      const verdict = hot.redirect_url ? `return 302 ${hot.redirect_url};` : 'return 403;';
      frag.locations.push(
        `location ~* \\.(?:${exts.join('|')})$ {`,
        `    valid_referers ${hot.allow_direct ? 'none blocked ' : ''}${hosts.join(' ')};`,
        `    if ($invalid_referer) { ${verdict} }`,
        '    expires 30d;',
        '    access_log off;',
        '    try_files $uri =404;',
        '}',
      );
    }
  }

  // --- custom error pages
  const pages = all<{ code: number }>('SELECT code FROM files_error_pages WHERE domain_id = ? ORDER BY code', domain.id);
  if (pages.length) {
    const dir = errorPageDir(account.username, domain.id);
    for (const p of pages) frag.server.push(`error_page ${p.code} /kp-error-${p.code}.html;`);
    // No fastcgi/proxy_intercept_errors: responses generated by the application itself (WordPress REST API JSON 401/404,
    // custom 404 templates) are passed through untouched, like Apache ErrorDocument. The pages apply to errors nginx produces.
    for (const p of pages) frag.locations.push(`location = /kp-error-${p.code}.html { root ${dir}; internal; auth_basic off; }`);
  }

  if (!frag.server.length && !frag.locations.length && !frag.top.length) return null;
  return frag;
}

let registered = false;
export function registerWeb() {
  if (registered) return;
  registered = true;
  registerVhostContributor('files', fragmentFor, 60);
}

// ------------------------------------------------------------------ files on disk (from the database)

let wwwGid: number | null = null;
async function www(): Promise<number> {
  if (wwwGid !== null) return wwwGid;
  if (sys.isSim) return (wwwGid = 33);
  const res = await sys.exec('getent', ['group', 'www-data'], { allowFail: true });
  const gid = Number(res.stdout.split(':')[2]);
  return (wwwGid = Number.isFinite(gid) && gid > 0 ? gid : 33);
}

export async function writeHtpasswd(account: AccountRow, dirId: number): Promise<string> {
  const users = all<{ username: string; password_hash: string }>('SELECT username, password_hash FROM files_privacy_users WHERE dir_id = ? ORDER BY username', dirId);
  const file = htpasswdPath(account.username, dirId);
  await sys.mkdir(path.posix.dirname(file), { mode: 0o750, owner: { uid: 0, gid: await www() } });
  await sys.writeFile(file, users.map((u) => `${u.username}:${u.password_hash}`).join('\n') + '\n', { mode: 0o640, owner: { uid: 0, gid: await www() } });
  return file;
}

export async function removeHtpasswd(account: AccountRow, dirId: number) {
  const file = htpasswdPath(account.username, dirId);
  if (await sys.exists(file)) await sys.remove(file);
}

export async function writeErrorPage(account: AccountRow, domainId: number, code: number, content: string) {
  const file = errorPageFile(account.username, domainId, code);
  await sys.mkdir(path.posix.dirname(file), { mode: 0o755, owner: 'root' });
  await sys.writeFile(file, content, { mode: 0o644, owner: 'root' });
}

export async function removeErrorPage(account: AccountRow, domainId: number, code: number) {
  const file = errorPageFile(account.username, domainId, code);
  if (await sys.exists(file)) await sys.remove(file);
}

// ------------------------------------------------------------------ apply helpers

/** Re-render all sites of the account; if nginx refuses, run `revert` and render again, then rethrow. */
export async function applyAccountWeb(account: AccountRow, revert?: () => void | Promise<void>) {
  try {
    await rebuildAccount(account.id);
  } catch (err) {
    if (revert) {
      await revert();
      await rebuildAccount(account.id).catch(() => {});
    }
    throw err;
  }
}

export async function applySiteWeb(domainId: number, revert?: () => void | Promise<void>) {
  try {
    await rebuildSite(domainId);
  } catch (err) {
    if (revert) {
      await revert();
      await rebuildSite(domainId).catch(() => {});
    }
    throw err;
  }
}

export const DEFAULT_ERROR_TITLES: Record<number, { id: string; en: string; desc_id: string; desc_en: string }> = {
  400: { id: 'Permintaan tidak valid', en: 'Bad request', desc_id: 'Server tidak dapat memproses permintaan Anda.', desc_en: 'The server could not understand your request.' },
  401: { id: 'Perlu login', en: 'Authorization required', desc_id: 'Anda perlu masuk untuk membuka halaman ini.', desc_en: 'You need to sign in to view this page.' },
  403: { id: 'Akses ditolak', en: 'Forbidden', desc_id: 'Anda tidak memiliki izin untuk membuka halaman ini.', desc_en: 'You do not have permission to view this page.' },
  404: { id: 'Halaman tidak ditemukan', en: 'Page not found', desc_id: 'Halaman yang Anda cari tidak ada atau sudah dipindahkan.', desc_en: 'The page you are looking for does not exist or has moved.' },
  500: { id: 'Terjadi kesalahan pada server', en: 'Internal server error', desc_id: 'Maaf, terjadi masalah di sisi kami. Silakan coba lagi nanti.', desc_en: 'Sorry, something went wrong on our side. Please try again later.' },
  502: { id: 'Gateway bermasalah', en: 'Bad gateway', desc_id: 'Server sedang sibuk atau tidak merespons. Coba lagi sebentar lagi.', desc_en: 'The server is busy or not responding. Try again shortly.' },
  503: { id: 'Layanan sedang tidak tersedia', en: 'Service unavailable', desc_id: 'Situs sedang dalam pemeliharaan atau kelebihan beban. Silakan kembali lagi nanti.', desc_en: 'The site is under maintenance or overloaded. Please come back later.' },
};

export function defaultErrorPage(code: number, domain: string): string {
  const t = DEFAULT_ERROR_TITLES[code];
  return `<!doctype html>
<html lang="id">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${code} - ${t.id}</title>
<style>body{font-family:system-ui,sans-serif;background:#f8fafc;color:#0f172a;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0}main{text-align:center;padding:2rem}h1{font-size:4rem;margin:0;color:#4f46e5}p{color:#475569}</style>
</head>
<body>
<main>
<h1>${code}</h1>
<h2>${t.id}</h2>
<p>${t.desc_id}</p>
<p><small>${t.en} &mdash; ${domain}</small></p>
<p><a href="/">Kembali ke beranda</a></p>
</main>
</body>
</html>
`;
}
