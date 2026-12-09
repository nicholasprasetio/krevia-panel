/**
 * Install / upgrade / delete / clone engine. Everything is written against `sys` so it works in both modes:
 *  - linux: real download (curl) + checksum + extract + wp-cli / php CLI / composer, all as the account user
 *  - sim:   the same commands are recorded in system_commands and a realistic file skeleton is written to the sandbox
 */
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { run } from '../../core/db.ts';
import { httpError } from '../../core/http.ts';
import type { JobContext } from '../../core/jobs.ts';
import { notify } from '../../core/notify.ts';
import { createDomain, deleteDomain, updateDomain, getDomain } from '../../core/provision.ts';
import { sys } from '../../core/system.ts';
import type { AccountRow, DomainRow } from '../../core/types.ts';
import { randomAlnum, randomPassword, sqlDate } from '../../core/util.ts';
import { auditSystem } from '../../core/audit.ts';
import { docrootOf } from '../../core/webserver.ts';
import { createDatabaseWithUser, dropDatabase, dumpDatabase, restoreDatabase, type CreatedDatabase, type DbEngine } from '../databases/service.ts';
import { cmpVersion, downloadUrl, overrideOf, targetVersion, versionApp, type CatalogApp } from './catalog.ts';
import { skeletonFor, wpConfig, type SkeletonCtx } from './skeleton.ts';
import {
  AppError, accountOf, appOf, asUser, domainRow, dropSecrets, errorText, getInstall, IGNORABLE, isWp, metaOf, nonEmptyEntries, phpCmd, phpVersionOfInstall, setMeta, siteUrl, stamp, takeSecrets, toMsg, touch,
  assertInsideHome, BACKUP_DIR, ensurePanelDirs, TMP_DIR, userMkdir, userReadFile, userRemove, userRename, userWriteFile, type InstallRow,
} from './util.ts';
import * as W from './wp.ts';

export const CACHE_DIR = '/var/cache/krevia/apps';
const CONFIG_FILES = ['wp-config.php', 'configuration.php', 'config.php', 'LocalSettings.php', '.env', 'app/config/parameters.php', 'config/config.ini.php', 'web/sites/default/settings.php'];

type Ctx = JobContext<{ installId: number; [k: string]: any }>;

// ---------------------------------------------------------------------------------------------
// small file helpers
// ---------------------------------------------------------------------------------------------
async function writeTree(account: AccountRow, dir: string, files: Record<string, string>) {
  for (const [rel, content] of Object.entries(files)) {
    const mode = CONFIG_FILES.includes(rel) ? 0o640 : 0o644;
    await sys.writeFile(path.posix.join(dir, rel), content, { mode, owner: account.username, mkdir: true });
  }
}

/** Recursive copy as the account user (linux: cp -a; sim: recorded + manual copy). */
export async function copyTree(account: AccountRow, from: string, to: string) {
  assertInsideHome(account, from);
  await userMkdir(account, to);
  await asUser(account, 'cp', ['-a', '--', `${from}/.`, to]);
  if (sys.isSim) await simCopy(account, from, to);
}
async function simCopy(account: AccountRow, from: string, to: string) {
  for (const name of await sys.readDir(from)) {
    const src = path.posix.join(from, name);
    const st = await sys.stat(src);
    if (st?.isDirectory()) {
      await sys.mkdir(path.posix.join(to, name), { owner: account.username });
      await simCopy(account, src, path.posix.join(to, name));
    } else {
      const data = await sys.readFile(src);
      if (data !== null) await sys.writeFile(path.posix.join(to, name), data, { owner: account.username, mkdir: true });
    }
  }
}

/** rm -rf as the account user: a symlink inside the tree is removed, never followed. */
async function removeTree(account: AccountRow, p: string) {
  await userRemove(account, p);
}

/** Names present in a directory (used to undo a failed install without touching foreign files). */
async function snapshot(dir: string): Promise<{ existed: boolean; names: Set<string> }> {
  const st = await sys.stat(dir);
  return { existed: !!st, names: new Set(st ? await sys.readDir(dir) : []) };
}

async function rollbackFiles(account: AccountRow, dir: string, snap: { existed: boolean; names: Set<string> }, ctx: Ctx) {
  try {
    if (!snap.existed) return void (await removeTree(account, dir).catch(() => {}));
    for (const n of await sys.readDir(dir)) {
      if (!snap.names.has(n) && !IGNORABLE.has(n)) await removeTree(account, path.posix.join(dir, n));
    }
    for (const n of snap.names) {
      if (n.includes('.kp-bak-')) {
        const orig = n.replace(/\.kp-bak-\d+$/, '');
        if (!(await sys.exists(path.posix.join(dir, orig)))) await userRename(account, path.posix.join(dir, n), path.posix.join(dir, orig));
      }
    }
  } catch (e) {
    ctx.log(`Peringatan: gagal membersihkan berkas (${errorText(e)})`);
  }
}

// ---------------------------------------------------------------------------------------------
// download + checksum (linux)
// ---------------------------------------------------------------------------------------------
async function hashFile(file: string, algo: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash(algo);
    fs.createReadStream(sys.path(file)).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
  });
}

async function curlText(url: string): Promise<string | null> {
  const r = await sys.exec('curl', ['--fail', '--silent', '--show-error', '--location', '--proto', '=https', '--proto-redir', '=https', '--max-time', '60', url], { allowFail: true });
  return r.code === 0 ? r.stdout : null;
}

const EXT: Record<string, string> = { 'tar.gz': '.tar.gz', 'tar.bz2': '.tar.bz2', zip: '.zip' };

