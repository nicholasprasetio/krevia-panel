/** Host level configuration: info, hostname, time/NTP, DNS resolvers, interfaces, system cron, reboot. */
import os from 'node:os';
import { isIP } from 'node:net';
import { run } from '../../core/db.ts';
import { badRequest, conflict } from '../../core/http.ts';
import { config } from '../../config.ts';
import { getSetting, patchSetting, registerSettingDefaults, setSetting, type ServerSettings } from '../../core/settings.ts';
import { allowCommands, sys } from '../../core/system.ts';
import { sqlDate } from '../../core/util.ts';
import { applyFiles, m, tail } from './common.ts';
import {
  SIM_CRON_D, SIM_CRON_DIRS, SIM_CRONTAB, SIM_OS, SIM_ROOT_CRONTAB, SIM_TIMERS,
  simDfOutput, simInterfacesJson, simLoad, simMemory, simPatch, simState,
} from './sim.ts';

allowCommands(['hostnamectl', 'timedatectl', 'systemctl', 'getent', 'ip', 'df', 'crontab', 'shutdown', 'postconf', 'postfix', 'netplan']);

// ------------------------------------------------------------------------------------------------
// Settings
// ------------------------------------------------------------------------------------------------

export interface TimeSettings {
  ntp_enabled: boolean;
  ntp_servers: string[];
}
export const DEFAULT_NTP = ['0.id.pool.ntp.org', '1.id.pool.ntp.org', '2.id.pool.ntp.org', '3.id.pool.ntp.org'];
registerSettingDefaults<TimeSettings>('server_time', { ntp_enabled: true, ntp_servers: DEFAULT_NTP });

export interface ResolverSettings {
  nameservers: string[];
  search: string[];
}
export const DEFAULT_RESOLVERS = ['1.1.1.1', '8.8.8.8'];
registerSettingDefaults<ResolverSettings>('server_resolvers', { nameservers: DEFAULT_RESOLVERS, search: [] });

export interface RebootState {
  scheduled_at: string | null;
  requested_by: string | null;
  requested_at: string | null;
  last_reboot_requested_at: string | null;
}
registerSettingDefaults<RebootState>('server_reboot', { scheduled_at: null, requested_by: null, requested_at: null, last_reboot_requested_at: null });

export const server = () => getSetting<ServerSettings>('server');

export const NTP_DROPIN = '/etc/systemd/timesyncd.conf.d/60-krevia.conf';
export const RESOLVED_DROPIN = '/etc/systemd/resolved.conf.d/60-krevia.conf';
export const HOSTS_FILE = '/etc/hosts';
const HOSTS_BEGIN = '# BEGIN Krevia Panel hostname';
const HOSTS_END = '# END Krevia Panel hostname';

function kv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const i = line.indexOf('=');
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}

// ------------------------------------------------------------------------------------------------
// Server info
// ------------------------------------------------------------------------------------------------

export interface DiskInfo {
  mount: string;
  device: string;
  fs: string;
  size_mb: number;
  used_mb: number;
  free_mb: number;
  percent: number;
}

async function readDisks(): Promise<DiskInfo[]> {
  const r = await sys.exec('df', ['-P', '-T', '-BM', '-x', 'tmpfs', '-x', 'devtmpfs', '-x', 'squashfs', '-x', 'overlay', '-x', 'efivarfs'], {
    allowFail: true,
    timeoutMs: 15_000,
    simulate: () => ({ stdout: simDfOutput() }),
  });
  const disks: DiskInfo[] = [];
  for (const line of r.stdout.split('\n').slice(1)) {
    const p = line.trim().split(/\s+/);
    if (p.length < 7) continue;
    const size = parseInt(p[2], 10);
    const used = parseInt(p[3], 10);
    if (!Number.isFinite(size) || size <= 0) continue;
    disks.push({ mount: p.slice(6).join(' '), device: p[0], fs: p[1], size_mb: size, used_mb: used, free_mb: Math.max(0, size - used), percent: Math.round((used / size) * 100) });
  }
  return disks;
}

