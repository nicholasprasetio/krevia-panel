/**
 * Hosting account & domain lifecycle (the WHM "Account Functions" engine).
 *
 * Every function here performs the system work through `sys` (sandboxed in sim mode),
 * keeps SQLite in sync and emits lifecycle events so feature modules (mail, databases,
 * FTP, SSL, ...) can provision or clean up their own resources.
 */
import path from 'node:path';
import { all, get, insert, json, run, update } from './db.ts';
import * as dns from './dns.ts';
import { assertDomainAssignable } from './domain-policy.ts';
import { emit, type EmitError } from './events.ts';
import { accountLimits } from './features.ts';
import { badRequest, conflict } from './http.ts';
import { escapeHtml } from './notify.ts';
import { getSetting, usablePhpDefault, type ServerSettings } from './settings.ts';
import { RESERVED_USERNAMES } from './validators.ts';
import { sys, SysError, UnsafeTenantPathError } from './system.ts';
import type { AccountRow, DomainRow } from './types.ts';
import { docrootOf, rebuildAccount, rebuildPools, rebuildSite, removeAccountWeb, removeSite, siteOf } from './webserver.ts';

export interface CreateAccountInput {
  username: string;
  domain: string;
  ownerId: number;
  resellerId: number | null;
  packageId: number | null;
  password: string;
  phpVersion?: string;
  ipAddress?: string;
  shellAccess?: boolean;
  notes?: string | null;
  /** Skip the domain registration policy (blocklist, reserved names). Only super-admin routes and seeds pass true. */
  skipPolicy?: boolean;
}

/** Group of accounts WITHOUT shell access; the sshd drop-in (deploy/lib/configure.sh) forbids forwarding/tty for it. */
export const NOSHELL_GROUP = 'kp-noshell';

/** Does this name already exist as an OS user or group? (always false in sim mode) */
async function osNameTaken(name: string): Promise<boolean> {
  if (!sys.isLinux) return false;
  const u = await sys.exec('getent', ['passwd', name], { allowFail: true });
  if (u.code === 0 && u.stdout.trim()) return true;
  const g = await sys.exec('getent', ['group', name], { allowFail: true });
  return g.code === 0 && !!g.stdout.trim();
}

/** Put the account into / take it out of the no-shell group that the sshd drop-in restricts. */
async function syncShellGroup(username: string, shell: boolean, accountId: number) {
  if (shell) {
    await sys.exec('gpasswd', ['--delete', username, NOSHELL_GROUP], { accountId, allowFail: true });
  } else {
    await sys.exec('groupadd', ['--force', NOSHELL_GROUP], { accountId });
    await sys.exec('usermod', ['--append', '--groups', NOSHELL_GROUP, username], { accountId });
  }
}

export function getAccount(id: number): AccountRow | undefined {
  return get<AccountRow>('SELECT * FROM accounts WHERE id = ?', id);
}

export function getDomain(id: number): DomainRow | undefined {
  return get<DomainRow>('SELECT * FROM domains WHERE id = ?', id);
}

function welcomePage(domain: string): string {
  const b = getSetting('branding');
  const d = escapeHtml(domain);
  return `<!doctype html>
<html lang="id">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${d} — siap digunakan</title>
<style>
  *{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:linear-gradient(160deg,#14263e,#1f3d66);font:16px/1.6 system-ui,-apple-system,Segoe UI,sans-serif;color:#17263a}
  .card{background:#fff;max-width:560px;margin:24px;padding:40px;border-radius:20px;box-shadow:0 20px 60px rgba(0,0,0,.25)}
  h1{margin:0 0 8px;font-size:28px}p{color:#47576a}code{background:#eef2f7;padding:2px 6px;border-radius:6px}
  .badge{display:inline-block;background:#e7f6ee;color:#11623b;font-weight:700;padding:4px 12px;border-radius:999px;font-size:13px;margin-bottom:16px}
  footer{margin-top:24px;font-size:13px;color:#8090a3}
</style>
</head>
<body>
<div class="card">
  <span class="badge">● Online</span>
  <h1>${d} sudah aktif!</h1>
  <p>Hosting Anda siap. Unggah file website ke folder <code>public_html</code> melalui <strong>File Manager</strong> atau <strong>FTP</strong>, atau pasang WordPress dengan sekali klik dari panel.</p>
  <p style="font-size:14px">Your hosting is ready. Upload your website into <code>public_html</code> or install an app from the control panel.</p>
  <footer>Dihosting oleh ${escapeHtml(b.company_name)} · ${escapeHtml(b.panel_name)}</footer>
</div>
</body>
</html>
`;
}