/** True for loopback, private, link-local, CGNAT, multicast, reserved and unspecified addresses (v4, v6, v4-mapped). */
export function isPrivateIp(ip: string): boolean {
  const mapped = /^::(?:ffff:(?:0{1,4}:)?)?(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) ip = mapped[1];
  // v4-mapped / v4-compatible written in hex (::ffff:7f00:1, ::7f00:1) and NAT64 (64:ff9b::/96) carry an IPv4 address too
  const hex = /^(?:::ffff:|::|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(ip);
  if (hex) {
    const hi = parseInt(hex[1], 16);
    const lo = parseInt(hex[2], 16);
    ip = `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  }
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19));
  }
  if (net.isIPv6(ip)) {
    const v = ip.toLowerCase();
    return v === '::' || v === '::1' || /^f[cd]/.test(v) || /^fe[89ab]/.test(v) || v.startsWith('ff') || /^2001:0?db8:/.test(v) || v.startsWith('64:ff9b:');
  }
  return true;
}

/** Resolve a mirror host NOW (DNS may have changed since it was validated) and return a public address to pin curl to. */
export async function resolvePublicHost(host: string, lookup: (h: string) => Promise<{ address: string }[]> = (h) => dns.lookup(h, { all: true })): Promise<string> {
  const bare = host.replace(/^\[|\]$/g, '');
  const addrs = net.isIP(bare) ? [{ address: bare }] : await lookup(bare).catch(() => []);
  if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) {
    throw new AppError({ id: `Host mirror ${host} tidak menuju alamat publik. Unduhan dibatalkan.`, en: `The mirror host ${host} does not resolve to a public address. The download was cancelled.` });
  }
  return addrs[0].address;
}

export async function ensureArchive(app: CatalogApp, version: string, ctx: Ctx): Promise<string> {
  const dl = app.download!;
  const src = downloadUrl(app, version)!;
  if (!/^https:\/\/[^\s'"]+$/i.test(src.url)) throw new AppError({ id: 'URL unduhan harus memakai HTTPS.', en: 'The download URL must use HTTPS.' });
  // an admin-configured mirror is untrusted until proven: a checksum is mandatory (fail closed)
  if (src.mirror && !src.sha256) throw new AppError({ id: 'Mirror unduhan wajib memiliki SHA-256. Unduhan dibatalkan.', en: 'A download mirror requires a SHA-256 checksum. The download was cancelled.' });
  // the cache is shared by every account: its key covers the URL and the pinned checksum
  const key = crypto.createHash('sha256').update(`${src.url}|${src.sha256 ?? ''}`).digest('hex').slice(0, 12);
  const dest = `${CACHE_DIR}/${app.key}-${version}-${key}${EXT[dl.format]}`;
  await sys.mkdir(CACHE_DIR, { mode: 0o755 });
  const cached = await sys.stat(dest);
  if (cached && cached.size > 1024) {
    ctx.log(`Memakai berkas dari cache: ${path.posix.basename(dest)}`);
    return dest;
  }
  // old downloads that could not be verified are never reused: drop them
  for (const f of await sys.readDir(CACHE_DIR).catch(() => [] as string[])) {
    if (f.includes('.unverified-')) {
      const st = await sys.stat(`${CACHE_DIR}/${f}`);
      if (st && Date.now() - st.mtimeMs > 3600_000) await sys.remove(`${CACHE_DIR}/${f}`).catch(() => undefined);
    }
  }
  const part = `${dest}.part`;
  ctx.log(`Mengunduh ${src.url}`);
  const curlArgs = ['--fail', '--silent', '--show-error', '--proto', '=https', '--proto-redir', '=https', '--retry', '3', '--retry-delay', '2', '--connect-timeout', '20', '--max-time', '1800', '--output', part];
  if (src.mirror) {
    // pin the connection to an address validated right now and refuse redirects (they could point at internal hosts)
    const u = new URL(src.url);
    if (!sys.isSim) curlArgs.push('--resolve', `${u.hostname}:${u.port || 443}:${await resolvePublicHost(u.hostname)}`);
  } else {
    curlArgs.push('--location');
  }
  await sys.exec('curl', [...curlArgs, src.url], { timeoutMs: 1_900_000 });
  const algo = dl.checksum_algo ?? 'sha256';
  let expected = src.sha256?.toLowerCase();
  if (!expected && src.checksum_url) {
    const text = await curlText(src.checksum_url);
    const m = text?.match(/[0-9a-f]{32,128}/i);
    if (m) expected = m[0].toLowerCase();
    else ctx.log('Peringatan: berkas checksum resmi tidak tersedia, verifikasi dilewati.');
  }
  let final = dest;
  if (expected) {
    const actual = await hashFile(part, expected.length === 128 ? 'sha512' : expected.length === 40 ? 'sha1' : expected.length === 32 ? 'md5' : algo);
    if (actual !== expected) {
      await sys.remove(part);
      throw new AppError({ id: 'Checksum berkas unduhan tidak cocok. Instalasi dibatalkan demi keamanan; coba lagi nanti atau hubungi administrator.', en: 'The download checksum does not match. Installation was cancelled for safety; try again later or contact the administrator.' });
    }
    ctx.log(`Checksum ${algo} cocok.`);
  } else {
    // nothing to verify against: use it for THIS installation only, never enter the shared cache
    ctx.log('Peringatan: tidak ada checksum untuk diverifikasi; berkas tidak disimpan di cache bersama.');
    final = `${dest}.unverified-${randomAlnum(8)}`;
  }
  await sys.chmod(part, 0o644);
  await sys.rename(part, final);
  return final;
}

/** Extract an archive into a temp folder of the account and return the package root. */
async function extractToTemp(account: AccountRow, app: CatalogApp, archive: string): Promise<{ root: string; tmp: string }> {
  const dl = app.download!;
  const tmp = `${account.home_dir}/.kp-tmp/${randomAlnum(10)}`;
  await userMkdir(account, tmp, 0o700);
  if (dl.format === 'zip') await asUser(account, 'unzip', ['-q', '-o', archive, '-d', tmp]);
  else await asUser(account, 'tar', ['-xf', archive, '-C', tmp, '--no-same-owner']);
  let root = tmp;
  for (let i = 0; i < dl.strip; i++) {
    const entries = await sys.readDir(root);
    const dir = entries.length === 1 ? entries[0] : entries.find((e) => !e.includes('.'));
    if (!dir) throw new AppError({ id: 'Isi arsip tidak sesuai harapan.', en: 'The archive layout is not what was expected.' });
    root = path.posix.join(root, dir);
  }
  if (dl.inner_zip) {
    const inner = path.posix.join(root, dl.inner_zip);
    const out = `${tmp}/inner`;
    await userMkdir(account, out, 0o700);
    await asUser(account, 'unzip', ['-q', '-o', inner, '-d', out]);
    root = out;
  }
  if (dl.subdir) root = path.posix.join(root, dl.subdir);
  return { root, tmp };
}

// ---------------------------------------------------------------------------------------------
// helpers shared by install / upgrade
// ---------------------------------------------------------------------------------------------
interface Env {
  account: AccountRow;
  row: InstallRow;
  app: CatalogApp;
  dir: string;
  url: string;
  php: string;
  version: string;
  db: CreatedDatabase | null;
  dbPrefix: string;
  adminPassword: string;
  dataroot: string;
  ctx: Ctx;
}

const lang2 = (l: string) => l.split('_')[0] || 'en';

function skeletonCtx(env: Env, version: string): SkeletonCtx {
  const { row, db } = env;
  return {
    app: row.app, version, url: env.url, title: row.title, adminUser: row.admin_user ?? 'admin', adminEmail: row.admin_email ?? 'admin@example.com', language: row.language,
    dbEngine: row.db_engine, db: db ? { name: db.database, user: db.username, password: db.password, host: db.host, prefix: env.dbPrefix } : null,
    home: env.account.home_dir, directory: env.dir, dataroot: env.dataroot, phpVersion: env.php,
  };
}

const php = (env: Env, args: string[], o: { sensitive?: boolean; input?: string; timeoutMs?: number } = {}) =>
  asUser(env.account, phpCmd(env.php), ['-d', 'memory_limit=512M', ...args], { cwd: env.dir, ...o });
const wpx = (env: Env, args: string[], sensitive = false, input?: string) => W.wp(env.account, env.row, args, { skipExt: true, sensitive, input, timeoutMs: 600_000 });
const composer = (env: Env, args: string[], cwd = env.dir) => asUser(env.account, 'composer', [...args, '--no-interaction', '--no-progress'], { cwd, timeoutMs: 1_800_000, env: { COMPOSER_MEMORY_LIMIT: '-1' } });

/** dotenv value: single quotes are literal in phpdotenv (no ${VAR} expansion); fall back to escaped double quotes. */
export function envValue(v: string): string {
  if (/^[A-Za-z0-9_.:\/@+-]*$/.test(v)) return v;
  if (!v.includes("'")) return `'${v}'`;
  return `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\$/g, '\\$')}"`;
}