async function osRelease(): Promise<{ name: string; version: string; codename: string; pretty: string }> {
  if (sys.isSim) return { name: SIM_OS.name, version: SIM_OS.version, codename: SIM_OS.codename, pretty: SIM_OS.pretty };
  const text = (await sys.readFile('/etc/os-release')) ?? '';
  const f: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const mm = /^([A-Z_]+)=(.*)$/.exec(line);
    if (mm) f[mm[1]] = mm[2].replace(/^"|"$/g, '');
  }
  return { name: f.NAME ?? 'Linux', version: f.VERSION ?? f.VERSION_ID ?? '', codename: f.VERSION_CODENAME ?? '', pretty: f.PRETTY_NAME ?? 'Linux' };
}

async function memory() {
  if (sys.isSim) return simMemory();
  const text = (await sys.readFile('/proc/meminfo')) ?? '';
  const f: Record<string, number> = {};
  for (const line of text.split('\n')) {
    const mm = /^(\w+):\s+(\d+)/.exec(line);
    if (mm) f[mm[1]] = Number(mm[2]) / 1024;
  }
  const total = Math.round(f.MemTotal ?? os.totalmem() / 1048576);
  const avail = Math.round(f.MemAvailable ?? os.freemem() / 1048576);
  return {
    total_mb: total,
    used_mb: Math.max(0, total - avail),
    free_mb: avail,
    swap_total_mb: Math.round(f.SwapTotal ?? 0),
    swap_used_mb: Math.round(Math.max(0, (f.SwapTotal ?? 0) - (f.SwapFree ?? 0))),
  };
}

export async function rebootRequired(): Promise<{ required: boolean; packages: string[] }> {
  if (sys.isSim) {
    const s = simState();
    return { required: s.reboot_required, packages: s.reboot_pkgs };
  }
  const required = await sys.exists('/var/run/reboot-required');
  const pkgs = required ? ((await sys.readFile('/var/run/reboot-required.pkgs')) ?? '').split('\n').map((l) => l.trim()).filter(Boolean) : [];
  return { required, packages: [...new Set(pkgs)] };
}

export async function serverInfo() {
  const s = server();
  const sim = sys.isSim;
  const cpus = os.cpus();
  const boot = sim ? new Date(simState().boot_at!) : new Date(Date.now() - os.uptime() * 1000);
  const [one, five, fifteen] = sim ? simLoad() : (os.loadavg().map((n) => Number(n.toFixed(2))) as [number, number, number]);
  const reboot = await rebootRequired();
  const pending = getSetting<RebootState>('server_reboot');
  return {
    hostname: s.hostname,
    ip_address: s.ip_address,
    os: { ...(await osRelease()), kernel: sim ? SIM_OS.kernel : os.release(), arch: sim ? SIM_OS.arch : os.arch() },
    cpu: {
      model: sim ? 'AMD EPYC 7543 32-Core Processor' : (cpus[0]?.model ?? 'unknown').trim(),
      cores: sim ? 4 : cpus.length,
      load: { '1m': one, '5m': five, '15m': fifteen },
    },
    memory: await memory(),
    disks: await readDisks(),
    uptime_seconds: Math.max(0, Math.floor((Date.now() - boot.getTime()) / 1000)),
    boot_at: sqlDate(boot),
    time: sqlDate(),
    timezone: s.timezone,
    panel: { version: config.version, mode: sys.mode, node: process.version, demo: config.demo },
    reboot_required: reboot.required,
    reboot_packages: reboot.packages,
    reboot_scheduled_at: pending.scheduled_at,
  };
}

// ------------------------------------------------------------------------------------------------
// Hostname
// ------------------------------------------------------------------------------------------------

