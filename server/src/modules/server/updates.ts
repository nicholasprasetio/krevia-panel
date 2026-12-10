/** System updates (apt) and the Linux package inventory. Long operations run as jobs and stream their output. */
import { spawn } from 'node:child_process';
import { all, get, insert } from '../../core/db.ts';
import { badRequest, conflict, pickMsg, type Locale } from '../../core/http.ts';
import type { JobContext } from '../../core/jobs.ts';
import { notifyStaff } from '../../core/notify.ts';
import { getSetting, registerSettingDefaults, setSetting } from '../../core/settings.ts';
import { allowCommands, sys } from '../../core/system.ts';
import { sqlDate } from '../../core/util.ts';
import { m, tail } from './common.ts';
import { rebootRequired } from './host.ts';
import { simAptSimulate, simFullRemovals, simInstalledPackages, simPatch, simState } from './sim.ts';

allowCommands(['apt-get', 'apt-cache', 'dpkg-query', 'dpkg']);

registerSettingDefaults<{ checked_at: string | null }>('server_updates', { checked_at: null });

export const APT_ENV = { DEBIAN_FRONTEND: 'noninteractive', NEEDRESTART_MODE: 'a', LC_ALL: 'C.UTF-8', APT_LISTCHANGES_FRONTEND: 'none' };
const DPKG_OPTS = ['-o', 'Dpkg::Options::=--force-confdef', '-o', 'Dpkg::Options::=--force-confold'];
export const AUTO_UPGRADES_FILE = '/etc/apt/apt.conf.d/20auto-upgrades';
export const APT_JOB_TYPES = ['server.apt_update', 'server.apt_upgrade', 'server.apt_packages'];
export const PKG_NAME = /^[a-z0-9][a-z0-9+.-]{1,99}$/;

export interface Upgradable {
  name: string;
  current: string | null;
  candidate: string;
  security: boolean;
  /** true when apt would install it as a new dependency instead of upgrading */
  new: boolean;
}

/** Parse `apt-get -s` output ("Inst pkg [cur] (cand origin [arch])"). */
export function parseInst(text: string): Upgradable[] {
  const out: Upgradable[] = [];
  for (const line of text.split('\n')) {
    const mm = /^Inst (\S+)(?: \[([^\]]+)\])? \((\S+) ([^)]*)\)/.exec(line);
    if (!mm) continue;
    out.push({ name: mm[1], current: mm[2] ?? null, candidate: mm[3], security: /security/i.test(mm[4]), new: !mm[2] });
  }
  return out;
}

export function parseRemv(text: string): string[] {
  return text.split('\n').map((l) => /^Remv (\S+)/.exec(l)?.[1]).filter((x): x is string => !!x);
}

/** Names listed under an apt summary heading ("The following packages have been kept back:" ...), indented by 2 spaces. */
export function parseAptSection(text: string, heading: RegExp): string[] {
  const out: string[] = [];
  let on = false;
  for (const line of text.split('\n')) {
    if (heading.test(line)) { on = true; continue; }
    if (!on) continue;
    if (/^ {2}\S/.test(line)) out.push(...line.trim().split(/\s+/));
    else on = false;
  }
  return out;
}

/** Packages apt keeps back: they need new dependencies or removals that this kind of upgrade never does. */
export const parseKeptBack = (text: string) => parseAptSection(text, /^The following packages have been kept back:/);
/** Packages Ubuntu is rolling out gradually (phased updates): apt skips them until the rollout reaches this machine. */
export const parsePhased = (text: string) => parseAptSection(text, /^The following upgrades have been deferred due to phasing:/);

export interface AptPlan {
  /** what the panel's upgrade action installs (`apt-get --with-new-pkgs upgrade`) */
  list: Upgradable[];
  /** still kept back by that action (needs removals or conflicts) */
  kept_back: string[];
  /** deferred by Ubuntu phased updates */
  phased: string[];
  /** a full upgrade (`dist-upgrade`) would install more: what it would remove and add. null when there is nothing kept back. */
  full: { installs: number; removes: string[] } | null;
}

let planCache: { at: number; plan: AptPlan } | null = null;
const UPGRADABLE_TTL_MS = 30_000;

/** Forget the cached dry run (after apt jobs). */
export function invalidateUpgradable() {
  planCache = null;
}

const SIM_FULL = (plan: AptPlan) => ({ installs: plan.kept_back.length, removes: simFullRemovals() });

