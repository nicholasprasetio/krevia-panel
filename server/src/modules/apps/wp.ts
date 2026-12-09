/**
 * WordPress manager: every operation is a wp-cli call run as the account user.
 * Sim mode: the same commands are recorded in system_commands and answered from a small state
 * machine kept in install.meta.wp, so the whole UI works without a real WordPress.
 */
import path from 'node:path';
import { all, insert, run } from '../../core/db.ts';
import { httpError } from '../../core/http.ts';
import { getSetting } from '../../core/settings.ts';
import { sys, SysError, type ExecResult } from '../../core/system.ts';
import type { AccountRow } from '../../core/types.ts';
import { randomPassword, randomToken, sha256, sqlDate } from '../../core/util.ts';
import { catalogApp, cmpVersion, targetVersion } from './catalog.ts';
import { AppError, asUser, extractJson, getInstall, metaOf, phpStr, phpVersionOfInstall, setMeta, siteUrl, userMkdir, userWriteFile, type InstallRow } from './util.ts';

// ---------------------------------------------------------------------------------------------
// sim state
// ---------------------------------------------------------------------------------------------
export interface WpItem {
  name: string;
  title: string;
  status: 'active' | 'inactive';
  version: string;
  update: 'available' | 'none';
  update_version: string | null;
  auto_update: 'on' | 'off';
}
export interface WpSim {
  version: string;
  siteurl: string;
  home: string;
  blogname: string;
  blog_public: boolean;
  users: { ID: number; user_login: string; user_email: string; roles: string }[];
  plugins: WpItem[];
  themes: WpItem[];
  maintenance: boolean;
  debug: boolean;
  debug_log: boolean;
  debug_display: boolean;
  auto_core: 'off' | 'minor' | 'all';
  db_mb: number;
  options: Record<string, string>;
}

const item = (name: string, title: string, version: string, status: WpItem['status'] = 'inactive'): WpItem => ({ name, title, status, version, update: 'none', update_version: null, auto_update: 'off' });

export function initialWpSim(row: Pick<InstallRow, 'app' | 'version' | 'title' | 'admin_user' | 'admin_email'>, url: string): WpSim {
  const woo = row.app === 'woocommerce';
  return {
    version: row.version,
    siteurl: url,
    home: url,
    blogname: row.title,
    blog_public: true,
    users: [{ ID: 1, user_login: row.admin_user ?? 'pemilik', user_email: row.admin_email ?? 'admin@example.com', roles: 'administrator' }],
    plugins: [item('akismet', 'Akismet Anti-spam: Spam Protection', '5.4'), ...(woo ? [item('woocommerce', 'WooCommerce', catalogApp('woocommerce')?.version ?? '10.4.0', 'active')] : [])],
    themes: [item('twentytwentyfive', 'Twenty Twenty-Five', '1.2', 'active'), item('twentytwentyfour', 'Twenty Twenty-Four', '1.3'), item('twentytwentythree', 'Twenty Twenty-Three', '1.6')],
    maintenance: false,
    debug: false,
    debug_log: false,
    debug_display: false,
    auto_core: 'minor',
    db_mb: 1.4,
    options: { timezone_string: getSetting<{ timezone: string }>('server').timezone || 'Asia/Jakarta', permalink_structure: '/%postname%/' },
  };
}

function simOf(row: InstallRow): WpSim {
  const w = metaOf(row).wp as WpSim | undefined;
  return w ?? initialWpSim(row, siteUrl(row));
}
function saveSim(id: number, st: WpSim) {
  setMeta(id, { wp: st });
}

// ---------------------------------------------------------------------------------------------
// wp-cli runner
// ---------------------------------------------------------------------------------------------
interface WpOpts {
  /** answer in sim mode (may mutate the state); returns stdout */
  sim?: (st: WpSim, row: InstallRow) => string | void;
  sensitive?: boolean;
  input?: string;
  /** do not load plugins/themes (faster and immune to broken plugins) */
  skipExt?: boolean;
  allowFail?: boolean;
  timeoutMs?: number;
}