export function validHostname(h: string): boolean {
  if (h.length > 253 || h.length < 4) return false;
  const labels = h.split('.');
  if (labels.length < 2) return false;
  return labels.every((l) => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(l)) && !/^\d+$/.test(labels[labels.length - 1]);
}

export function renderHosts(current: string | null, fqdn: string, ip: string): string {
  const short = fqdn.split('.')[0];
  const lines = (current ?? '127.0.0.1 localhost\n::1 localhost ip6-localhost ip6-loopback\n').split('\n');
  const kept: string[] = [];
  let skip = false;
  for (const line of lines) {
    if (line.trim() === HOSTS_BEGIN) { skip = true; continue; }
    if (line.trim() === HOSTS_END) { skip = false; continue; }
    if (skip) continue;
    if (/^\s*127\.0\.1\.1\s/.test(line)) continue;
    kept.push(line);
  }
  while (kept.length && kept[kept.length - 1].trim() === '') kept.pop();
  const block = [HOSTS_BEGIN, `127.0.1.1 ${fqdn} ${short}`];
  if (isIP(ip) === 4 && !ip.startsWith('127.')) block.push(`${ip} ${fqdn} ${short}`);
  block.push(HOSTS_END);
  return [...kept, '', ...block, ''].join('\n');
}

export async function changeHostname(fqdn: string): Promise<{ hostname: string; previous: string; warnings: { id: string; en: string }[] }> {
  const s = server();
  const previous = s.hostname;
  const warnings: { id: string; en: string }[] = [];
  const hostsBefore = await sys.readFile(HOSTS_FILE);
  await sys.exec('hostnamectl', ['set-hostname', fqdn], { timeoutMs: 15_000 });
  try {
    await sys.writeFile(HOSTS_FILE, renderHosts(hostsBefore, fqdn, s.ip_address), { mode: 0o644 });
  } catch (err) {
    await sys.exec('hostnamectl', ['set-hostname', previous], { allowFail: true });
    throw err;
  }
  if (sys.isSim) await sys.writeFile('/etc/hostname', fqdn + '\n', { mode: 0o644, mkdir: true });
  patchSetting<ServerSettings>('server', { hostname: fqdn });
  const pc = await sys.exec('postconf', ['-e', `myhostname=${fqdn}`], { allowFail: true });
  if (pc.code === 0) await sys.exec('postfix', ['reload'], { allowFail: true });
  else warnings.push(m('Nama host Postfix belum bisa diperbarui otomatis (Postfix belum terpasang?).', 'Postfix hostname could not be updated automatically (is Postfix installed?).'));
  warnings.push(m(
    `Arahkan record A untuk ${fqdn} ke ${s.ip_address} dan perbarui rDNS/PTR di penyedia IP agar email tetap terkirim. Sertifikat SSL panel perlu diterbitkan ulang untuk nama baru.`,
    `Point the A record of ${fqdn} to ${s.ip_address} and update rDNS/PTR at your IP provider so mail keeps flowing. Re-issue the panel SSL certificate for the new name.`,
  ));
  return { hostname: fqdn, previous, warnings };
}

// ------------------------------------------------------------------------------------------------
// Time / NTP
// ------------------------------------------------------------------------------------------------

export const TIMEZONES: string[] = (() => {
  try {
    const list = (Intl as any).supportedValuesOf('timeZone') as string[];
    return [...new Set(['UTC', ...list])].sort();
  } catch {
    return ['UTC', 'Asia/Jakarta', 'Asia/Makassar', 'Asia/Jayapura'];
  }
})();

function offsetOf(tz: string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'longOffset' }).formatToParts(new Date());
    const name = parts.find((p) => p.type === 'timeZoneName')?.value ?? 'GMT';
    return name === 'GMT' ? '+00:00' : name.replace('GMT', '');
  } catch {
    return '+00:00';
  }
}