/**
 * Dry run of `apt-get upgrade --with-new-pkgs` (what `apt upgrade` does): new dependencies such as a new kernel ABI
 * package are allowed, removals never are. The panel's "Install all" runs exactly this, so its `Inst` lines are the
 * count shown as "will be updated". Cached for 30 s so list pages do not spawn apt on every request.
 */
export async function aptPlan(): Promise<AptPlan> {
  if (planCache && Date.now() - planCache.at < UPGRADABLE_TTL_MS) return planCache.plan;
  const r = await sys.exec('apt-get', ['-s', '-o', 'Debug::NoLocking=1', '--with-new-pkgs', 'upgrade'], { allowFail: true, timeoutMs: 60_000, env: APT_ENV, simulate: () => ({ stdout: simAptSimulate() }) });
  if (r.code !== 0) return { list: [], kept_back: [], phased: [], full: null };
  const plan: AptPlan = { list: parseInst(r.stdout), kept_back: parseKeptBack(r.stdout), phased: parsePhased(r.stdout), full: null };
  if (plan.kept_back.length) {
    if (sys.isSim) plan.full = SIM_FULL(plan);
    else {
      const f = await sys.exec('apt-get', ['-s', '-o', 'Debug::NoLocking=1', 'dist-upgrade'], { allowFail: true, timeoutMs: 60_000, env: APT_ENV });
      if (f.code === 0) {
        const have = new Set(plan.list.map((p) => p.name));
        plan.full = { installs: parseInst(f.stdout).filter((p) => !have.has(p.name)).length, removes: parseRemv(f.stdout).sort() };
      }
    }
  }
  planCache = { at: Date.now(), plan };
  return plan;
}

export async function listUpgradable(): Promise<Upgradable[]> {
  return (await aptPlan()).list;
}

export function activeAptJob(): { id: number; type: string; status: string } | undefined {
  return get<{ id: number; type: string; status: string }>(
    `SELECT id, type, status FROM jobs WHERE type IN (${APT_JOB_TYPES.map(() => '?').join(',')}) AND status IN ('queued', 'running') ORDER BY id LIMIT 1`,
    ...APT_JOB_TYPES,
  );
}

export function assertNoAptJob() {
  const busy = activeAptJob();
  if (busy) {
    throw conflict(m('Masih ada proses pembaruan atau pemasangan paket yang berjalan. Tunggu sampai selesai.', 'An update or package job is still running. Wait for it to finish.'), { job_id: busy.id });
  }
}

export async function autoUpdatesEnabled(): Promise<boolean> {
  const file = (await sys.readFile(AUTO_UPGRADES_FILE)) ?? '';
  return /APT::Periodic::Unattended-Upgrade\s+"1"/.test(file);
}

export async function setAutoUpdates(enabled: boolean): Promise<void> {
  const content = [
    '# Managed by Krevia Panel',
    `APT::Periodic::Update-Package-Lists "${enabled ? 1 : 0}";`,
    `APT::Periodic::Unattended-Upgrade "${enabled ? 1 : 0}";`,
    'APT::Periodic::AutocleanInterval "7";',
    '',
  ].join('\n');
  await sys.writeFile(AUTO_UPGRADES_FILE, content, { mode: 0o644, mkdir: true });
}

async function checkedAt(): Promise<string | null> {
  const st = await sys.stat('/var/lib/apt/periodic/update-success-stamp').catch(() => null);
  if (st) return sqlDate(st.mtime);
  return getSetting<{ checked_at: string | null }>('server_updates').checked_at;
}

export async function updatesOverview() {
  const plan = await aptPlan();
  const list = plan.list;
  const reboot = await rebootRequired();
  const busy = activeAptJob();
  const last = get<any>(`SELECT id, type, status, created_at, finished_at FROM jobs WHERE type = 'server.apt_update' ORDER BY id DESC LIMIT 1`);
  return {
    checked_at: await checkedAt(),
    upgradable: list,
    counts: {
      /** packages the "Install all" action installs: upgrades plus new dependencies */
      total: list.length,
      security: list.filter((p) => p.security).length,
      upgrades: list.filter((p) => !p.new).length,
      new_deps: list.filter((p) => p.new).length,
      kept_back: plan.kept_back.length,
      phased: plan.phased.length,
    },
    kept_back: plan.kept_back,
    phased: plan.phased,
    full_upgrade: plan.full,
    reboot_required: reboot.required,
    reboot_packages: reboot.packages,
    auto_security_updates: await autoUpdatesEnabled(),
    busy_job: busy ?? null,
    last_check_job: last ?? null,
  };
}