async function patchEnvFile(env: Env, vars: Record<string, string>) {
  const file = path.posix.join(env.dir, '.env');
  let text = (await userReadFile(env.account, file))?.text ?? '';
  for (const [k, v] of Object.entries(vars)) {
    if (/[\r\n\0]/.test(v)) throw new AppError({ id: 'Nilai konfigurasi tidak boleh berisi baris baru.', en: 'Configuration values cannot contain line breaks.' });
    const line = `${k}=${envValue(v)}`;
    const re = new RegExp(`^#?\\s*${k}=.*$`, 'm');
    text = re.test(text) ? text.replace(re, () => line) : `${text.replace(/\n?$/, '\n')}${line}\n`;
  }
  await userWriteFile(env.account, file, text, 0o640);
}

// ---------------------------------------------------------------------------------------------
// fetch the application files
// ---------------------------------------------------------------------------------------------
async function fetchFiles(env: Env) {
  const { app, account, dir, ctx } = env;
  if (sys.isSim) {
    ctx.log(`(simulasi) Menulis kerangka berkas ${app.name} ${env.version}`);
    const sk = skeletonFor(skeletonCtx(env, env.version));
    await writeTree(account, dir, sk.files);
    return;
  }
  if (app.installer === 'wpcli') {
    // WooCommerce = WordPress + plugin: only a WordPress pin selects the core version
    const pinned = overrideOf('wordpress')?.version;
    await wpx(env, ['core', 'download', `--locale=${env.row.language}`, ...(pinned ? [`--version=${pinned}`] : []), '--force']);
    return;
  }
  if (app.installer === 'archive') {
    const archive = await ensureArchive(app, env.version, ctx);
    ctx.progress(35, 'Mengekstrak berkas…');
    const { root, tmp } = await extractToTemp(account, app, archive);
    try {
      await asUser(account, 'cp', ['-a', '--', `${root}/.`, dir]);
    } finally {
      await userRemove(account, tmp).catch(() => {});
    }
    return;
  }
  // composer
  const tmp = `${account.home_dir}/.kp-tmp/${randomAlnum(10)}`;
  await userMkdir(account, path.posix.dirname(tmp), 0o700);
  try {
    ctx.log(`composer create-project ${app.composer!.package}`);
    await composer(env, ['create-project', `${app.composer!.package}:${app.composer!.constraint}`, tmp], account.home_dir);
    await asUser(account, 'cp', ['-a', '--', `${tmp}/.`, dir]);
  } finally {
    await userRemove(account, tmp).catch(() => {});
  }
}

