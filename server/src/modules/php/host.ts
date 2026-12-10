/**
 * System operations of the PHP module (apt, php-fpm, config files). Everything goes through the `sys` gateway,
 * so it runs for real on Linux and is recorded + sandboxed in sim mode.
 */
import path from 'node:path';
import { all } from '../../core/db.ts';
import { httpError } from '../../core/http.ts';
import { getSetting, type ServerSettings } from '../../core/settings.ts';
import { allowCommands, sys } from '../../core/system.ts';
import type { AccountRow, DomainRow } from '../../core/types.ts';
import { phpVersionFor, poolConfPath, renderPool } from '../../core/webserver.ts';
import { BASE_PACKAGES, extensionOf, extensionsFor, formatPhpM, parsePhpM, PHP_RELEASES, releaseOf, simModules } from './catalog.ts';
import { renderGlobalIni, type IniMap } from './ini.ts';
import { getVersion, upsertVersion } from './state.ts';

/**
 * dpkg ${db:Status-Abbrev}: desired action (u/i/h/r/p), then package state. 'hi' (held) is as installed as 'ii';
 * W/t (triggers awaited/pending) are installed too.
 */
export const dpkgInstalled = (abbrev: string | undefined): boolean => /^.[iWt]/.test(abbrev ?? '');
/** Definitely not installed: state n (not-installed) or c (only config files left). */
export const dpkgGone = (abbrev: string | undefined): boolean => /^.[nc]/.test(abbrev ?? '');

export const PPA = 'ppa:ondrej/php';
const APT_ENV = { DEBIAN_FRONTEND: 'noninteractive', NEEDRESTART_MODE: 'a', LC_ALL: 'C.UTF-8' };
const APT_OPTS = ['-y', '-o', 'Dpkg::Options::=--force-confdef', '-o', 'Dpkg::Options::=--force-confold'];
const APT_TIMEOUT = 25 * 60_000;

allowCommands(['add-apt-repository', ...PHP_RELEASES.flatMap((r) => [`php${r.version}`, `php-fpm${r.version}`])]);
// versions that are not in the catalog yet (e.g. a future 8.6 adopted from apt) are allowed lazily
const allowedExtra = new Set<string>();
function allowVersionBinaries(version: string) {
  if (allowedExtra.has(version) || releaseOf(version)) return;
  allowedExtra.add(version);
  allowCommands([`php${version}`, `php-fpm${version}`]);
}

export const iniPath = (version: string) => `/etc/php/${version}/fpm/conf.d/99-krevia.ini`;
export const pkgName = (version: string, key: string) => `php${version}-${key}`;
export const serviceName = (version: string) => `php${version}-fpm`;

// ---- serialisation of apt/dpkg work -------------------------------------------------------------------

let chain: Promise<unknown> = Promise.resolve();
/** apt/dpkg hold a global lock — run package work one at a time. */
export function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(() => fn());
  chain = run.catch(() => undefined);
  return run;
}

function tail(text: string, lines = 12): string {
  return text.trim().split(/\r?\n/).slice(-lines).join('\n');
}

async function apt(args: string[], log: (l: string) => void) {
  const res = await sys.exec('apt-get', args, { env: APT_ENV, timeoutMs: APT_TIMEOUT, simulate: () => ({ stdout: `Reading package lists... Done\n(simulated) apt-get ${args.join(' ')}` }) });
  const out = tail(res.stdout);
  if (out) log(out);
}

// ---- detection / refresh --------------------------------------------------------------------------------

export interface Detected {
  full_version: string | null;
  modules: string[];
  packages: string[];
}

/** Installed extension package keys of a version (linux: dpkg-query; sim: the registry). */
async function detectPackages(version: string): Promise<string[]> {
  if (!sys.isLinux) return getVersion(version)?.packages ?? [];
  const res = await sys.exec('dpkg-query', ['-W', '-f', '${binary:Package}\t${db:Status-Abbrev}\n', `php${version}-*`], { allowFail: true });
  const keys: string[] = [];
  for (const line of res.stdout.split('\n')) {
    const [name, status] = line.split('\t');
    if (!name || !dpkgInstalled(status)) continue;
    const key = name.slice(`php${version}-`.length);
    if (key && !(BASE_PACKAGES as readonly string[]).includes(key)) keys.push(key);
  }
  return keys.sort();
}