export function updateHistory(limit = 20) {
  return all<any>(
    `SELECT id, type, title, status, progress, message, error, user_id, created_at, started_at, finished_at FROM jobs WHERE type IN (${APT_JOB_TYPES.map(() => '?').join(',')}) ORDER BY id DESC LIMIT ?`,
    ...APT_JOB_TYPES,
    limit,
  );
}

// ------------------------------------------------------------------------------------------------
// Package inventory
// ------------------------------------------------------------------------------------------------

export interface PackageInfo {
  name: string;
  version: string;
  arch: string;
  summary: string;
}

export async function installedPackages(): Promise<PackageInfo[]> {
  if (sys.isSim) return simInstalledPackages();
  const r = await sys.exec('dpkg-query', ['-W', '-f', '${Package}\t${Version}\t${Architecture}\t${db:Status-Abbrev}\t${binary:Summary}\n'], { timeoutMs: 60_000 });
  const out: PackageInfo[] = [];
  for (const line of r.stdout.split('\n')) {
    const [name, version, arch, status, summary] = line.split('\t');
    if (name && /^.[iWt]/.test(status ?? '')) out.push({ name, version, arch, summary: summary ?? '' });
  }
  return out;
}

/** Packages whose removal would hurt the panel or the host. */
export const PROTECTED: RegExp[] = [
  /^(nginx|nginx-common|nginx-core|nginx-full|nginx-light)$/,
  /^mariadb-(server|client|common|plugin-.*)$/,
  /^postgresql(-\d+|-common|-client-\d+|-client-common)?$/,
  /^postfix(-.*)?$/,
  /^dovecot-.*$/,
  /^bind9(-.*)?$/,
  /^pure-ftpd(-.*)?$/,
  /^(rspamd|redis|redis-server|redis-tools|fail2ban|ufw|clamav|clamav-daemon|clamav-freshclam|clamav-base|logrotate|cron|unattended-upgrades)$/,
  /^php\d\.\d-(fpm|cli|common)$/,
  /^(openssh-server|openssh-client|openssh-sftp-server|sudo|bash|coreutils|libc6|apt|dpkg|netplan\.io|python3|python3-minimal|curl|openssl|git|ca-certificates|tzdata|systemd|systemd-.*|udev|util-linux|login|passwd|grub-.*|cloud-init)$/,
  /^(ubuntu-.*|linux-image-.*|linux-base|linux-generic.*|libssl3.*|libc-bin|libpam.*)$/,
];
export const isProtected = (name: string) => PROTECTED.some((re) => re.test(name));

/** Verify that every package exists in the configured repositories. Returns unknown names. */
export async function unknownPackages(names: string[]): Promise<string[]> {
  const bad: string[] = [];
  for (const n of names) {
    const r = await sys.exec('apt-cache', ['policy', '--', n], {
      allowFail: true,
      timeoutMs: 20_000,
      simulate: () => ({ stdout: /^(tidak-ada|nonexistent|missing-)/.test(n) ? '' : `${n}:\n  Installed: (none)\n  Candidate: 1.0-1ubuntu1\n` }),
    });
    const cand = /Candidate:\s*(\S+)/.exec(r.stdout)?.[1];
    if (r.code !== 0 || !cand || cand === '(none)') bad.push(n);
  }
  return bad;
}

/** Dry-run a removal; returns every package apt would remove (including dependants). */
export async function removalPlan(names: string[]): Promise<string[]> {
  const r = await sys.exec('apt-get', ['-s', '-o', 'Debug::NoLocking=1', 'remove', '--', ...names], {
    allowFail: true,
    timeoutMs: 60_000,
    env: APT_ENV,
    simulate: () => ({ stdout: names.map((n) => `Remv ${n} [1.0-1]`).join('\n') }),
  });
  if (r.code !== 0) throw conflict(m(`Paket tidak bisa dihapus: ${tail(r.stderr || r.stdout, 5)}`, `The packages cannot be removed: ${tail(r.stderr || r.stdout, 5)}`));
  return parseRemv(r.stdout);
}

/**
 * Validate an install request and return every package apt would install (dependencies included).
 * A dry run catches packages that conflict with installed ones (e.g. exim4 would remove postfix): any removal is refused,
 * and the real job runs with `--no-remove` as a second guard.
 */