function localTime(tz: string): string {
  try {
    return new Date().toLocaleString('sv-SE', { timeZone: tz }).replace('T', ' ');
  } catch {
    return sqlDate();
  }
}

export async function readNtpServers(): Promise<string[]> {
  const file = await sys.readFile(NTP_DROPIN);
  const fromFile = file?.split('\n').map((l) => /^\s*NTP\s*=\s*(.+)$/.exec(l)?.[1]).find(Boolean);
  const list = fromFile ? fromFile.split(/\s+/) : getSetting<TimeSettings>('server_time').ntp_servers;
  return list.length ? list : DEFAULT_NTP;
}

export async function timeInfo() {
  const s = server();
  const saved = getSetting<TimeSettings>('server_time');
  let tz = s.timezone || 'UTC';
  let ntp = saved.ntp_enabled;
  let synced = ntp;
  const r = await sys.exec('timedatectl', ['show', '-p', 'Timezone', '-p', 'NTP', '-p', 'NTPSynchronized'], {
    allowFail: true,
    timeoutMs: 10_000,
    simulate: () => ({ stdout: `Timezone=${tz}\nNTP=${saved.ntp_enabled ? 'yes' : 'no'}\nNTPSynchronized=${saved.ntp_enabled ? 'yes' : 'no'}\n` }),
  });
  const f = kv(r.stdout);
  if (f.Timezone) tz = f.Timezone;
  if (f.NTP) ntp = f.NTP === 'yes';
  if (f.NTPSynchronized) synced = f.NTPSynchronized === 'yes';
  return {
    utc: new Date().toISOString(),
    time: sqlDate(),
    local_time: localTime(tz),
    timezone: tz,
    utc_offset: offsetOf(tz),
    ntp_enabled: ntp,
    ntp_synchronized: synced,
    ntp_servers: await readNtpServers(),
  };
}

export function validNtpHost(h: string): boolean {
  return isIP(h) !== 0 || (h.length <= 253 && /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(h));
}

export async function applyTime(input: { timezone?: string; ntp_enabled?: boolean; ntp_servers?: string[] }) {
  const s = server();
  const saved = getSetting<TimeSettings>('server_time');
  // compare with the LIVE system zone (the stored setting can drift, e.g. a distro installed with another zone)
  const currentTz = input.timezone === undefined || sys.isSim ? s.timezone : (await timeInfo()).timezone;
  if (input.timezone !== undefined && input.timezone !== currentTz) {
    if (!sys.isSim && !(await sys.exists(`/usr/share/zoneinfo/${input.timezone}`))) {
      throw badRequest(m('Zona waktu tidak dikenal oleh server ini.', 'This time zone is not known to the server.'));
    }
    await sys.exec('timedatectl', ['set-timezone', input.timezone], { timeoutMs: 15_000 });
    patchSetting<ServerSettings>('server', { timezone: input.timezone });
  } else if (input.timezone !== undefined && input.timezone !== s.timezone) {
    patchSetting<ServerSettings>('server', { timezone: input.timezone });
  }
  if (input.ntp_servers) {
    const servers = [...new Set(input.ntp_servers.map((x) => x.toLowerCase()))];
    const res = await applyFiles(
      [{ path: NTP_DROPIN, content: `# Managed by Krevia Panel\n[Time]\nNTP=${servers.join(' ')}\nFallbackNTP=ntp.ubuntu.com\n` }],
      async () => ({ ok: true, output: '' }),
    );
    if (!res.ok) throw conflict(m('Server NTP gagal disimpan.', 'Could not save NTP servers.'));
    await sys.exec('systemctl', ['restart', 'systemd-timesyncd'], { allowFail: true, timeoutMs: 20_000 });
    setSetting('server_time', { ...saved, ntp_servers: servers });
  }
  if (input.ntp_enabled !== undefined) {
    await sys.exec('timedatectl', ['set-ntp', input.ntp_enabled ? 'true' : 'false'], { timeoutMs: 15_000 });
    setSetting('server_time', { ...getSetting<TimeSettings>('server_time'), ntp_enabled: input.ntp_enabled });
  }
}