/** Read the version string and the loaded modules of an installed PHP version and store them in the registry. */
export async function refreshVersion(version: string): Promise<Detected> {
  allowVersionBinaries(version);
  const packages = await detectPackages(version);
  const release = releaseOf(version);
  const full = await sys.exec(`php${version}`, ['-r', 'echo PHP_VERSION;'], { allowFail: true, simulate: () => ({ stdout: release?.full ?? `${version}.0` }) });
  const mods = await sys.exec(`php${version}`, ['-m'], { allowFail: true, simulate: () => ({ stdout: formatPhpM(simModules(version, packages)) }) });
  const detected: Detected = {
    full_version: full.code === 0 && full.stdout.trim() ? full.stdout.trim() : (getVersion(version)?.row.full_version ?? null),
    modules: mods.code === 0 ? parsePhpM(mods.stdout) : (getVersion(version)?.modules ?? []),
    packages,
  };
  upsertVersion(version, { full_version: detected.full_version, modules: detected.modules, packages: detected.packages });
  return detected;
}

/** Linux: adopt PHP versions that were installed outside the panel (apt). Returns versions newly registered. */
export async function adoptExternalVersions(): Promise<string[]> {
  if (!sys.isLinux) return [];
  const adopted: string[] = [];
  for (const r of PHP_RELEASES) {
    const cur = getVersion(r.version);
    if (cur && cur.row.status !== 'available' && cur.row.status !== 'failed') continue;
    const res = await sys.exec('dpkg-query', ['-W', '-f', '${db:Status-Abbrev}', `php${r.version}-fpm`], { allowFail: true });
    if (res.code === 0 && dpkgInstalled(res.stdout.trim())) {
      upsertVersion(r.version, { status: 'installed', last_error: null, installed_at: new Date().toISOString().slice(0, 19).replace('T', ' ') });
      adopted.push(r.version);
    }
  }
  return adopted;
}

/**
 * Linux: versions registered as installed that have no php<ver>-fpm package on this box go back to 'available'. A fresh
 * install registers every version of the settings list (8.1-8.5) as installed, although the installer puts only one PHP
 * on the server: without this the server default (8.4) pointed at a version without an FPM pool. Only a definite
 * "package not installed" answer demotes, and never the last installed version. Returns the demoted versions.
 */
export async function demoteMissingVersions(): Promise<string[]> {
  if (!sys.isLinux) return [];
  const rows = all<{ version: string }>(`SELECT version FROM php_versions WHERE status = 'installed'`);
  const missing: string[] = [];
  for (const r of rows) {
    const res = await sys.exec('dpkg-query', ['-W', '-f', '${db:Status-Abbrev}', `php${r.version}-fpm`], { allowFail: true });
    // only a definite answer demotes: held ('hi'), half-configured or unpacking packages (apt running) still count as present
    const absent = res.code === 1 || (res.code === 0 && dpkgGone(res.stdout.trim()));
    if (absent) missing.push(r.version);
  }
  if (!missing.length || missing.length >= rows.length) return [];
  for (const v of missing) upsertVersion(v, { status: 'available', last_error: null, installed_at: null, full_version: null, packages: [], modules: [] });
  return missing;
}

// ---- global php.ini defaults -----------------------------------------------------------------------------

/** Write conf.d/99-krevia.ini for one version, validate with php-fpm -t, reload. Restores the old file on failure. */
export async function applyGlobalIni(version: string, values: IniMap): Promise<void> {
  allowVersionBinaries(version);
  const file = iniPath(version);
  const previous = await sys.readFile(file);
  await sys.writeFile(file, renderGlobalIni(version, values), { mode: 0o644, mkdir: true });
  const test = await sys.exec(`php-fpm${version}`, ['-t'], { allowFail: true, simulate: () => ({ stderr: `NOTICE: configuration file /etc/php/${version}/fpm/php-fpm.conf test is successful` }) });
  if (test.code !== 0) {
    if (previous === null) await sys.remove(file);
    else await sys.writeFile(file, previous, { mode: 0o644 });
    throw httpError.server({
      id: `PHP-FPM ${version} menolak pengaturan ini, perubahan dibatalkan: ${tail(test.stderr, 4)}`,
      en: `PHP-FPM ${version} rejected these settings; the change was rolled back: ${tail(test.stderr, 4)}`,
    });
  }
  await sys.service(serviceName(version), 'reload', { allowFail: true });
}