export async function assertInstallable(names: string[], locale: Locale = 'id'): Promise<string[]> {
  const bad = await unknownPackages(names);
  if (bad.length) throw badRequest(m(`Paket tidak ditemukan di repositori: ${bad.join(', ')}. Jalankan "Periksa pembaruan" lalu coba lagi.`, `Packages not found in the repositories: ${bad.join(', ')}. Run "Check for updates" and try again.`), { fields: { names: pickMsg(m(`Tidak ada di repositori: ${bad.join(', ')}`, `Not in the repositories: ${bad.join(', ')}`), locale) } });
  const installed = new Set((await installedPackages()).map((p) => p.name));
  const already = names.filter((n) => installed.has(n));
  if (already.length === names.length) throw conflict(m('Semua paket ini sudah terpasang.', 'All of these packages are already installed.'));
  const r = await sys.exec('apt-get', ['-s', '-o', 'Debug::NoLocking=1', 'install', '--', ...names], {
    allowFail: true,
    timeoutMs: 60_000,
    env: APT_ENV,
    // sim: another MTA conflicts with Postfix, exactly like the real archive
    simulate: () => ({
      stdout: [
        ...(names.some((n) => /^(exim4|sendmail|opensmtpd|nullmailer|msmtp-mta)/.test(n)) ? ['Remv postfix [3.10.6-1ubuntu1]'] : []),
        ...names.filter((n) => !installed.has(n)).map((n) => `Inst ${n} (1.0-1ubuntu1 Ubuntu:26.04/resolute [amd64])`),
      ].join('\n'),
    }),
  });
  if (r.code !== 0) throw conflict(m(`Paket tidak bisa dipasang: ${tail(r.stderr || r.stdout, 5)}`, `The packages cannot be installed: ${tail(r.stderr || r.stdout, 5)}`));
  const removes = parseRemv(r.stdout);
  if (removes.length) {
    const blocked = removes.filter(isProtected);
    throw conflict(
      m(
        `Memasang paket ini akan menghapus paket lain: ${removes.join(', ')}. Pemasangan dibatalkan agar layanan server tidak rusak.`,
        `Installing these packages would remove other packages: ${removes.join(', ')}. The install was cancelled so server services keep working.`,
      ),
      { would_remove: removes, protected: blocked },
    );
  }
  return [...new Set(parseInst(r.stdout).map((p) => p.name))];
}

export async function assertRemovable(names: string[], locale: Locale = 'id') {
  const installed = new Set((await installedPackages()).map((p) => p.name));
  const missing = names.filter((n) => !installed.has(n));
  if (missing.length) throw badRequest(m(`Paket belum terpasang: ${missing.join(', ')}.`, `Packages not installed: ${missing.join(', ')}.`), { fields: { names: pickMsg(m(`Belum terpasang: ${missing.join(', ')}`, `Not installed: ${missing.join(', ')}`), locale) } });
  const plan = [...new Set([...names, ...(await removalPlan(names))])];
  const blocked = plan.filter(isProtected);
  if (blocked.length) {
    throw conflict(
      m(
        `Paket ini dilindungi karena dibutuhkan panel atau sistem: ${blocked.join(', ')}. Penghapusan dibatalkan.`,
        `These packages are protected because the panel or the system needs them: ${blocked.join(', ')}. Removal was cancelled.`,
      ),
      { protected: blocked, plan },
    );
  }
  return plan;
}

// ------------------------------------------------------------------------------------------------
// Job helpers
// ------------------------------------------------------------------------------------------------