export async function wp(account: AccountRow, row: InstallRow, args: string[], o: WpOpts = {}): Promise<ExecResult> {
  const php = phpVersionOfInstall(account, row);
  const full = [`--path=${row.directory}`, ...(o.skipExt ? ['--skip-plugins', '--skip-themes'] : []), ...args];
  try {
    return await asUser(account, 'wp', full, {
      cwd: row.directory,
      input: o.input,
      sensitive: o.sensitive,
      allowFail: o.allowFail,
      timeoutMs: o.timeoutMs ?? 300_000,
      env: { WP_CLI_PHP: `/usr/bin/php${php}`, WP_CLI_PHP_ARGS: '-d memory_limit=512M', WP_CLI_DISABLE_AUTO_CHECK_UPDATE: '1' },
      simulate: () => {
        const fresh = getInstall(row.id) ?? row;
        const st = simOf(fresh);
        const out = o.sim ? o.sim(st, fresh) : '';
        saveSim(row.id, st);
        return { stdout: out ?? '' };
      },
    });
  } catch (e) {
    if (e instanceof SysError) {
      const tail = String((e as any).stderr ?? e.message).split('\n').filter(Boolean).slice(-2).join(' ').slice(0, 300);
      throw httpError.server({ id: 'Perintah WP-CLI gagal. Pastikan situs berjalan normal (tidak ada plugin yang rusak).', en: 'The WP-CLI command failed. Make sure the site is healthy (no broken plugin).' }, { detail: tail });
    }
    throw e;
  }
}

const wpJson = async <T>(account: AccountRow, row: InstallRow, args: string[], o: WpOpts, fallback: T): Promise<T> => extractJson((await wp(account, row, args, o)).stdout, fallback);