export async function syncTime() {
  const r = await sys.exec('systemctl', ['restart', 'systemd-timesyncd'], { allowFail: true, timeoutMs: 20_000 });
  if (r.code !== 0) throw conflict(m(`Sinkronisasi waktu gagal: ${tail(r.stderr)}`, `Time sync failed: ${tail(r.stderr)}`));
}

// ------------------------------------------------------------------------------------------------
// Resolvers
// ------------------------------------------------------------------------------------------------

export function validResolverIp(ip: string): boolean {
  const v = isIP(ip);
  if (!v) return false;
  if (v === 4) return !/^(0\.|255\.|22[4-9]\.|23\d\.)/.test(ip);
  return ip !== '::' && !/^ff/i.test(ip);
}

export async function readResolvers(): Promise<{ nameservers: string[]; search: string[]; source: 'panel' | 'system' }> {
  const file = await sys.readFile(RESOLVED_DROPIN);
  if (file) {
    const f = kv(file.split('\n').filter((l) => !l.startsWith('#')).join('\n'));
    return { nameservers: (f.DNS ?? '').split(/\s+/).filter(Boolean), search: (f.Domains ?? '').split(/\s+/).filter(Boolean), source: 'panel' };
  }
  if (!sys.isSim) {
    const upstream = (await sys.readFile('/run/systemd/resolve/resolv.conf')) ?? (await sys.readFile('/etc/resolv.conf')) ?? '';
    const ns = upstream.split('\n').map((l) => /^nameserver\s+(\S+)/.exec(l)?.[1]).filter((x): x is string => !!x && x !== '127.0.0.53');
    const search = (upstream.split('\n').map((l) => /^search\s+(.+)$/.exec(l)?.[1]).find(Boolean) ?? '').split(/\s+/).filter(Boolean);
    return { nameservers: ns, search, source: 'system' };
  }
  const saved = getSetting<ResolverSettings>('server_resolvers');
  return { nameservers: saved.nameservers, search: saved.search, source: 'system' };
}

export async function applyResolvers(input: { nameservers: string[]; search: string[]; verify: boolean }): Promise<{ verified: boolean | null }> {
  const content = ['# Managed by Krevia Panel', '[Resolve]', `DNS=${input.nameservers.join(' ')}`, ...(input.search.length ? [`Domains=${input.search.join(' ')}`] : []), ''].join('\n');
  let verified: boolean | null = null;
  const res = await applyFiles([{ path: RESOLVED_DROPIN, content }], async () => {
    const rs = await sys.exec('systemctl', ['restart', 'systemd-resolved'], { allowFail: true, timeoutMs: 20_000 });
    if (rs.code !== 0) return { ok: false, output: tail(rs.stderr) };
    if (!input.verify) return { ok: true, output: '' };
    const probe = await sys.exec('getent', ['hosts', 'acme-v02.api.letsencrypt.org'], { allowFail: true, timeoutMs: 15_000, simulate: () => ({ stdout: '172.65.32.248 acme-v02.api.letsencrypt.org' }) });
    verified = probe.code === 0;
    return { ok: verified, output: 'Resolver tidak menjawab / resolver did not answer' };
  });
  if (!res.ok) {
    await sys.exec('systemctl', ['restart', 'systemd-resolved'], { allowFail: true, timeoutMs: 20_000 });
    throw conflict(
      m('Resolver baru tidak bisa menjawab pencarian DNS, jadi pengaturan dikembalikan seperti semula. Periksa alamat IP resolver.', 'The new resolvers could not answer DNS lookups, so the previous settings were restored. Check the resolver addresses.'),
      { output: res.output },
    );
  }
  setSetting('server_resolvers', { nameservers: input.nameservers, search: input.search });
  return { verified };
}