/** Run a command and stream every output line into the job log (linux: real spawn; sim: recorded + simulated output). */
async function streamExec(ctx: JobContext, cmd: string, args: string[], simOutput: string, timeoutMs = 45 * 60_000): Promise<number> {
  if (sys.isSim) {
    const r = await sys.exec(cmd, args, { allowFail: true, env: APT_ENV, simulate: () => ({ stdout: simOutput }) });
    for (const line of r.stdout.split('\n')) ctx.log(line);
    return r.code;
  }
  const started = Date.now();
  let captured = '';
  // Run apt in its own transient systemd scope: a restart of the panel service (or needrestart restarting it) must never
  // kill dpkg half-way through. The scope inherits our stdio and environment, so streaming still works.
  const scoped = await sys.which('systemd-run');
  const [bin, argv] = scoped ? ['systemd-run', ['--scope', '--quiet', `--unit=krevia-apt-${ctx.id}-${Date.now()}`, '--', cmd, ...args]] : [cmd, args];
  const code = await new Promise<number>((resolve) => {
    const child = spawn(bin, argv as string[], { env: { ...process.env, ...APT_ENV }, stdio: ['ignore', 'pipe', 'pipe'] });
    let buf = '';
    let pending: string[] = [];
    const flush = () => {
      if (pending.length) ctx.log(pending.splice(0).join('\n'));
    };
    const timer = setInterval(flush, 1000);
    const kill = setTimeout(() => child.kill('SIGTERM'), timeoutMs);
    const feed = (d: Buffer) => {
      buf += d.toString('utf8');
      const parts = buf.split(/\r?\n/);
      buf = parts.pop() ?? '';
      for (const p of parts) {
        if (p.trim()) {
          pending.push(p);
          captured = (captured + p + '\n').slice(-4000);
        }
      }
      if (pending.length >= 40) flush();
    };
    child.stdout.on('data', feed);
    child.stderr.on('data', feed);
    child.on('error', (err) => {
      pending.push(String(err.message));
      captured += err.message;
      clearInterval(timer);
      clearTimeout(kill);
      flush();
      resolve(127);
    });
    child.on('close', (c) => {
      if (buf.trim()) pending.push(buf);
      clearInterval(timer);
      clearTimeout(kill);
      flush();
      resolve(c ?? 1);
    });
  });
  insert('system_commands', { command: cmd, args: JSON.stringify(args), exit_code: code, output: captured.slice(-2000), simulated: 0, duration_ms: Date.now() - started });
  return code;
}

function aptFailure(code: number, ctx: JobContext): never {
  const log = (get<{ log: string }>('SELECT log FROM jobs WHERE id = ?', ctx.id)?.log ?? '').slice(-3000);
  if (/Could not get lock|Unable to acquire the dpkg frontend lock|is another process using it/i.test(log)) {
    throw new Error('Apt sedang dipakai proses lain (misalnya pembaruan otomatis). Coba lagi beberapa menit lagi. / Apt is locked by another process (e.g. unattended upgrades). Try again in a few minutes.');
  }
  if (/Temporary failure resolving|Could not resolve|Failed to fetch/i.test(log)) {
    throw new Error('Server tidak bisa menghubungi repositori paket. Periksa resolver DNS dan koneksi internet. / The server could not reach the package repositories. Check DNS resolvers and internet access.');
  }
  throw new Error(`apt-get berhenti dengan kode ${code}. / apt-get exited with code ${code}.`);
}