// ---------------------------------------------------------------------------------------------
// configure the application (database connection + admin user)
// ---------------------------------------------------------------------------------------------
async function configure(env: Env) {
  const { app, row, db, ctx, url } = env;
  const dbName = db?.database ?? '';
  const dbUser = db?.username ?? '';
  const dbPass = db?.password ?? '';
  const host = db?.host ?? 'localhost';
  const admin = row.admin_user ?? 'admin';
  const email = row.admin_email ?? '';
  const pw = env.adminPassword;
  const pg = row.db_engine === 'postgresql';
  switch (app.key) {
    case 'wordpress':
    case 'woocommerce': {
      // secrets go through stdin (--prompt) so they never show up in `ps`
      await wpx(env, ['config', 'create', `--dbname=${dbName}`, `--dbuser=${dbUser}`, `--dbhost=${host}`, `--dbprefix=${env.dbPrefix}`, '--dbcharset=utf8mb4', `--locale=${row.language}`, '--force', '--prompt=dbpass'], false, `${dbPass}\n`);
      await wpx(env, ['core', 'install', `--url=${url}`, `--title=${row.title}`, `--admin_user=${admin}`, `--admin_email=${email}`, '--skip-email', '--prompt=admin_password'], false, `${pw}\n`);
      await wpx(env, ['config', 'set', 'WP_AUTO_UPDATE_CORE', 'minor']);
      await wpx(env, ['option', 'update', 'timezone_string', 'Asia/Jakarta']);
      await wpx(env, ['rewrite', 'structure', '/%postname%/']);
      await wpx(env, ['plugin', 'delete', 'hello']).catch(() => {});
      if (app.key === 'woocommerce') {
        ctx.progress(80, 'Memasang WooCommerce…');
        await W.wp(env.account, row, ['plugin', 'install', 'woocommerce', '--activate'], { skipExt: true, timeoutMs: 600_000 });
        for (const [k, v] of [['woocommerce_currency', 'IDR'], ['woocommerce_default_country', 'ID:JK'], ['woocommerce_price_num_decimals', '0'], ['woocommerce_price_thousand_sep', '.'], ['woocommerce_price_decimal_sep', ',']]) await W.wp(env.account, row, ['option', 'update', k, v], { skipExt: true });
      }
      return;
    }
    case 'joomla':
      await php(env, ['installation/joomla.php', 'install', `--site-name=${row.title}`, `--admin-user=${admin}`, `--admin-username=${admin}`, `--admin-password=${pw}`, `--admin-email=${email}`, `--db-type=${pg ? 'pgsql' : 'mysqli'}`, `--db-host=${host}`, `--db-name=${dbName}`, `--db-user=${dbUser}`, `--db-pass=${dbPass}`, `--db-prefix=${env.dbPrefix}`, '--db-encryption=0', '--no-interaction'], { sensitive: true });
      await userRemove(env.account, path.posix.join(env.dir, 'installation'));
      return;
    case 'phpbb': {
      const u = new URL(url);
      const cfg = `${env.account.home_dir}/.kp-tmp/phpbb-${row.id}.yml`;
      const yml = `installer:\n  admin:\n    name: ${JSON.stringify(admin)}\n    password: ${JSON.stringify(pw)}\n    email: ${JSON.stringify(email)}\n  board:\n    lang: en\n    name: ${JSON.stringify(row.title)}\n    description: ""\n  database:\n    dbms: ${pg ? 'postgres' : 'mysqli'}\n    dbhost: ${JSON.stringify(host)}\n    dbport: ""\n    dbuser: ${JSON.stringify(dbUser)}\n    dbpasswd: ${JSON.stringify(dbPass)}\n    dbname: ${JSON.stringify(dbName)}\n    table_prefix: ${JSON.stringify(env.dbPrefix)}\n  email:\n    enabled: false\n    smtp_delivery: false\n    smtp_host: ""\n    smtp_port: 25\n    smtp_auth: PLAIN\n    smtp_user: ""\n    smtp_pass: ""\n  server:\n    cookie_secure: ${u.protocol === 'https:'}\n    server_protocol: "${u.protocol}//"\n    force_server_vars: false\n    server_name: ${JSON.stringify(u.hostname)}\n    server_port: ${u.protocol === 'https:' ? 443 : 80}\n    script_path: ${JSON.stringify(u.pathname.replace(/\/$/, '') || '/')}\n  extensions: []\n`;
      await userWriteFile(env.account, cfg, yml, 0o600);
      try {
        await php(env, ['install/phpbbcli.php', 'install', cfg], { sensitive: true });
      } finally {
        await userRemove(env.account, cfg).catch(() => {});
      }
      await userRemove(env.account, path.posix.join(env.dir, 'install'));
      return;
    }
    case 'mediawiki':
      await php(env, ['maintenance/run.php', 'install', `--dbtype=${pg ? 'postgres' : 'mysql'}`, `--dbserver=${host}`, `--dbname=${dbName}`, `--dbuser=${dbUser}`, `--dbpass=${dbPass}`, `--installdbuser=${dbUser}`, `--installdbpass=${dbPass}`, `--dbprefix=${env.dbPrefix}`, `--server=${new URL(url).origin}`, `--scriptpath=${new URL(url).pathname.replace(/\/$/, '')}`, `--lang=${lang2(row.language)}`, `--pass=${pw}`, `--confpath=${env.dir}`, row.title, admin], { sensitive: true });
      return;
    case 'matomo': {
      const ini = `; <?php exit; ?> DO NOT REMOVE THIS LINE\n[database]\nhost = "${host}"\nusername = "${dbUser}"\npassword = "${dbPass}"\ndbname = "${dbName}"\ntables_prefix = "${env.dbPrefix}"\nadapter = "PDO\\MYSQL"\ncharset = "utf8mb4"\n`;
      await userWriteFile(env.account, path.posix.join(env.dir, 'config/config.ini.php'), ini, 0o640);
      return;
    }
    case 'grav':
      await php(env, ['bin/plugin', 'login', 'new-user', '-u', admin, '-p', pw, '-e', email, '-P', 'b', '-N', admin, '-t', 'Administrator'], { sensitive: true });
      return;
    case 'opencart':
      await php(env, ['install/cli_install.php', 'install', `--db_hostname=${host}`, `--db_username=${dbUser}`, `--db_password=${dbPass}`, `--db_database=${dbName}`, '--db_driver=mysqli', '--db_port=3306', `--db_prefix=${env.dbPrefix}`, `--username=${admin}`, `--password=${pw}`, `--email=${email}`, `--http_server=${url}/`], { sensitive: true });
      await userRemove(env.account, path.posix.join(env.dir, 'install'));
      return;
    case 'prestashop': {
      const u = new URL(url);
      await php(env, ['install/index_cli.php', `--domain=${u.host}`, `--base_uri=${u.pathname.replace(/\/?$/, '/')}`, `--db_server=${host}`, `--db_name=${dbName}`, `--db_user=${dbUser}`, `--db_password=${dbPass}`, `--prefix=${env.dbPrefix}`, `--email=${email}`, `--password=${pw}`, '--firstname=Admin', '--lastname=Toko', `--language=${lang2(row.language)}`, '--country=id', `--name=${row.title}`, `--ssl=${u.protocol === 'https:' ? 1 : 0}`, '--newsletter=0', '--send_email=0'], { sensitive: true, timeoutMs: 900_000 });
      await userRemove(env.account, path.posix.join(env.dir, 'install'));
      const adminDir = `admin${randomAlnum(6)}`;
      if (await sys.exists(path.posix.join(env.dir, 'admin'))) await userRename(env.account, path.posix.join(env.dir, 'admin'), path.posix.join(env.dir, adminDir));
      setMeta(row.id, { admin_path: `/${adminDir}/` });
      return;
    }
    case 'moodle':
      await userMkdir(env.account, env.dataroot, 0o750);
      await php(env, ['admin/cli/install.php', '--lang=en', `--wwwroot=${url}`, `--dataroot=${env.dataroot}`, `--dbtype=${pg ? 'pgsql' : 'mariadb'}`, `--dbhost=${host}`, `--dbname=${dbName}`, `--dbuser=${dbUser}`, `--dbpass=${dbPass}`, `--prefix=${env.dbPrefix}`, `--fullname=${row.title}`, `--shortname=${row.title.slice(0, 30)}`, `--adminuser=${admin}`, `--adminpass=${pw}`, `--adminemail=${email}`, '--agree-license', '--non-interactive'], { sensitive: true, timeoutMs: 1_800_000 });
      return;
    case 'drupal':
      await composer(env, ['require', 'drush/drush']);
      await php(env, ['vendor/bin/drush', 'site:install', 'standard', `--db-url=${pg ? 'pgsql' : 'mysql'}://${encodeURIComponent(dbUser)}:${encodeURIComponent(dbPass)}@${host}/${dbName}`, `--account-name=${admin}`, `--account-pass=${pw}`, `--account-mail=${email}`, `--site-name=${row.title}`, '-y'], { sensitive: true, timeoutMs: 1_800_000 });
      return;
    case 'laravel':
      await patchEnvFile(env, { APP_NAME: row.title, APP_URL: url, APP_ENV: 'production', APP_DEBUG: 'false', DB_CONNECTION: pg ? 'pgsql' : 'mysql', DB_HOST: '127.0.0.1', DB_PORT: String(db?.port ?? 3306), DB_DATABASE: dbName, DB_USERNAME: dbUser, DB_PASSWORD: dbPass });
      await php(env, ['artisan', 'key:generate', '--force']);
      await php(env, ['artisan', 'migrate', '--force']);
      return;
  }
}