/**
 * Create (or re-own) a document root. The folder is user-chosen and the tenant owns everything around it, so in linux mode
 * sys.mkdir/sys.writeFile refuse a symlink that leads out of the home (N17: `~/x -> /etc` plus "document root = x" used to
 * make root chmod/chown /etc itself).
 */
async function createDocroot(account: AccountRow, docroot: string, domain: string) {
  try {
    await sys.mkdir(docroot, { mode: 0o2750, owner: sys.isLinux ? { uid: account.uid ?? 0, gid: await wwwDataGid() } : undefined });
    const index = path.posix.join(docroot, 'index.html');
    if (!(await sys.exists(index)) && !(await sys.exists(path.posix.join(docroot, 'index.php')))) {
      await sys.writeFile(index, welcomePage(domain), { mode: 0o644, owner: account.username });
    }
  } catch (err) {
    // a link out of the home, or `mkdir -p` (run as the account) refused because the path leads somewhere the account cannot write
    if (err instanceof UnsafeTenantPathError || (err instanceof SysError && err.command.startsWith('mkdir '))) {
      throw conflict({
        id: 'Folder dokumen tidak boleh berupa atau melewati tautan (symlink) yang mengarah ke luar akun. Pilih folder biasa di dalam home.',
        en: 'The document root must not be or pass through a symbolic link that leads outside the account. Choose a regular folder inside the home.',
      });
    }
    throw err;
  }
}

/**
 * Linux: after a restore/import copied files into the home as the account user, every web document root must be
 * `user:www-data 2750` again (the copy carried the staging group and dropped the setgid bit, so nginx could not read it).
 * The directory is opened O_NOFOLLOW and the open fd is verified to live inside the real home before fchown/fchmod,
 * so a tenant-planted symlink can never make this root-run step touch anything outside the account.
 */