// ---- pools -----------------------------------------------------------------------------------------------

/**
 * Re-render the account's PHP-FPM pools, validate with `php-fpm<ver> -t` BEFORE reloading and roll the files back
 * when the test fails (core rebuildPools reloads without testing, a broken pool would take the master down).
 * Returns the versions whose pool changed.
 */
export async function applyPools(account: AccountRow): Promise<string[]> {
  const s = getSetting<ServerSettings>('server');
  const sites = all<DomainRow>(`SELECT * FROM domains WHERE account_id = ? AND type != 'alias'`, account.id);
  const inUse = new Set(sites.map((d) => phpVersionFor(account, d)));
  const changed: { version: string; file: string; previous: string | null }[] = [];
  for (const v of s.php_versions) {
    if (!inUse.has(v)) continue;
    const file = poolConfPath(account.username, v);
    const next = renderPool(account, v);
    const previous = await sys.readFile(file);
    if (previous === next) continue;
    await sys.writeFile(file, next, { mode: 0o644, mkdir: true });
    changed.push({ version: v, file, previous });
  }
  const restore = async () => {
    for (const c of changed) {
      if (c.previous === null) await sys.remove(c.file);
      else await sys.writeFile(c.file, c.previous, { mode: 0o644 });
    }
  };
  for (const c of changed) {
    allowVersionBinaries(c.version);
    const test = await sys.exec(`php-fpm${c.version}`, ['-t'], {
      allowFail: true,
      accountId: account.id,
      simulate: () => ({ stderr: `NOTICE: configuration file /etc/php/${c.version}/fpm/php-fpm.conf test is successful` }),
    });
    if (test.code !== 0) {
      await restore();
      throw httpError.server({
        id: `PHP-FPM ${c.version} menolak konfigurasi pool, perubahan dibatalkan: ${tail(test.stderr, 4)}`,
        en: `PHP-FPM ${c.version} rejected the pool configuration; the change was rolled back: ${tail(test.stderr, 4)}`,
      });
    }
  }
  for (const c of changed) await sys.service(serviceName(c.version), 'reload', { accountId: account.id, allowFail: true });
  return changed.map((c) => c.version);
}

// ---- install / remove ---------------------------------------------------------------------------------------

type Log = (line: string) => void;
type Progress = (percent: number, message?: string) => void;

async function ppaConfigured(): Promise<boolean> {
  const files = await sys.readDir('/etc/apt/sources.list.d');
  return files.some((f) => /ondrej.*php/i.test(f));
}

/** Packages that exist in apt for this version out of the wanted keys (missing optional ones are skipped). */
async function resolvePackages(version: string, keys: string[], log: Log): Promise<string[]> {
  const pkgs: string[] = [];
  for (const key of keys) {
    const name = pkgName(version, key);
    const res = await sys.exec('apt-cache', ['show', '--no-all-versions', name], { allowFail: true, simulate: () => ({ stdout: `Package: ${name}` }) });
    if (res.code === 0) pkgs.push(name);
    else log(`Paket ${name} tidak tersedia di repositori, dilewati. / Package ${name} is not available, skipped.`);
  }
  return pkgs;
}