async function lockDown(env: Env) {
  const { account, dir } = env;
  await asUser(account, 'chmod', ['-R', 'u=rwX,go=rX', dir]);
  for (const f of CONFIG_FILES) {
    const p = path.posix.join(dir, f);
    if (await sys.exists(p)) await asUser(account, 'chmod', ['0640', p]);
  }
}

// ---------------------------------------------------------------------------------------------
// INSTALL
// ---------------------------------------------------------------------------------------------
export async function runInstall(ctx: Ctx) {
  const row0 = getInstall(ctx.payload.installId);
  if (!row0) throw new Error('install row missing');
  const account = accountOf(row0);
  const app = appOf(row0);
  const sec = takeSecrets(row0.id);
  const rollbacks: (() => Promise<void>)[] = [];
  const snap = await snapshot(row0.directory);
  try {
    if (app.has_admin && !sec?.adminPassword) throw new AppError({ id: 'Panel dimulai ulang sebelum instalasi selesai, sehingga kata sandi admin hilang. Silakan ulangi instalasi.', en: 'The panel restarted before the installation finished, so the admin password was lost. Please install again.' });
    let row = row0;
    const url = siteUrl(row);
    const php_ = phpVersionOfInstall(account, row);
    const env: Env = { account, row, app, dir: row.directory, url, php: php_, version: row.version, db: null, dbPrefix: '', adminPassword: sec?.adminPassword ?? '', dataroot: `${account.home_dir}/moodledata-${row.id}`, ctx };

    ctx.progress(5, 'Memeriksa folder tujuan…');
    assertInsideHome(account, row.directory);
    await userMkdir(account, row.directory);
    for (const p of ['index.html', 'index.htm']) {
      const f = path.posix.join(row.directory, p);
      if (await sys.exists(f)) {
        await userRename(account, f, `${f}.kp-bak-${Date.now()}`);
        ctx.log(`${p} lama disimpan sebagai cadangan.`);
      }
    }

    if (app.db_engines.length) {
      ctx.progress(10, 'Membuat database…');
      const engine = (row.db_engine ?? app.db_engines[0]) as DbEngine;
      env.db = await createDatabaseWithUser(account, { engine, nameHint: app.key === 'wordpress' || app.key === 'woocommerce' ? 'wp' : app.key.slice(0, 8) });
      const created = env.db;
      rollbacks.push(() => dropDatabase(account, created.engine, created.database, { dropUsers: true }));
      env.dbPrefix = app.installer === 'wpcli' ? `wp${randomAlnum(3)}_` : `${app.key.slice(0, 3)}${randomAlnum(2)}_`;
      touch(row.id, { db_engine: engine, db_name: created.database, db_user: created.username, db_prefix: env.dbPrefix });
      row = getInstall(row.id)!;
      env.row = row;
      ctx.log(`Database ${created.database} dibuat.`);
    }

    ctx.progress(20, `Mengunduh dan memasang berkas ${app.name}…`);
    await fetchFiles(env);

    ctx.progress(60, 'Mengonfigurasi aplikasi…');
    await configure(env);

    // WordPress knows its real version; the others use what the archive was named after
    if (isWp(row)) {
      const v = (await W.wp(account, row, ['core', 'version'], { skipExt: true, sim: (st) => st.version })).stdout.trim();
      if (/^\d+(\.\d+){1,3}$/.test(v)) env.version = v;
    }

    ctx.progress(85, 'Mengatur izin berkas…');
    await lockDown(env);

    // apps served from a sub folder (public/, web/)
    const meta: Record<string, any> = { installed_version: env.version };
    if (app.webroot_subdir) {
      const d = domainRow(row.domain_id);
      if (d) {
        const from = d.document_root || 'public_html';
        const to = `${from.replace(/\/+$/, '')}/${app.webroot_subdir}`;
        await updateDomain(account, d, { document_root: to });
        rollbacks.push(async () => void (await updateDomain(account, getDomain(d.id) ?? d, { document_root: from })));
        meta.docroot = { domain_id: d.id, from, to };
        ctx.log(`Document root diubah ke ${to}.`);
      }
    }
    if (app.key === 'moodle') meta.dataroot = env.dataroot;
    if (isWp(row)) meta.wp = undefined; // sim state is created lazily
    setMeta(row.id, { ...meta, notes: app.notes });

    touch(row.id, { status: 'ready', version: env.version, error: null });
    ctx.progress(100, 'Selesai');
    auditSystem('apps.install.done', { accountId: account.id, target: `${row.domain}/${row.path}`, details: { app: app.key, version: env.version } });
    notify(account.owner_id, { level: 'success', title: `${app.name} berhasil dipasang`, body: `${siteUrl(row)} siap digunakan.`, link: `/hosting/${account.id}/apps` });
    return { installId: row.id, url: siteUrl(row), version: env.version };
  } catch (e) {
    ctx.log(`GAGAL: ${errorText(e)}`);
    for (const fn of rollbacks.reverse()) await fn().catch((er) => ctx.log(`Rollback gagal: ${errorText(er)}`));
    await rollbackFiles(account, row0.directory, snap, ctx);
    if (app.key === 'moodle') await userRemove(account, `${account.home_dir}/moodledata-${row0.id}`).catch(() => {});
    touch(row0.id, { status: 'failed', error: JSON.stringify(toMsg(e)), db_name: null, db_user: null });
    auditSystem('apps.install.failed', { accountId: account.id, target: `${row0.domain}/${row0.path}`, details: { app: app.key, error: errorText(e) } });
    notify(account.owner_id, { level: 'danger', title: `Instalasi ${app.name} gagal`, body: toMsg(e).id, link: `/hosting/${account.id}/apps` });
    throw e;
  } finally {
    dropSecrets(row0.id);
  }
}