// ------------------------------------------------------------------------------------------------
// Interfaces
// ------------------------------------------------------------------------------------------------

export interface InterfaceInfo {
  name: string;
  state: string;
  mac: string | null;
  addresses: { address: string; family: 4 | 6; prefix: number }[];
}

export async function listInterfaces(): Promise<InterfaceInfo[]> {
  const r = await sys.exec('ip', ['-j', 'addr', 'show'], { allowFail: true, timeoutMs: 10_000, simulate: () => ({ stdout: simInterfacesJson(server().ip_address || '103.150.10.20') }) });
  try {
    const data = JSON.parse(r.stdout) as any[];
    return data.map((i) => ({
      name: String(i.ifname),
      state: String(i.operstate ?? 'UNKNOWN').toLowerCase(),
      mac: i.address ?? null,
      addresses: (i.addr_info ?? []).map((a: any) => ({ address: String(a.local), family: a.family === 'inet6' ? 6 : 4, prefix: Number(a.prefixlen) })),
    }));
  } catch {
    return [];
  }
}

/** Addresses that exist on this host (sim: everything counts as present). */
export function localAddresses(): Set<string> {
  const out = new Set<string>();
  for (const list of Object.values(os.networkInterfaces())) for (const a of list ?? []) out.add(a.address);
  return out;
}

// ------------------------------------------------------------------------------------------------
// System cron (read only)
// ------------------------------------------------------------------------------------------------

export interface CronEntry {
  source: string;
  schedule: string;
  user: string;
  command: string;
}

const CRON_ALIASES = new Set(['@reboot', '@yearly', '@annually', '@monthly', '@weekly', '@daily', '@midnight', '@hourly']);

export function parseCronFile(source: string, text: string, withUser: boolean): CronEntry[] {
  const out: CronEntry[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || /^[A-Za-z_][A-Za-z0-9_]*\s*=/.test(line)) continue;
    const parts = line.split(/\s+/);
    let schedule: string;
    let rest: string[];
    if (CRON_ALIASES.has(parts[0])) {
      schedule = parts[0];
      rest = parts.slice(1);
    } else {
      schedule = parts.slice(0, 5).join(' ');
      rest = parts.slice(5);
    }
    if (!rest.length) continue;
    const user = withUser ? rest.shift()! : 'root';
    if (!rest.length) continue;
    out.push({ source, schedule, user, command: rest.join(' ').slice(0, 1000) });
  }
  return out;
}

export async function systemCron() {
  const entries: CronEntry[] = [];
  const crontab = (await sys.readFile('/etc/crontab')) ?? (sys.isSim ? SIM_CRONTAB : '');
  entries.push(...parseCronFile('/etc/crontab', crontab, true));

  let names = (await sys.readDir('/etc/cron.d').catch(() => [])).filter((n) => !n.startsWith('.') && !n.endsWith('.dpkg-old') && !n.endsWith('.dpkg-dist'));
  const simD = sys.isSim && names.length === 0;
  if (simD) names = Object.keys(SIM_CRON_D);
  for (const n of names.sort()) {
    const text = simD ? SIM_CRON_D[n] : await sys.readFile(`/etc/cron.d/${n}`);
    if (text) entries.push(...parseCronFile(`/etc/cron.d/${n}`, text, true));
  }

  const root = await sys.exec('crontab', ['-l', '-u', 'root'], { allowFail: true, timeoutMs: 10_000, simulate: () => ({ stdout: SIM_ROOT_CRONTAB }) });
  if (root.code === 0) entries.push(...parseCronFile('crontab -u root', root.stdout, false));

  const dirs: Record<string, string[]> = {};
  for (const d of ['cron.hourly', 'cron.daily', 'cron.weekly', 'cron.monthly']) {
    let files = (await sys.readDir(`/etc/${d}`).catch(() => [])).filter((n) => !n.startsWith('.'));
    if (sys.isSim && files.length === 0) files = SIM_CRON_DIRS[d];
    dirs[d] = files.sort();
  }

  const timers = await sys.exec('systemctl', ['list-timers', '--all', '--no-pager', '--no-legend'], {
    allowFail: true,
    timeoutMs: 10_000,
    simulate: () => ({ stdout: SIM_TIMERS.map((t) => `${t.next}  ${t.last}  ${t.unit}  ${t.activates}`).join('\n') }),
  });
  const timerList = timers.code === 0
    ? timers.stdout.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
        const mm = /(\S+\.timer)\s+(\S+\.service|-)\s*$/.exec(l);
        return mm ? { unit: mm[1], activates: mm[2] === '-' ? null : mm[2], line: l.slice(0, 200) } : null;
      }).filter((x): x is { unit: string; activates: string | null; line: string } => !!x)
    : [];
  return { entries, directories: dirs, timers: timerList };
}