export async function installVersion(version: string, extensionKeys: string[], log: Log, progress: Progress): Promise<Detected> {
  allowVersionBinaries(version);
  const release = releaseOf(version);
  progress(5, 'Menyiapkan repositori paket…');
  if (release?.source === 'ppa' && !(await ppaConfigured())) {
    log(`Menambahkan repositori ${PPA}`);
    await apt(['install', ...APT_OPTS, 'software-properties-common', 'ca-certificates'], log);
    await sys.exec('add-apt-repository', ['-y', PPA], { env: APT_ENV, timeoutMs: 5 * 60_000, simulate: () => ({ stdout: `Repository: '${PPA}' added (simulated)` }) });
  }
  progress(15, 'Memperbarui daftar paket…');
  await apt(['update'], log);

  progress(25, 'Memeriksa paket yang tersedia…');
  const valid = extensionKeys.filter((k) => extensionsFor(version).some((e) => e.key === k));
  const base = BASE_PACKAGES.map((k) => pkgName(version, k));
  for (const b of base) {
    const res = await sys.exec('apt-cache', ['show', '--no-all-versions', b], { allowFail: true, simulate: () => ({ stdout: `Package: ${b}` }) });
    if (res.code !== 0) throw new Error(`Paket ${b} tidak ditemukan. Pastikan repositori PHP untuk Ubuntu ini tersedia. / Package ${b} not found. Make sure the PHP repository supports this Ubuntu release.`);
  }
  const optional = await resolvePackages(version, valid, log);

  progress(40, `Memasang PHP ${version}…`);
  await apt(['install', ...APT_OPTS, '--no-install-recommends', ...base, ...optional], log);

  progress(75, 'Menerapkan pengaturan awal…');
  const state = getVersion(version);
  await applyGlobalIni(version, state?.ini ?? {});
  await sys.service(serviceName(version), 'enable', { allowFail: true });
  await sys.service(serviceName(version), 'start', { allowFail: true });

  progress(90, 'Membaca informasi versi…');
  // in sim mode the registry must already know the packages for refreshVersion() to list the right modules
  if (!sys.isLinux) upsertVersion(version, { packages: valid });
  return refreshVersion(version);
}

export async function changeExtensions(version: string, install: string[], remove: string[], log: Log, progress: Progress): Promise<Detected> {
  allowVersionBinaries(version);
  if (install.length) {
    progress(15, 'Memperbarui daftar paket…');
    await apt(['update'], log);
    const pkgs = await resolvePackages(version, install, log);
    if (!pkgs.length) throw new Error('Tidak ada paket yang dapat dipasang. / No installable packages.');
    progress(35, 'Memasang ekstensi…');
    await apt(['install', ...APT_OPTS, '--no-install-recommends', ...pkgs], log);
  }
  if (remove.length) {
    progress(60, 'Menghapus ekstensi…');
    await apt(['remove', ...APT_OPTS, ...remove.map((k) => pkgName(version, k))], log);
  }
  if (!sys.isLinux) {
    const cur = new Set(getVersion(version)?.packages ?? []);
    for (const k of install) if (extensionOf(k)) cur.add(k);
    for (const k of remove) cur.delete(k);
    upsertVersion(version, { packages: [...cur].sort() });
  }
  progress(85, 'Memuat ulang PHP-FPM…');
  await sys.service(serviceName(version), 'reload', { allowFail: true });
  return refreshVersion(version);
}

export async function removeVersion(version: string, log: Log, progress: Progress): Promise<void> {
  allowVersionBinaries(version);
  progress(10, 'Menghentikan layanan…');
  await sys.service(serviceName(version), 'stop', { allowFail: true });
  await sys.service(serviceName(version), 'disable', { allowFail: true });
  progress(30, 'Menghapus paket…');
  let pkgs: string[] = [];
  if (sys.isLinux) {
    const res = await sys.exec('dpkg-query', ['-W', '-f', '${binary:Package}\n', `php${version}-*`], { allowFail: true });
    pkgs = res.stdout.split('\n').map((s) => s.trim()).filter((s) => new RegExp(`^php${version.replace('.', '\\.')}-[a-z0-9.+-]+$`).test(s));
  } else {
    const st = getVersion(version);
    pkgs = [...BASE_PACKAGES, ...(st?.packages ?? [])].map((k) => pkgName(version, k));
  }
  if (pkgs.length) await apt(['purge', ...APT_OPTS, ...pkgs], log);
  progress(70, 'Membersihkan paket yang tidak terpakai…');
  await apt(['autoremove', '-y'], log);
  for (const f of [iniPath(version), path.posix.join('/etc/php', version, 'cli/conf.d/99-krevia.ini')]) {
    if (await sys.exists(f)) await sys.remove(f);
  }
}