// ---------------------------------------------------------------------------------------------
// BACKUP (before upgrades)
// ---------------------------------------------------------------------------------------------
interface BackupInfo {
  id: string;
  /** files.tar.gz lives here (account home, written by the account user) */
  dir: string;
  /** db.sql + backup.json live here (panel-owned, root only) */
  panel_dir: string;
  version: string;
  created_at: string;
  has_db: boolean;
}

export const userBackupRoot = (account: AccountRow, installId: number) => `${account.home_dir}/.krevia/app-backups/${installId}`;
export const panelBackupRoot = (installId: number) => `${BACKUP_DIR}/${installId}`;

/** Remove every upgrade backup of an installation (home part as the user, panel part as root). */
export async function removeBackups(account: AccountRow | null, installId: number) {
  if (account) await userRemove(account, userBackupRoot(account, installId)).catch(() => {});
  await sys.remove(panelBackupRoot(installId), { recursive: true }).catch(() => {});
}

async function backupInstall(env: Env): Promise<BackupInfo> {
  const { account, row, ctx } = env;
  const id = stamp();
  const dir = `${userBackupRoot(account, row.id)}/${id}`;
  const panelDir = `${panelBackupRoot(row.id)}/${id}`;
  await userMkdir(account, `${account.home_dir}/.krevia`, 0o700);
  await userMkdir(account, dir, 0o700);
  await ensurePanelDirs();
  await sys.mkdir(panelDir, { mode: 0o700 });
  ctx.log('Mencadangkan berkas…');
  await asUser(account, 'tar', ['-czf', `${dir}/files.tar.gz`, '-C', row.directory, '.'], { timeoutMs: 1_800_000 });
  let hasDb = false;
  if (row.db_name && row.db_engine) {
    ctx.log('Mencadangkan database…');
    await dumpDatabase(account, row.db_engine as DbEngine, row.db_name, `${panelDir}/db.sql`);
    hasDb = true;
  }
  const info: BackupInfo = { id, dir, panel_dir: panelDir, version: row.version, created_at: sqlDate(), has_db: hasDb };
  await sys.writeFile(`${panelDir}/backup.json`, JSON.stringify({ ...info, app: row.app, domain: row.domain, path: row.path }, null, 2), { mode: 0o600 });
  // keep the two newest backups only
  const all = (await sys.readDir(panelBackupRoot(row.id))).filter((n) => /^\d{14}$/.test(n)).sort();
  for (const old of all.slice(0, Math.max(0, all.length - 2))) {
    await sys.remove(`${panelBackupRoot(row.id)}/${old}`, { recursive: true }).catch(() => {});
    await userRemove(account, `${userBackupRoot(account, row.id)}/${old}`).catch(() => {});
  }
  return info;
}

/** Backups listed from the panel-owned metadata (never parsed from user-writable files). */
export async function listBackups(installId: number) {
  const root = panelBackupRoot(installId);
  const out: { id: string; version: string; created_at: string; has_db: boolean }[] = [];
  try {
    for (const n of (await sys.readDir(root)).filter((x) => /^\d{14}$/.test(x)).sort().reverse()) {
      const raw = await sys.readFile(`${root}/${n}/backup.json`);
      let j: any = null;
      try {
        j = raw ? JSON.parse(raw.toString()) : null;
      } catch {
        j = null;
      }
      if (j) out.push({ id: String(j.id), version: String(j.version), created_at: String(j.created_at), has_db: !!j.has_db });
    }
  } catch {
    /* no backups yet */
  }
  return out;
}

async function restoreBackup(env: Env, b: BackupInfo) {
  const { account, row, ctx } = env;
  ctx.log('Mengembalikan cadangan…');
  for (const n of await sys.readDir(row.directory)) if (!IGNORABLE.has(n)) await removeTree(account, path.posix.join(row.directory, n));
  await asUser(account, 'tar', ['-xzf', `${b.dir}/files.tar.gz`, '-C', row.directory, '--no-same-owner'], { timeoutMs: 1_800_000 });
  if (sys.isSim) ctx.log('(simulasi) berkas dikembalikan.');
  if (b.has_db && row.db_name && row.db_engine) await restoreDatabase(account, row.db_engine as DbEngine, row.db_name, `${b.panel_dir}/db.sql`);
}

// ---------------------------------------------------------------------------------------------
// UPGRADE
// ---------------------------------------------------------------------------------------------
async function postUpgrade(env: Env) {
  const { app } = env;
  switch (app.key) {
    case 'joomla': await php(env, ['cli/joomla.php', 'core:update'], { timeoutMs: 900_000 }); break;
    case 'mediawiki': await php(env, ['maintenance/run.php', 'update', '--quick'], { timeoutMs: 900_000 }); break;
    case 'phpbb':
      await userRemove(env.account, path.posix.join(env.dir, 'install')).catch(() => {});
      await php(env, ['bin/phpbbcli.php', 'db:migrate', '--safe-mode'], { timeoutMs: 900_000 });
      await php(env, ['bin/phpbbcli.php', 'cache:purge']);
      break;
    case 'matomo': await php(env, ['console', 'core:update', '--yes'], { timeoutMs: 900_000 }); break;
    case 'moodle': await php(env, ['admin/cli/upgrade.php', '--non-interactive'], { timeoutMs: 1_800_000 }); break;
    case 'grav': await php(env, ['bin/grav', 'clear-cache']); break;
    case 'drupal':
      await composer(env, ['update', 'drupal/core-*', '--with-all-dependencies']);
      await php(env, ['vendor/bin/drush', 'updatedb', '-y'], { timeoutMs: 900_000 });
      await php(env, ['vendor/bin/drush', 'cache:rebuild']);
      break;
    case 'laravel':
      await composer(env, ['update']);
      await php(env, ['artisan', 'migrate', '--force']);
      await php(env, ['artisan', 'optimize:clear']);
      break;
  }
}