// ---------------------------------------------------------------------------------------------
// wp-config.php helpers
// ---------------------------------------------------------------------------------------------
/** Sim only: reflect `wp config set` in the file so the sandbox looks real. */
async function patchConfigFile(account: AccountRow, row: InstallRow, name: string, value: string, raw: boolean) {
  const file = path.posix.join(row.directory, 'wp-config.php');
  const text = await sys.readFile(file);
  if (text === null) return;
  const lit = raw ? value : phpStr(value);
  const re = new RegExp(`define\\(\\s*'${name}'\\s*,[^;]*\\);`);
  const line = `define( '${name}', ${lit} );`;
  const next = re.test(text) ? text.replace(re, line) : text.replace(/\nif \( ! defined\( 'ABSPATH' \)/, `\n${line}\n\nif ( ! defined( 'ABSPATH' )`);
  await sys.writeFile(file, next, { mode: 0o640, owner: account.username });
}

export async function configSet(account: AccountRow, row: InstallRow, name: string, value: string, o: { raw?: boolean; sensitive?: boolean } = {}) {
  await wp(account, row, ['config', 'set', name, value, ...(o.raw ? ['--raw'] : [])], { skipExt: true, sensitive: o.sensitive });
  if (sys.isSim) await patchConfigFile(account, row, name, value, !!o.raw);
}

export async function configGet(account: AccountRow, row: InstallRow, name: string): Promise<string | null> {
  const r = await wp(account, row, ['config', 'get', name], {
    skipExt: true,
    allowFail: true,
    sim: (st) => (name === 'WP_DEBUG' ? String(st.debug) : name === 'WP_AUTO_UPDATE_CORE' ? (st.auto_core === 'all' ? 'true' : st.auto_core === 'off' ? 'false' : 'minor') : ''),
  });
  return r.code === 0 ? r.stdout.trim() : null;
}

// ---------------------------------------------------------------------------------------------
// read operations
// ---------------------------------------------------------------------------------------------
export async function listItems(account: AccountRow, row: InstallRow, kind: 'plugin' | 'theme'): Promise<WpItem[]> {
  const items = await wpJson<any[]>(account, row, [kind, 'list', '--fields=name,title,status,version,update,update_version,auto_update', '--format=json'], { sim: (st) => JSON.stringify(kind === 'plugin' ? st.plugins : st.themes) }, []);
  return items.map((i) => ({
    name: String(i.name),
    title: String(i.title || i.name),
    status: i.status === 'active' || i.status === 'active-network' ? 'active' : 'inactive',
    version: String(i.version ?? ''),
    update: i.update === 'available' ? 'available' : 'none',
    update_version: i.update_version ? String(i.update_version) : null,
    auto_update: i.auto_update === 'on' ? 'on' : 'off',
  }));
}

export async function adminUsers(account: AccountRow, row: InstallRow) {
  const users = await wpJson<any[]>(account, row, ['user', 'list', '--role=administrator', '--fields=ID,user_login,user_email', '--format=json'], { skipExt: true, sim: (st) => JSON.stringify(st.users.filter((u) => u.roles.split(',').includes('administrator'))) }, []);
  return users.map((u) => ({ id: Number(u.ID), username: String(u.user_login), email: String(u.user_email) }));
}

export async function coreUpdateAvailable(account: AccountRow, row: InstallRow): Promise<string | null> {
  if (sys.isSim) {
    const target = targetVersion(catalogApp('wordpress')!);
    return cmpVersion(target, simOf(row).version) > 0 ? target : null;
  }
  const upd = await wpJson<any[]>(account, row, ['core', 'check-update', '--format=json'], { skipExt: true }, []);
  return upd[0]?.version ? String(upd[0].version) : null;
}

export async function overview(account: AccountRow, row: InstallRow) {
  const opt = async (name: string, simVal: (st: WpSim) => string) => (await wp(account, row, ['option', 'get', name], { skipExt: true, allowFail: true, sim: simVal })).stdout.trim();
  const [version, siteurl, home, title, isPublic, plugins, themes, users, core, maint, debug, debugLog, debugDisplay, autoCore, db] = await Promise.all([
    wp(account, row, ['core', 'version'], { skipExt: true, sim: (st) => st.version }).then((r) => r.stdout.trim()),
    opt('siteurl', (st) => st.siteurl),
    opt('home', (st) => st.home),
    opt('blogname', (st) => st.blogname),
    opt('blog_public', (st) => (st.blog_public ? '1' : '0')),
    listItems(account, row, 'plugin'),
    listItems(account, row, 'theme'),
    adminUsers(account, row),
    coreUpdateAvailable(account, row),
    wp(account, row, ['maintenance-mode', 'status'], { skipExt: true, allowFail: true, sim: (st) => (st.maintenance ? 'Maintenance mode is active.' : 'Maintenance mode is not active.') }).then((r) => /is active/i.test(r.stdout) && !/not active/i.test(r.stdout)),
    configGet(account, row, 'WP_DEBUG').then((v) => v === 'true' || v === '1'),
    configGet(account, row, 'WP_DEBUG_LOG').then((v) => v === 'true' || v === '1' || (sys.isSim && !!simOf(row).debug_log)),
    configGet(account, row, 'WP_DEBUG_DISPLAY').then((v) => v === 'true' || v === '1' || (sys.isSim && !!simOf(row).debug_display)),
    configGet(account, row, 'WP_AUTO_UPDATE_CORE'),
    wp(account, row, ['db', 'size', '--size_format=mb'], { skipExt: true, allowFail: true, sim: (st) => String(st.db_mb) }).then((r) => Number(r.stdout.trim()) || 0),
  ]);
  const woo = plugins.find((p) => p.name === 'woocommerce');
  return {
    version,
    latest_version: core ?? version,
    core_update: core,
    site_url: siteurl,
    home_url: home,
    title,
    search_visible: isPublic !== '0',
    php_version: phpVersionOfInstall(account, row),
    db_size_mb: db,
    maintenance: maint,
    debug: { enabled: debug, log: debugLog, display: debugDisplay },
    auto_update: {
      core: autoCore === 'true' ? 'all' : autoCore === 'false' ? 'off' : 'minor',
      plugins: plugins.length > 0 && plugins.every((p) => p.auto_update === 'on'),
      themes: themes.length > 0 && themes.every((t) => t.auto_update === 'on'),
    },
    admins: users,
    plugins: { total: plugins.length, active: plugins.filter((p) => p.status === 'active').length, updates: plugins.filter((p) => p.update === 'available').length },
    themes: { total: themes.length, active: themes.find((t) => t.status === 'active')?.name ?? null, updates: themes.filter((t) => t.update === 'available').length },
    woocommerce: woo ? { version: woo.version, active: woo.status === 'active' } : null,
  };
}

// ---------------------------------------------------------------------------------------------
// plugins & themes
// ---------------------------------------------------------------------------------------------
export const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/;
const ACTIONS = ['activate', 'deactivate', 'update', 'delete', 'auto_update_on', 'auto_update_off'] as const;
export type ItemAction = (typeof ACTIONS)[number];
export const ITEM_ACTIONS = ACTIONS;

export async function itemAction(account: AccountRow, row: InstallRow, kind: 'plugin' | 'theme', action: ItemAction, names: string[]): Promise<{ done: string[] }> {
  const all = names.includes('*');
  const list = all ? (await listItems(account, row, kind)).map((i) => i.name) : names;
  if (!list.length) return { done: [] };
  const targets = action === 'update' && all ? ['--all'] : list;
  const forEach = (fn: (it: WpItem, st: WpSim) => void) => (st: WpSim) => {
    for (const it of kind === 'plugin' ? st.plugins : st.themes) if (list.includes(it.name)) fn(it, st);
  };
  const need = (st: WpSim) => {
    const have = new Set((kind === 'plugin' ? st.plugins : st.themes).map((i) => i.name));
    const missing = list.filter((n) => !have.has(n));
    if (missing.length) throw new AppError({ id: `${kind === 'plugin' ? 'Plugin' : 'Tema'} tidak ditemukan: ${missing.join(', ')}.`, en: `${kind === 'plugin' ? 'Plugin' : 'Theme'} not found: ${missing.join(', ')}.` });
  };
  const timeoutMs = action === 'update' ? 600_000 : 120_000;
  switch (action) {
    case 'activate':
      if (kind === 'theme' && list.length !== 1) throw httpError.badRequest({ id: 'Pilih satu tema untuk diaktifkan.', en: 'Pick exactly one theme to activate.' });
      await wp(account, row, [kind, 'activate', ...list], { timeoutMs, sim: (st) => { need(st); if (kind === 'theme') st.themes.forEach((t) => (t.status = t.name === list[0] ? 'active' : 'inactive')); else forEach((i) => (i.status = 'active'))(st); } });
      break;
    case 'deactivate':
      if (kind === 'theme') throw httpError.badRequest({ id: 'Tema tidak bisa dinonaktifkan; aktifkan tema lain.', en: 'A theme cannot be deactivated; activate another theme instead.' });
      await wp(account, row, [kind, 'deactivate', ...list], { timeoutMs, sim: (st) => { need(st); forEach((i) => (i.status = 'inactive'))(st); } });
      break;
    case 'update':
      await wp(account, row, [kind, 'update', ...targets], { timeoutMs, sim: (st) => { if (!all) need(st); forEach((i) => { if (i.update === 'available') { i.version = i.update_version ?? i.version; i.update = 'none'; i.update_version = null; } })(st); } });
      break;
    case 'delete': {
      if (kind === 'theme') {
        const cur = (await listItems(account, row, 'theme')).find((t) => t.status === 'active');
        if (cur && list.includes(cur.name)) throw httpError.badRequest({ id: 'Tema yang sedang aktif tidak bisa dihapus.', en: 'The active theme cannot be deleted.' });
      }
      if (kind === 'plugin') await wp(account, row, ['plugin', 'deactivate', ...list], { timeoutMs, allowFail: true, sim: (st) => forEach((i) => (i.status = 'inactive'))(st) });
      await wp(account, row, [kind, 'delete', ...list], { timeoutMs, sim: (st) => { need(st); const keep = (arr: WpItem[]) => arr.filter((i) => !list.includes(i.name)); if (kind === 'plugin') st.plugins = keep(st.plugins); else st.themes = keep(st.themes); } });
      break;
    }
    case 'auto_update_on':
    case 'auto_update_off':
      await wp(account, row, [kind, 'auto-updates', action === 'auto_update_on' ? 'enable' : 'disable', ...(all ? ['--all'] : list)], { timeoutMs, sim: (st) => { if (!all) need(st); forEach((i) => (i.auto_update = action === 'auto_update_on' ? 'on' : 'off'))(st); } });
      break;
  }
  return { done: list };
}

export async function installItem(account: AccountRow, row: InstallRow, kind: 'plugin' | 'theme', slug: string, activate: boolean) {
  const exists = (await listItems(account, row, kind)).some((i) => i.name === slug);
  if (exists) throw httpError.conflict({ id: `${kind === 'plugin' ? 'Plugin' : 'Tema'} "${slug}" sudah terpasang.`, en: `${kind === 'plugin' ? 'Plugin' : 'Theme'} "${slug}" is already installed.` });
  await wp(account, row, [kind, 'install', slug, ...(activate ? ['--activate'] : [])], {
    timeoutMs: 300_000,
    sim: (st) => {
      const it = item(slug, slug.split(/[-_.]/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' '), '1.0.0', activate ? 'active' : 'inactive');
      if (kind === 'plugin') st.plugins.push(it);
      else {
        if (activate) st.themes.forEach((t) => (t.status = 'inactive'));
        st.themes.push(it);
      }
    },
  });
}

// ---------------------------------------------------------------------------------------------
// maintenance / debug / auto-update / password / search-replace
// ---------------------------------------------------------------------------------------------
export async function setMaintenance(account: AccountRow, row: InstallRow, enabled: boolean) {
  await wp(account, row, ['maintenance-mode', enabled ? 'activate' : 'deactivate'], { skipExt: true, sim: (st) => void (st.maintenance = enabled) });
  if (sys.isSim) {
    const f = path.posix.join(row.directory, '.maintenance');
    if (enabled) await sys.writeFile(f, `<?php $upgrading = ${Math.floor(Date.now() / 1000)}; ?>\n`, { owner: account.username });
    else await sys.remove(f);
  }
}

export async function setDebug(account: AccountRow, row: InstallRow, v: { enabled: boolean; log?: boolean; display?: boolean }) {
  const log = v.enabled && (v.log ?? true);
  const display = v.enabled && (v.display ?? false);
  await configSet(account, row, 'WP_DEBUG', String(v.enabled), { raw: true });
  await configSet(account, row, 'WP_DEBUG_LOG', String(log), { raw: true });
  await configSet(account, row, 'WP_DEBUG_DISPLAY', String(display), { raw: true });
  if (sys.isSim) {
    const st = simOf(getInstall(row.id)!);
    st.debug = v.enabled;
    st.debug_log = log;
    st.debug_display = display;
    saveSim(row.id, st);
  }
  return { enabled: v.enabled, log, display };
}

export async function setAutoUpdate(account: AccountRow, row: InstallRow, v: { core?: 'off' | 'minor' | 'all'; plugins?: boolean; themes?: boolean }) {
  if (v.core) {
    await configSet(account, row, 'WP_AUTO_UPDATE_CORE', v.core === 'minor' ? 'minor' : v.core === 'all' ? 'true' : 'false', { raw: v.core !== 'minor' });
    if (sys.isSim) {
      const st = simOf(getInstall(row.id)!);
      st.auto_core = v.core;
      saveSim(row.id, st);
    }
  }
  if (v.plugins !== undefined) await itemAction(account, row, 'plugin', v.plugins ? 'auto_update_on' : 'auto_update_off', ['*']);
  if (v.themes !== undefined) await itemAction(account, row, 'theme', v.themes ? 'auto_update_on' : 'auto_update_off', ['*']);
  const o = await overview(account, row);
  run('UPDATE app_installs SET auto_update = ?, updated_at = datetime(\'now\') WHERE id = ?', o.auto_update.core !== 'off' || o.auto_update.plugins || o.auto_update.themes ? 1 : 0, row.id);
  return o.auto_update;
}

export async function resetPassword(account: AccountRow, row: InstallRow, username: string, password?: string) {
  const admins = await adminUsers(account, row);
  const target = admins.find((u) => u.username.toLowerCase() === username.toLowerCase());
  if (!target) throw httpError.notFound({ id: 'Pengguna administrator tidak ditemukan.', en: 'Administrator user not found.' });
  const pw = password ?? randomPassword(18);
  // the password goes through stdin (--prompt) so it never shows up in `ps`
  await wp(account, row, ['user', 'update', String(target.id), '--skip-email', '--prompt=user_pass'], { skipExt: true, input: `${pw}\n` });
  return { username: target.username, email: target.email, password: pw, generated: !password };
}

export async function searchReplace(account: AccountRow, row: InstallRow, from: string, to: string, dryRun: boolean) {
  const args = ['search-replace', from, to, '--all-tables', '--skip-columns=guid', '--report-changed-only', '--format=count', ...(dryRun ? ['--dry-run'] : [])];
  const r = await wp(account, row, args, {
    skipExt: true,
    timeoutMs: 900_000,
    sim: (st) => {
      // deterministic fake count so the UI has something to show
      const n = 7 + (parseInt(sha256(from + to).slice(0, 4), 16) % 90);
      if (!dryRun) {
        for (const k of ['siteurl', 'home'] as const) st[k] = st[k].split(from).join(to);
        st.db_mb = Math.round((st.db_mb + 0.01) * 100) / 100;
      }
      return String(n);
    },
  });
  return { replacements: Number(r.stdout.trim().split('\n').pop()) || 0, dry_run: dryRun };
}

// ---------------------------------------------------------------------------------------------
// one-click login (temporary mu-plugin, single use, 60 seconds)
// ---------------------------------------------------------------------------------------------
export const LOGIN_TTL_SECONDS = 60;

function loginPlugin(hash: string, expires: number, user: string): string {
  return `<?php
/**
 * Plugin Name: Krevia Panel one-click login
 * Description: Temporary single-use login created by Krevia Panel. Removes itself after use or expiry.
 */
add_action( 'init', function () {
\tif ( empty( $_GET['kp_login'] ) || ! is_string( $_GET['kp_login'] ) ) {
\t\tif ( time() > ${expires} ) { @unlink( __FILE__ ); }
\t\treturn;
\t}
\tif ( ! hash_equals( ${phpStr(hash)}, hash( 'sha256', $_GET['kp_login'] ) ) ) {
\t\treturn;
\t}
\t@unlink( __FILE__ ); // single use, whatever happens next
\tif ( time() > ${expires} ) {
\t\twp_die( 'Tautan login Krevia Panel sudah kedaluwarsa. Buat tautan baru dari panel. / The Krevia Panel login link has expired.', 'Kedaluwarsa', array( 'response' => 403 ) );
\t}
\t$user = get_user_by( 'login', ${phpStr(user)} );
\tif ( ! $user ) {
\t\twp_die( 'Pengguna tidak ditemukan. / User not found.', 'Error', array( 'response' => 404 ) );
\t}
\twp_set_current_user( $user->ID );
\twp_set_auth_cookie( $user->ID, false, is_ssl() );
\tdo_action( 'wp_login', $user->user_login, $user );
\twp_safe_redirect( admin_url() );
\texit;
}, 1 );
`;
}

export async function createLoginLink(account: AccountRow, row: InstallRow, username: string | undefined, createdBy: number | null) {
  const admins = await adminUsers(account, row);
  if (!admins.length) throw httpError.conflict({ id: 'Tidak ada pengguna administrator di situs ini.', en: 'This site has no administrator user.' });
  const wanted = username ?? row.admin_user ?? admins[0].username;
  const target = admins.find((u) => u.username.toLowerCase() === wanted.toLowerCase()) ?? (username ? null : admins[0]);
  if (!target) throw httpError.notFound({ id: 'Pengguna administrator tidak ditemukan.', en: 'Administrator user not found.' });
  const token = randomToken(32);
  const expires = Math.floor(Date.now() / 1000) + LOGIN_TTL_SECONDS;
  const dir = path.posix.join(row.directory, 'wp-content', 'mu-plugins');
  const file = path.posix.join(dir, `kp-login-${sha256(token).slice(0, 12)}.php`);
  // written as the account user (userWriteFile refuses symlinks that leave the home)
  await userMkdir(account, dir);
  await userWriteFile(account, file, loginPlugin(sha256(token), expires, target.username), 0o600);
  run('DELETE FROM app_login_tokens WHERE install_id = ? AND expires_at < ?', row.id, sqlDate());
  insert('app_login_tokens', { install_id: row.id, token_hash: sha256(token), file, wp_user: target.username, created_by: createdBy, expires_at: sqlDate(new Date(expires * 1000)) });
  const url = `${siteUrl(row)}/?kp_login=${token}`;
  return { url, user: target.username, expires_in: LOGIN_TTL_SECONDS, expires_at: sqlDate(new Date(expires * 1000)) };
}

/** Remove login plugins of expired tokens (timer), or of one install (delete). */
export async function purgeLoginTokens(installId?: number) {
  const rows = installId
    ? all<{ id: number; file: string }>('SELECT id, file FROM app_login_tokens WHERE install_id = ?', installId)
    : all<{ id: number; file: string }>('SELECT id, file FROM app_login_tokens WHERE expires_at < ?', sqlDate(new Date(Date.now() - 5_000)));
  for (const r of rows) {
    try {
      await sys.remove(r.file);
    } catch {
      /* already gone (single use) */
    }
    run('DELETE FROM app_login_tokens WHERE id = ?', r.id);
  }
}