// ------------------------------------------------------------------------------------------------
// Reboot
// ------------------------------------------------------------------------------------------------

export async function requestReboot(by: string, delayMinutes: number): Promise<{ scheduled_at: string | null; immediate: boolean }> {
  const now = sqlDate();
  const state = getSetting<RebootState>('server_reboot');
  if (delayMinutes > 0) {
    await sys.exec('shutdown', ['-r', `+${delayMinutes}`, 'Server akan dimulai ulang oleh administrator Krevia Panel / Server reboot scheduled by Krevia Panel'], { timeoutMs: 15_000 });
    const at = sqlDate(new Date(Date.now() + delayMinutes * 60_000));
    setSetting('server_reboot', { ...state, scheduled_at: at, requested_by: by, requested_at: now });
    return { scheduled_at: at, immediate: false };
  }
  setSetting('server_reboot', { ...state, scheduled_at: null, requested_by: by, requested_at: now, last_reboot_requested_at: now });
  if (sys.isSim) {
    await sys.exec('systemctl', ['reboot'], {});
    simulateBoot();
  } else {
    // answer the HTTP request first, then reboot
    setTimeout(() => { void sys.exec('systemctl', ['reboot'], { allowFail: true }); }, 3000).unref();
  }
  return { scheduled_at: null, immediate: true };
}

export async function cancelReboot(): Promise<boolean> {
  const state = getSetting<RebootState>('server_reboot');
  if (!state.scheduled_at) return false;
  await sys.exec('shutdown', ['-c'], { allowFail: true });
  setSetting('server_reboot', { ...state, scheduled_at: null });
  return true;
}

/** Sim only: a reboot resets uptime, clears "reboot required" and starts every service that is enabled at boot. */
export function simulateBoot() {
  simPatch({ boot_at: new Date().toISOString(), reboot_required: false, reboot_pkgs: [] });
  run(`UPDATE server_services SET active = enabled, failed = 0, since = NULL, updated_at = datetime('now')`);
}

/**
 * Timer: apply a due scheduled reboot in sim mode. Linux uses shutdown(8); there the timer only clears a schedule that
 * is more than 5 minutes overdue (the reboot happened, or someone ran `shutdown -c` by hand), so the UI never shows a stale one.
 */
export async function applyDueReboot() {
  const state = getSetting<RebootState>('server_reboot');
  if (!state.scheduled_at) return;
  if (!sys.isSim) {
    if (state.scheduled_at <= sqlDate(new Date(Date.now() - 5 * 60_000))) {
      setSetting('server_reboot', { ...state, scheduled_at: null, last_reboot_requested_at: state.scheduled_at });
    }
    return;
  }
  if (state.scheduled_at <= sqlDate()) {
    setSetting('server_reboot', { ...state, scheduled_at: null, last_reboot_requested_at: sqlDate() });
    await sys.exec('systemctl', ['reboot'], {});
    simulateBoot();
  }
}