export async function runUpgrade(ctx: Ctx) {
  const row = getInstall(ctx.payload.installId);
  if (!row) throw new Error('install row missing');
  const account = accountOf(row);
  const app = appOf(row);
  const doBackup = ctx.payload.backup !== false;
  const target = String(ctx.payload.target || targetVersion(versionApp(app)));
  const env: Env = { account, row, app, dir: row.directory, url: siteUrl(row), php: phpVersionOfInstall(account, row), version: target, db: null, dbPrefix: row.db_prefix ?? '', adminPassword: '', dataroot: metaOf(row).dataroot ?? '', ctx };
  let backup: BackupInfo | null = null;
  try {
    if (!app.upgradable) throw new AppError({ id: `${app.name} diperbarui lewat panel adminnya sendiri.`, en: `${app.name} is upgraded through its own admin panel.` });
    if (cmpVersion(target, row.version) <= 0 && !ctx.payload.force) throw new AppError({ id: 'Aplikasi sudah memakai versi terbaru.', en: 'The application is already on the latest version.' });
    ctx.progress(5, 'Memeriksa kompatibilitas…');
    if (doBackup) {
      ctx.progress(10, 'Membuat cadangan sebelum memperbarui…');
      backup = await backupInstall(env);
      setMeta(row.id, { last_backup: backup });
    }
    ctx.progress(35, `Memperbarui ke ${target}…`);
    let newVersion = target;
    if (isWp(row)) {
      await W.wp(account, row, ['core', 'update', `--version=${target}`, '--force'], { skipExt: true, timeoutMs: 900_000, sim: (st) => void (st.version = target) });
      await W.wp(account, row, ['core', 'update-db'], { skipExt: true, allowFail: true });
      await W.wp(account, row, ['language', 'core', 'update'], { skipExt: true, allowFail: true });
      if (row.app === 'woocommerce') await W.itemAction(account, row, 'plugin', 'update', ['woocommerce']).catch((e) => ctx.log(`WooCommerce: ${errorText(e)}`));
      if (sys.isSim) await sys.writeFile(path.posix.join(row.directory, 'wp-includes/version.php'), `<?php\n$wp_version = '${target}';\n$wp_db_version = 60717;\n$required_php_version = '7.4';\n`, { owner: account.username });
      newVersion = (await W.wp(account, row, ['core', 'version'], { skipExt: true, sim: (st) => st.version })).stdout.trim() || target;
    } else if (app.installer === 'archive') {
      if (sys.isSim) {
        const sk = skeletonFor(skeletonCtx(env, target));
        const keep = (rel: string) => app.preserve.some((p) => rel === p || rel.startsWith(`${p}/`));
        await writeTree(account, row.directory, Object.fromEntries(Object.entries(sk.files).filter(([rel]) => !keep(rel))));
        await asUser(account, 'tar', ['-xf', '<archive>', '-C', '<tmp>'], { cwd: row.directory });
      } else {
        const archive = await ensureArchive(app, target, ctx);
        const { root, tmp } = await extractToTemp(account, app, archive);
        try {
          for (const p of app.preserve) await userRemove(account, path.posix.join(root, p)).catch(() => {});
          await asUser(account, 'cp', ['-a', '--', `${root}/.`, row.directory]);
        } finally {
          await userRemove(account, tmp).catch(() => {});
        }
      }
      ctx.progress(70, 'Menjalankan pembaruan database…');
      await postUpgrade(env);
    } else {
      if (sys.isSim) {
        const sk = skeletonFor(skeletonCtx(env, target));
        const keep = (rel: string) => app.preserve.some((p) => rel === p || rel.startsWith(`${p}/`)) || rel === 'composer.json';
        await writeTree(account, row.directory, Object.fromEntries(Object.entries(sk.files).filter(([rel]) => !keep(rel))));
      }
      ctx.progress(70, 'Menjalankan composer update…');
      await postUpgrade(env);
    }
    await lockDown(env);
    touch(row.id, { status: 'ready', version: newVersion, error: null, last_upgraded_at: sqlDate() });
    ctx.progress(100, 'Selesai');
    auditSystem('apps.upgrade.done', { accountId: account.id, target: `${row.domain}/${row.path}`, details: { app: app.key, from: row.version, to: newVersion } });
    notify(account.owner_id, { level: 'success', title: `${app.name} diperbarui`, body: `${row.domain} sekarang memakai versi ${newVersion}.`, link: `/hosting/${account.id}/apps` });
    return { from: row.version, to: newVersion, backup: backup?.id ?? null };
  } catch (e) {
    ctx.log(`GAGAL: ${errorText(e)}`);
    let restored = false;
    if (backup) {
      try {
        await restoreBackup(env, backup);
        restored = true;
      } catch (er) {
        ctx.log(`Pengembalian cadangan gagal: ${errorText(er)}`);
      }
    }
    const m = toMsg(e);
    const note = backup ? (restored ? { id: ' Situs sudah dikembalikan ke versi sebelumnya.', en: ' The site was restored to the previous version.' } : { id: ` Pengembalian otomatis gagal; cadangan ada di ${backup.dir}.`, en: ` Automatic restore failed; the backup is in ${backup.dir}.` }) : { id: '', en: '' };
    touch(row.id, { status: backup && !restored ? 'failed' : 'ready', error: JSON.stringify({ id: m.id + note.id, en: m.en + note.en }) });
    notify(account.owner_id, { level: 'danger', title: `Pembaruan ${app.name} gagal`, body: m.id + note.id, link: `/hosting/${account.id}/apps` });
    throw e;
  }
}