export const jobHandlers = {
  'server.apt_update': async (ctx: JobContext) => {
    ctx.progress(5, 'Memperbarui daftar paket…');
    const code = await streamExec(ctx, 'apt-get', ['update'], 'Hit:1 http://id.archive.ubuntu.com/ubuntu resolute InRelease\nGet:2 http://security.ubuntu.com/ubuntu resolute-security InRelease [126 kB]\nFetched 126 kB in 1s (126 kB/s)\nReading package lists...', 10 * 60_000);
    invalidateUpgradable();
    if (code !== 0) aptFailure(code, ctx);
    ctx.progress(80, 'Memeriksa paket yang bisa diperbarui…');
    const list = await listUpgradable();
    setSetting('server_updates', { checked_at: sqlDate() });
    const security = list.filter((p) => p.security).length;
    ctx.log(`Selesai: ${list.length} paket dapat diperbarui (${security} pembaruan keamanan).`);
    return { upgradable: list.length, security };
  },

  'server.apt_upgrade': async (ctx: JobContext<{ security_only?: boolean; packages?: string[]; full?: boolean; confirm_remove?: string[] }>) => {
    const { security_only, packages, full, confirm_remove } = ctx.payload;
    ctx.progress(3, 'Menyiapkan daftar pembaruan…');
    if (full) {
      // Full upgrade: re-check the removals the admin confirmed against a fresh dry run, never remove anything else.
      invalidateUpgradable();
      const plan = await aptPlan();
      const removes = plan.full?.removes ?? [];
      if (removes.some(isProtected)) {
        throw new Error(`Pembaruan penuh akan menghapus paket inti panel (${removes.filter(isProtected).join(', ')}). / A full upgrade would remove core panel packages (${removes.filter(isProtected).join(', ')}).`);
      }
      if (removes.join(' ') !== [...(confirm_remove ?? [])].sort().join(' ')) {
        throw new Error('Daftar paket yang akan dihapus berubah sejak dikonfirmasi. Muat ulang halaman dan konfirmasi lagi. / The list of packages to remove changed since you confirmed it. Reload the page and confirm again.');
      }
    }
    const pending = (await listUpgradable()).filter((p) => !p.new);
    let targets = pending;
    if (packages?.length) targets = pending.filter((p) => packages.includes(p.name));
    else if (security_only) targets = pending.filter((p) => p.security);
    if (!targets.length && !full) {
      ctx.log('Tidak ada paket yang perlu diperbarui.');
      return { upgraded: 0, reboot_required: (await rebootRequired()).required };
    }
    // a full upgrade also installs the kept-back packages, which never appear in the --with-new-pkgs Inst list
    ctx.log(`${targets.length} paket akan diperbarui${full ? ' (ditambah paket yang tertahan)' : ''}: ${targets.map((p) => p.name).join(', ').slice(0, 600)}`);
    ctx.progress(10, `Memperbarui ${targets.length} paket…`);
    const subset = !!packages?.length || !!security_only;
    const args = full ? ['-y', ...DPKG_OPTS, 'dist-upgrade'] : subset ? ['-y', ...DPKG_OPTS, '--no-remove', 'install', '--only-upgrade', '--', ...targets.map((p) => p.name)] : ['-y', ...DPKG_OPTS, '--with-new-pkgs', 'upgrade'];
    const simOut = [...targets.map((p) => `Unpacking ${p.name} (${p.candidate}) over (${p.current}) ...`), ...targets.map((p) => `Setting up ${p.name} (${p.candidate}) ...`)].join('\n');
    const code = await streamExec(ctx, 'apt-get', args, simOut);
    invalidateUpgradable();
    if (code !== 0) aptFailure(code, ctx);
    if (sys.isSim) {
      const st = simState();
      const upgraded = { ...st.upgraded };
      for (const p of targets) upgraded[p.name] = p.candidate;
      const needsReboot = targets.some((p) => /^(linux-image|libc6|systemd)/.test(p.name));
      simPatch({
        upgraded,
        full_upgraded: st.full_upgraded || !!full,
        reboot_required: st.reboot_required || needsReboot,
        reboot_pkgs: needsReboot ? [...new Set([...st.reboot_pkgs, 'linux-image-7.0.0-15-generic'])] : st.reboot_pkgs,
      });
    }
    ctx.progress(95, 'Memeriksa apakah server perlu dimulai ulang…');
    const reboot = await rebootRequired();
    ctx.log(reboot.required ? 'Server perlu dimulai ulang agar pembaruan kernel/pustaka berlaku.' : 'Pembaruan selesai, tidak perlu memulai ulang server.');
    notifyStaff({
      title: `Pembaruan sistem selesai (${targets.length} paket)`,
      body: reboot.required ? 'Server perlu dimulai ulang untuk menerapkan pembaruan.' : 'Semua pembaruan sudah terpasang.',
      level: reboot.required ? 'warning' : 'success',
      link: '/admin/server/updates',
    });
    return { upgraded: targets.length, security: targets.filter((p) => p.security).length, reboot_required: reboot.required };
  },

  'server.apt_packages': async (ctx: JobContext<{ action: 'install' | 'remove'; names: string[] }>) => {
    const { action, names } = ctx.payload;
    ctx.progress(10, action === 'install' ? 'Memasang paket…' : 'Menghapus paket…');
    const args = action === 'install' ? ['-y', ...DPKG_OPTS, '--no-remove', 'install', '--', ...names] : ['-y', 'remove', '--', ...names];
    const simOut = names.map((n) => (action === 'install' ? `Setting up ${n} (1.0-1ubuntu1) ...` : `Removing ${n} ...`)).join('\n');
    const code = await streamExec(ctx, 'apt-get', args, simOut);
    invalidateUpgradable();
    if (code !== 0) aptFailure(code, ctx);
    if (sys.isSim) {
      const st = simState();
      if (action === 'install') simPatch({ extra: [...new Set([...st.extra, ...names])], removed: st.removed.filter((n) => !names.includes(n)) });
      else simPatch({ removed: [...new Set([...st.removed, ...names])], extra: st.extra.filter((n) => !names.includes(n)) });
    }
    ctx.log(action === 'install' ? `Terpasang: ${names.join(', ')}` : `Dihapus: ${names.join(', ')}`);
    return { action, names };
  },
};