export async function repairDocrootPerms(account: AccountRow): Promise<void> {
  if (!sys.isLinux || account.uid === null) return;
  const { constants } = await import('node:fs');
  const fsp = await import('node:fs/promises');
  const gid = await wwwDataGid();
  const homeReal = await fsp.realpath(account.home_dir).catch(() => null);
  if (!homeReal) return;
  const roots = new Set<string>();
  for (const d of all<DomainRow>('SELECT * FROM domains WHERE account_id = ?', account.id)) roots.add(docrootOf(account, d));
  for (const root of roots) {
    if (root === account.home_dir || !root.startsWith(account.home_dir + '/')) continue;
    let fh: Awaited<ReturnType<typeof fsp.open>> | null = null;
    try {
      fh = await fsp.open(root, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      const real = await fsp.realpath(`/proc/self/fd/${fh.fd}`);
      if (!real.startsWith(homeReal + '/')) continue;
      await fh.chown(account.uid, gid);
      await fh.chmod(0o2750);
    } catch {
      /* docroot missing or replaced by a link: nothing to repair */
    } finally {
      await fh?.close().catch(() => {});
    }
  }
}

let wwwGid: number | null = null;
async function wwwDataGid(): Promise<number> {
  if (wwwGid !== null) return wwwGid;
  if (!sys.isLinux) return 0;
  const r = await sys.exec('getent', ['group', 'www-data'], { allowFail: true });
  wwwGid = Number(r.stdout.split(':')[2]) || 33;
  return wwwGid;
}

/** Disk quota + systemd slice limits for the account's Linux user. */
export async function applyResourceLimits(account: AccountRow) {
  const limits = accountLimits(account);
  const diskKb = limits.disk_mb > 0 ? limits.disk_mb * 1024 : 0;
  const inodes = limits.inodes > 0 ? limits.inodes : 0;
  await sys.exec('setquota', ['-u', account.username, String(diskKb), String(diskKb), String(inodes), String(inodes), '-a'], {
    allowFail: true,
    accountId: account.id,
  });
  if (account.uid !== null || sys.isSim) {
    const uid = account.uid ?? 0;
    const lines = ['# Managed by Krevia Panel', '[Slice]'];
    if (limits.cpu_percent > 0) lines.push(`CPUQuota=${limits.cpu_percent}%`);
    if (limits.memory_mb > 0) lines.push(`MemoryMax=${limits.memory_mb}M`);
    if (limits.max_processes > 0) lines.push(`TasksMax=${limits.max_processes}`);
    if (limits.io_weight > 0) lines.push(`IOWeight=${Math.max(1, Math.min(10000, limits.io_weight))}`);
    await sys.writeFile(`/etc/systemd/system/user-${uid}.slice.d/50-krevia.conf`, lines.join('\n') + '\n', { mode: 0o644 });
    await sys.exec('systemctl', ['daemon-reload'], { allowFail: true, accountId: account.id });
  }
}

/** Create a hosting account: Linux user, home, primary domain, DNS zone, web server config. */
export async function createAccount(input: CreateAccountInput): Promise<{ account: AccountRow; warnings: EmitError[] }> {
  const s = getSetting<ServerSettings>('server');
  const domainName = input.domain.toLowerCase();
  if (!input.skipPolicy) assertDomainAssignable(null, domainName);
  // Never adopt (and later roll back with userdel -r) an OS user or group that already exists.
  if (RESERVED_USERNAMES.has(input.username) || input.username.startsWith('systemd') || (await osNameTaken(input.username))) {
    throw conflict({ id: `Nama pengguna sistem "${input.username}" sudah dipakai atau dicadangkan oleh sistem.`, en: `System username "${input.username}" is already in use or reserved by the system.` });
  }
  if (get('SELECT id FROM accounts WHERE username = ?', input.username)) {
    throw conflict({ id: `Nama pengguna sistem "${input.username}" sudah dipakai.`, en: `System username "${input.username}" is already taken.` });
  }
  if (get('SELECT id FROM domains WHERE name = ?', domainName)) {
    throw conflict({ id: `Domain ${domainName} sudah terdaftar di server ini.`, en: `Domain ${domainName} already exists on this server.` });
  }
  // honour the package's PHP restriction: the server default (8.4) may not be offered by the package or installed (restore-account / cPanel import call this directly)
  const pkgPhp = input.packageId ? json<string[]>(get<{ php_versions: string }>('SELECT php_versions FROM packages WHERE id = ?', input.packageId)?.php_versions, []).filter((v) => s.php_versions.includes(v)) : [];
  // unspecified shell access follows the package (as the accounts service does) - restore-account / cPanel import call this directly
  const wantShell = input.shellAccess ?? !!(input.packageId && get<{ shell_access: number }>('SELECT shell_access FROM packages WHERE id = ?', input.packageId)?.shell_access);
  const phpVersion =
    input.phpVersion && s.php_versions.includes(input.phpVersion) && (!pkgPhp.length || pkgPhp.includes(input.phpVersion))
      ? input.phpVersion
      : usablePhpDefault(s, pkgPhp);
  const home = sys.homeOf(input.username);
  const ip = input.ipAddress || s.ip_address;
  const accountId = insert('accounts', {
    username: input.username,
    owner_id: input.ownerId,
    reseller_id: input.resellerId,
    package_id: input.packageId,
    primary_domain: domainName,
    status: 'provisioning',
    home_dir: home,
    ip_address: ip,
    php_version: phpVersion,
    shell_access: wantShell ? 1 : 0,
    notes: input.notes ?? null,
  });
  let account = getAccount(accountId)!;
  const gecos = `Krevia ${domainName}`;
  let userAdded = false;
  try {
    // 1. Linux user
    const shell = wantShell ? '/bin/bash' : '/usr/sbin/nologin';
    try {
      await sys.exec('useradd', ['--create-home', '--home-dir', home, '--shell', shell, '--user-group', '--comment', gecos, input.username], { accountId });
      userAdded = true;
    } catch (e) {
      // useradd can fail after creating the user (home/mail spool): it is ours only if it carries our comment
      const r = await sys.exec('getent', ['passwd', input.username], { allowFail: true, simulate: () => ({ code: 2 }) });
      if (sys.isLinux && r.code === 0 && r.stdout.split(':')[4] === gecos && Number(r.stdout.split(':')[2]) >= 1000) userAdded = true;
      throw e;
    }
    await syncShellGroup(input.username, wantShell, accountId);
    await sys.exec('chpasswd', [], { input: `${input.username}:${input.password}\n`, accountId, sensitive: true });
    sys.forgetOwner(input.username);
    const ids = await sys.ids(input.username);
    update('accounts', accountId, { uid: sys.isLinux ? ids.uid : 1000 + accountId, gid: sys.isLinux ? ids.gid : 1000 + accountId });
    account = getAccount(accountId)!;

    // 2. Home layout
    await sys.mkdir(home, { mode: 0o711, owner: input.username });
    for (const [dir, mode] of [['logs', 0o750], ['tmp', 0o700], ['.krevia', 0o700], ['backups', 0o700]] as const) {
      await sys.mkdir(path.posix.join(home, dir), { mode, owner: input.username });
    }
    await createDocroot(account, path.posix.join(home, 'public_html'), domainName);
    await applyResourceLimits(account);

    // 3. Primary domain + DNS + web
    const domainId = insert('domains', { account_id: accountId, name: domainName, type: 'primary', document_root: 'public_html' });
    await dns.createZone(domainName, accountId, { ip });
    await rebuildAccount(accountId);

    update('accounts', accountId, { status: 'active' });
    account = getAccount(accountId)!;
    const domain = getDomain(domainId)!;
    const warnings = [
      ...(await emit('account.created', { account, password: input.password })),
      ...(await emit('domain.created', { domain, account })),
    ];
    return { account, warnings };
  } catch (err) {
    // best-effort rollback
    try {
      await removeAccountWeb(account);
      const zone = dns.getZoneByName(domainName);
      if (zone && zone.account_id === accountId) await dns.deleteZone(zone.id);
      // only remove what THIS run created: a pre-existing OS user is never touched
      if (userAdded) {
        await sys.exec('userdel', ['-r', input.username], { allowFail: true, accountId });
        if (sys.isSim) await sys.remove(home, { recursive: true });
      }
    } catch {
      /* ignore rollback errors */
    }
    run('DELETE FROM accounts WHERE id = ?', accountId);
    throw err;
  }
}

export async function suspendAccount(account: AccountRow, reason: string): Promise<EmitError[]> {
  update('accounts', account.id, { status: 'suspended', suspend_reason: reason, suspended_at: new Date().toISOString().slice(0, 19).replace('T', ' ') });
  await sys.exec('usermod', ['--lock', account.username], { accountId: account.id, allowFail: true });
  // --lock only disables the password: sshd (UsePAM yes) still accepts public keys, so also expire the account (pam_acct_mgmt then denies ssh/cron/su).
  await sys.exec('usermod', ['--expiredate', '1', account.username], { accountId: account.id, allowFail: true });
  await sys.exec('pkill', ['-KILL', '-u', account.username], { accountId: account.id, allowFail: true });
  const fresh = getAccount(account.id)!;
  await rebuildAccount(account.id);
  return emit('account.suspended', { account: fresh, reason });
}

export async function unsuspendAccount(account: AccountRow): Promise<EmitError[]> {
  update('accounts', account.id, { status: 'active', suspend_reason: null, suspended_at: null });
  await sys.exec('usermod', ['--unlock', account.username], { accountId: account.id, allowFail: true });
  await sys.exec('usermod', ['--expiredate', '', account.username], { accountId: account.id, allowFail: true });
  const fresh = getAccount(account.id)!;
  await rebuildAccount(account.id);
  return emit('account.unsuspended', { account: fresh });
}

export async function terminateAccount(account: AccountRow): Promise<EmitError[]> {
  const warnings = await emit('account.deleting', { account });
  await removeAccountWeb(account);
  for (const z of all<{ id: number }>('SELECT id FROM dns_zones WHERE account_id = ?', account.id)) {
    await dns.deleteZone(z.id);
  }
  if (account.uid !== null) await sys.remove(`/etc/systemd/system/user-${account.uid}.slice.d/50-krevia.conf`);
  await sys.exec('pkill', ['-KILL', '-u', account.username], { accountId: account.id, allowFail: true });
  await sys.exec('userdel', ['--remove', account.username], { accountId: account.id, allowFail: true });
  if (sys.isSim || (await sys.exists(account.home_dir))) await sys.remove(account.home_dir, { recursive: true });
  sys.forgetOwner(account.username);
  run('DELETE FROM accounts WHERE id = ?', account.id);
  warnings.push(...(await emit('account.deleted', { account })));
  return warnings;
}

export async function changePackage(account: AccountRow, packageId: number | null): Promise<EmitError[]> {
  const old = account.package_id;
  update('accounts', account.id, { package_id: packageId });
  const fresh = getAccount(account.id)!;
  await applyResourceLimits(fresh);
  await rebuildPools(fresh);
  return emit('account.package_changed', { account: fresh, oldPackageId: old, newPackageId: packageId });
}

export async function setSystemPassword(account: AccountRow, password: string): Promise<EmitError[]> {
  await sys.exec('chpasswd', [], { input: `${account.username}:${password}\n`, accountId: account.id, sensitive: true });
  return emit('account.password_changed', { account, password });
}

export async function setShellAccess(account: AccountRow, enabled: boolean) {
  await sys.exec('usermod', ['--shell', enabled ? '/bin/bash' : '/usr/sbin/nologin', account.username], { accountId: account.id });
  await syncShellGroup(account.username, enabled, account.id);
  update('accounts', account.id, { shell_access: enabled ? 1 : 0 });
}

// ------------------------------------------------------------------ domains

export interface CreateDomainInput {
  type: 'addon' | 'subdomain' | 'alias';
  /** full domain for addon/alias; full FQDN for subdomain */
  name: string;
  /** parent domain id (subdomain: domain it belongs to; alias: site it points to) */
  parentId?: number | null;
  documentRoot?: string | null;
  /** Skip the domain registration policy. Only super-admin routes and seeds pass true. */
  skipPolicy?: boolean;
}

export function countDomains(accountId: number, type: DomainRow['type']): number {
  return Number(get<{ c: number }>('SELECT COUNT(*) AS c FROM domains WHERE account_id = ? AND type = ?', accountId, type)?.c ?? 0);
}

export function defaultDocroot(type: 'addon' | 'subdomain', name: string): string {
  return type === 'addon' ? name : name;
}

export async function createDomain(account: AccountRow, input: CreateDomainInput): Promise<{ domain: DomainRow; warnings: EmitError[] }> {
  const name = input.name.toLowerCase();
  if (!input.skipPolicy) assertDomainAssignable(account.id, name);
  if (get('SELECT id FROM domains WHERE name = ?', name)) {
    throw conflict({ id: `Domain ${name} sudah terdaftar.`, en: `Domain ${name} is already registered.` });
  }
  let parent: DomainRow | undefined;
  if (input.type !== 'addon') {
    parent = input.parentId ? getDomain(input.parentId) : undefined;
    if (!parent || parent.account_id !== account.id) throw badRequest({ id: 'Domain induk tidak valid.', en: 'Invalid parent domain.' });
    if (input.type === 'alias' && parent.type === 'alias') throw badRequest({ id: 'Alias harus mengarah ke situs, bukan alias lain.', en: 'An alias must point to a site, not another alias.' });
    if (input.type === 'subdomain' && !name.endsWith(`.${parent.name}`)) {
      throw badRequest({ id: `Subdomain harus diakhiri .${parent.name}`, en: `Subdomain must end with .${parent.name}` });
    }
  }
  const docroot = input.type === 'alias' ? null : (input.documentRoot?.replace(/^\/+|\/+$/g, '') || defaultDocroot(input.type, name));
  if (docroot && docroot.split('/').includes('..')) throw badRequest({ id: 'Folder dokumen tidak valid.', en: 'Invalid document root.' });

  const id = insert('domains', {
    account_id: account.id,
    name,
    type: input.type,
    parent_id: parent?.id ?? null,
    document_root: docroot,
  });
  const domain = getDomain(id)!;
  try {
    if (docroot) await createDocroot(account, path.posix.join(account.home_dir, docroot), name);
    const ip = account.ip_address || getSetting<ServerSettings>('server').ip_address;
    if (input.type === 'subdomain') {
      const zone = dns.zoneForHost(name);
      if (zone) await dns.upsertManagedRecord(zone.name, 'domains', { name: dns.relativeName(name, zone.name), type: 'A', content: ip });
    } else {
      await dns.createZone(name, account.id, { ip });
    }
    if (input.type === 'alias') await rebuildSite(parent!.id);
    else {
      await rebuildPools(account);
      await rebuildSite(id);
    }
  } catch (err) {
    run('DELETE FROM domains WHERE id = ?', id);
    if (input.type !== 'subdomain') {
      const z = dns.getZoneByName(name);
      if (z) await dns.deleteZone(z.id).catch(() => {});
    }
    throw err;
  }
  const warnings = await emit('domain.created', { domain, account });
  return { domain, warnings };
}

export async function updateDomain(
  account: AccountRow,
  domain: DomainRow,
  changes: { document_root?: string; php_version?: string | null; force_https?: boolean; www_mode?: DomainRow['www_mode']; settings?: Record<string, unknown> },
): Promise<{ domain: DomainRow; warnings: EmitError[] }> {
  const patch: Record<string, any> = {};
  if (changes.document_root !== undefined && domain.type !== 'alias') {
    const rel = changes.document_root.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (!rel || rel.split('/').includes('..')) throw badRequest({ id: 'Folder dokumen tidak valid.', en: 'Invalid document root.' });
    patch.document_root = rel;
    await createDocroot(account, path.posix.join(account.home_dir, rel), domain.name);
  }
  if (changes.php_version !== undefined) {
    const s = getSetting<ServerSettings>('server');
    if (changes.php_version !== null && !s.php_versions.includes(changes.php_version)) {
      throw badRequest({ id: 'Versi PHP tidak tersedia di server.', en: 'PHP version is not installed on the server.' });
    }
    const allowed = accountLimits(account).php_versions;
    if (changes.php_version && allowed.length && !allowed.includes(changes.php_version)) {
      throw badRequest({ id: 'Versi PHP ini tidak termasuk dalam paket Anda.', en: 'This PHP version is not included in your package.' });
    }
    patch.php_version = changes.php_version;
  }
  if (changes.force_https !== undefined) patch.force_https = changes.force_https ? 1 : 0;
  if (changes.www_mode !== undefined) patch.www_mode = changes.www_mode;
  if (changes.settings !== undefined) patch.settings = { ...json(domain.settings, {}), ...changes.settings };
  update('domains', domain.id, patch);
  const fresh = getDomain(domain.id)!;
  if (patch.php_version !== undefined) await rebuildPools(account);
  await rebuildSite(siteOf(fresh).id);
  const warnings = await emit('domain.updated', { domain: fresh, account, changes: patch });
  return { domain: fresh, warnings };
}

async function removeDomainResources(account: AccountRow, d: DomainRow) {
  if (d.type === 'subdomain') {
    const zone = dns.zoneForHost(d.name);
    if (zone && zone.name !== d.name) await dns.removeManagedRecords(zone.name, 'domains', { name: dns.relativeName(d.name, zone.name) });
    await removeSite(d.name, account.id);
  } else {
    const z = dns.getZoneByName(d.name);
    if (z) await dns.deleteZone(z.id);
    if (d.type !== 'alias') await removeSite(d.name, account.id);
  }
}

export async function deleteDomain(account: AccountRow, domain: DomainRow, opts: { deleteFiles?: boolean } = {}): Promise<EmitError[]> {
  if (domain.type === 'primary') {
    throw badRequest({ id: 'Domain utama tidak dapat dihapus. Ganti domain utama terlebih dahulu.', en: 'The primary domain cannot be removed. Change the primary domain first.' });
  }
  const warnings: EmitError[] = [];
  const children = all<DomainRow>('SELECT * FROM domains WHERE parent_id = ?', domain.id);
  for (const child of [...children, domain]) {
    warnings.push(...(await emit('domain.deleting', { domain: child, account })));
    await removeDomainResources(account, child);
    if (opts.deleteFiles && child.document_root && child.document_root !== 'public_html') {
      await sys.remove(path.posix.join(account.home_dir, child.document_root), { recursive: true });
    }
  }
  run('DELETE FROM domains WHERE id = ?', domain.id);
  if (domain.type === 'alias' && domain.parent_id) await rebuildSite(domain.parent_id);
  for (const d of [...children, domain]) warnings.push(...(await emit('domain.deleted', { domain: d, account })));
  return warnings;
}