// ---------------------------------------------------------------------------------------------
// DELETE
// ---------------------------------------------------------------------------------------------
export async function runDelete(ctx: Ctx) {
  const row = getInstall(ctx.payload.installId);
  if (!row) return { ok: true };
  const account = accountOf(row);
  const app = appOf(row);
  const deleteFiles = ctx.payload.delete_files !== false;
  const deleteDb = ctx.payload.delete_database !== false;
  try {
    await W.purgeLoginTokens(row.id);
    if (deleteFiles) {
      ctx.progress(20, 'Menghapus berkas…');
      assertInsideHome(account, row.directory);
      const docroot = domainRow(row.domain_id) ? docrootOf(account, domainRow(row.domain_id)!) : null;
      const meta = metaOf(row);
      if (row.path || (docroot && row.directory !== docroot && row.directory !== path.posix.join(docroot, ''))) {
        // dedicated folder: remove it completely
        if (row.directory !== account.home_dir) await removeTree(account, row.directory);
      } else {
        // domain root: empty it but keep the folder and .well-known/cgi-bin (SSL validation)
        for (const n of await sys.readDir(row.directory)) if (!IGNORABLE.has(n)) await removeTree(account, path.posix.join(row.directory, n));
      }
      if (meta.dataroot) await removeTree(account, meta.dataroot).catch(() => {});
      await removeBackups(account, row.id);
      if (meta.docroot) {
        const d = getDomain(meta.docroot.domain_id);
        if (d) await updateDomain(account, d, { document_root: meta.docroot.from }).catch((e) => ctx.log(`Document root: ${errorText(e)}`));
      }
    }
    if (!deleteFiles) await sys.remove(panelBackupRoot(row.id), { recursive: true }).catch(() => {});
    if (deleteDb && row.db_name && row.db_engine) {
      ctx.progress(60, 'Menghapus database…');
      await dropDatabase(account, row.db_engine as DbEngine, row.db_name, { dropUsers: true });
      touch(row.id, { db_name: null, db_user: null });
    }
    const meta = metaOf(row);
    if (meta.created_domain_id && ctx.payload.delete_domain !== false) {
      const d = getDomain(meta.created_domain_id);
      if (d) {
        const droot = docrootOf(account, d);
        await deleteDomain(account, d, { deleteFiles: false }).catch((e) => ctx.log(`Subdomain: ${errorText(e)}`));
        // the (now empty) folder of a subdomain this install created (staging) goes too - removed as the account user
        if (deleteFiles && droot !== account.home_dir && droot !== path.posix.join(account.home_dir, 'public_html')) {
          try {
            assertInsideHome(account, droot);
            await removeTree(account, droot);
          } catch (e) {
            ctx.log(`Folder: ${errorText(e)}`);
          }
        }
      }
    }
    run('DELETE FROM app_installs WHERE id = ?', row.id);
    ctx.progress(100, 'Selesai');
    auditSystem('apps.delete.done', { accountId: account.id, target: `${row.domain}/${row.path}`, details: { app: app.key, files: deleteFiles, database: deleteDb } });
    return { ok: true };
  } catch (e) {
    touch(row.id, { status: 'failed', error: JSON.stringify(toMsg(e)) });
    notify(account.owner_id, { level: 'danger', title: `Penghapusan ${app.name} gagal`, body: toMsg(e).id, link: `/hosting/${account.id}/apps` });
    throw e;
  }
}

// ---------------------------------------------------------------------------------------------
// CLONE to a staging subdomain (WordPress)
// ---------------------------------------------------------------------------------------------
export async function runClone(ctx: Ctx) {
  const stg = getInstall(ctx.payload.installId);
  if (!stg) throw new Error('staging row missing');
  const src = getInstall(Number(stg.staging_of));
  if (!src) throw new Error('source row missing');
  const account = accountOf(stg);
  const rollbacks: (() => Promise<void>)[] = [];
  const dir = stg.directory;
  const snap = await snapshot(dir);
  try {
    ctx.progress(10, 'Menyalin berkas…');
    await copyTree(account, src.directory, dir);
    ctx.progress(40, 'Menyalin database…');
    const created = await createDatabaseWithUser(account, { engine: 'mysql', nameHint: 'stg' });
    rollbacks.push(() => dropDatabase(account, 'mysql', created.database, { dropUsers: true }));
    // panel-owned temp dir: root never writes the dump through a path the account user controls
    await ensurePanelDirs();
    const dump = `${TMP_DIR}/clone-${stg.id}-${randomAlnum(12)}.sql`;
    try {
      await dumpDatabase(account, src.db_engine as DbEngine, src.db_name!, dump);
      await restoreDatabase(account, 'mysql', created.database, dump);
    } finally {
      await sys.remove(dump).catch(() => {});
    }
    touch(stg.id, { db_engine: 'mysql', db_name: created.database, db_user: created.username, db_prefix: src.db_prefix });
    const row = getInstall(stg.id)!;
    ctx.progress(65, 'Mengarahkan staging ke database baru…');
    await W.configSet(account, row, 'DB_NAME', created.database, { sensitive: true });
    await W.configSet(account, row, 'DB_USER', created.username, { sensitive: true });
    await W.configSet(account, row, 'DB_PASSWORD', created.password, { sensitive: true });
    await W.configSet(account, row, 'WP_ENVIRONMENT_TYPE', 'staging');
    const oldUrl = siteUrl(src);
    const newUrl = siteUrl(row);
    // in sim mode the copied meta carries the source state: re-initialise it for the staging site
    if (sys.isSim) setMeta(row.id, { wp: { ...(metaOf(src).wp ?? {}), siteurl: newUrl, home: newUrl, blogname: `[Staging] ${src.title}`, blog_public: false } });
    ctx.progress(80, 'Mengganti URL di database…');
    await W.searchReplace(account, row, oldUrl, newUrl, false);
    await W.wp(account, row, ['option', 'update', 'blog_public', '0'], { skipExt: true });
    await W.wp(account, row, ['option', 'update', 'blogname', `[Staging] ${src.title}`], { skipExt: true });
    touch(stg.id, { status: 'ready', version: src.version, error: null });
    ctx.progress(100, 'Selesai');
    auditSystem('apps.staging.done', { accountId: account.id, target: stg.domain, details: { source: src.id } });
    notify(account.owner_id, { level: 'success', title: 'Situs staging siap', body: `${newUrl} adalah salinan ${src.domain}. Mesin pencari diblokir.`, link: `/hosting/${account.id}/apps` });
    return { stagingId: stg.id, url: newUrl };
  } catch (e) {
    ctx.log(`GAGAL: ${errorText(e)}`);
    for (const fn of rollbacks.reverse()) await fn().catch(() => {});
    await rollbackFiles(account, dir, snap, ctx);
    touch(stg.id, { status: 'failed', error: JSON.stringify(toMsg(e)), db_name: null, db_user: null });
    notify(account.owner_id, { level: 'danger', title: 'Pembuatan staging gagal', body: toMsg(e).id, link: `/hosting/${account.id}/apps` });
    throw e;
  }
}

export { wpConfig, createDomain, httpError };
export type { DomainRow };
