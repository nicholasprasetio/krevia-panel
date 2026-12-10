/**
 * Pure-FTPd integration: virtual users (pure-pw), sessions (pure-ftpwho), server settings (/etc/pure-ftpd/conf/*).
 * The panel database is the source of truth for FTP account metadata; passwords exist only inside Pure-FTPd's
 * own password database (/etc/pure-ftpd/pureftpd.passwd + .pdb) and are never stored by the panel.
 */
import path from 'node:path';
import { all, get, insert, run } from '../../core/db.ts';
import { assertLimit } from '../../core/features.ts';
import { httpError } from '../../core/http.ts';
import { getSetting, patchSetting, registerSettingDefaults } from '../../core/settings.ts';
import { sys, SysError } from '../../core/system.ts';
import type { AccountRow, DomainRow } from '../../core/types.ts';
import { cleanRel } from './paths.ts';
import { ensureDir } from './fsops.ts';

export interface FtpSettings {
  tls: 'disabled' | 'optional' | 'required';
  passive_min: number;
  passive_max: number;
  max_clients: number;
  max_per_ip: number;
  max_idle_minutes: number;
  /** always false — anonymous FTP is never allowed */
  anonymous: boolean;
  /** public IP announced for passive mode (blank = Pure-FTPd detects it); set it behind NAT */
  force_passive_ip: string;
}

export const FTP_DEFAULTS: FtpSettings = {
  tls: 'required',
  passive_min: 30000,
  passive_max: 30100,
  max_clients: 50,
  max_per_ip: 8,
  max_idle_minutes: 15,
  anonymous: false,
  force_passive_ip: '',
};

export const FTP_CONF_DIR = '/etc/pure-ftpd/conf';
export const FTP_CERT = '/etc/ssl/private/pure-ftpd.pem';
export const FTP_PDB = '/etc/pure-ftpd/pureftpd.pdb';
export const FTP_AUTH_DIR = '/etc/pure-ftpd/auth';
/** Debian's pure-ftpd-wrapper only enables an auth backend through a symlink in auth/ (ordered by name). */
const FTP_AUTH_LINKS: [string, string][] = [['50pure', '../conf/PureDB'], ['65unix', '../conf/UnixAuthentication']];

export function initFtpSettings() {
  registerSettingDefaults('ftp', FTP_DEFAULTS);
}

export const ftpSettings = (): FtpSettings => ({ ...FTP_DEFAULTS, ...getSetting<Partial<FtpSettings>>('ftp', FTP_DEFAULTS) });

export interface FtpRow {
  id: number;
  account_id: number;
  name: string;
  domain: string;
  login: string;
  directory: string;
  quota_mb: number;
  status: 'active' | 'suspended';
  created_at: string;
  updated_at: string;
}

export const publicFtp = (r: FtpRow) => ({
  id: r.id,
  name: r.name,
  domain: r.domain,
  login: r.login,
  directory: r.directory,
  quota_mb: r.quota_mb,
  status: r.status,
  created_at: r.created_at,
});

const friendly = (err: unknown, id: string, en: string) => {
  if (err instanceof SysError) return httpError.server({ id: `${id} (${err.stderr.trim().slice(0, 160) || 'pure-pw gagal'})`, en: `${en} (${err.stderr.trim().slice(0, 160) || 'pure-pw failed'})` });
  return err;
};

const pw = (password: string) => `${password}\n${password}\n`;

async function pureAdd(account: AccountRow, login: string, password: string, dirAbs: string, quotaMb: number) {
  const args = ['useradd', login, '-u', String(account.uid ?? 0), '-g', String(account.gid ?? 0), '-d', dirAbs];
  if (quotaMb > 0) args.push('-N', String(quotaMb));
  args.push('-m');
  await sys.exec('pure-pw', args, { input: pw(password), accountId: account.id });
}

export async function createFtpAccount(
  account: AccountRow, input: { name: string; domain?: string; password: string; directory?: string; quota_mb: number },
): Promise<FtpRow> {
  const domains = all<DomainRow>('SELECT name FROM domains WHERE account_id = ?', account.id).map((d) => d.name.toLowerCase());
  const domain = (input.domain ?? account.primary_domain).toLowerCase();
  if (!domains.includes(domain)) {
    throw httpError.badRequest({ id: 'Domain tidak ditemukan di akun ini.', en: 'That domain does not belong to this account.' });
  }
  const login = `${input.name}@${domain}`;
  if (get('SELECT 1 FROM files_ftp_accounts WHERE login = ?', login)) {
    throw httpError.conflict({ id: `Akun FTP ${login} sudah ada.`, en: `The FTP account ${login} already exists.` });
  }
  const count = Number(get<{ c: number }>('SELECT COUNT(*) c FROM files_ftp_accounts WHERE account_id = ?', account.id)?.c ?? 0);
  assertLimit(account, 'max_ftp_accounts', count);
  const directory = cleanRel(input.directory ?? 'public_html');
  const dir = await ensureDir(account, directory);
  try {
    await pureAdd(account, login, input.password, dir.abs, input.quota_mb);
  } catch (err) {
    throw friendly(err, 'Gagal membuat akun FTP di server.', 'Could not create the FTP account on the server.');
  }
  const id = insert('files_ftp_accounts', { account_id: account.id, name: input.name, domain, login, directory: dir.rel, quota_mb: input.quota_mb, status: account.status === 'suspended' ? 'suspended' : 'active' });
  return get<FtpRow>('SELECT * FROM files_ftp_accounts WHERE id = ?', id)!;
}

export async function updateFtpAccount(
  account: AccountRow, row: FtpRow, changes: { password?: string; directory?: string; quota_mb?: number },
): Promise<FtpRow> {
  try {
    if (changes.password) {
      await sys.exec('pure-pw', ['passwd', row.login, '-m'], { input: pw(changes.password), accountId: account.id });
    }
    const patch: Record<string, string | number> = {};
    const args = ['usermod', row.login];
    if (changes.directory !== undefined) {
      const dir = await ensureDir(account, cleanRel(changes.directory));
      args.push('-d', dir.abs);
      patch.directory = dir.rel;
    }
    if (changes.quota_mb !== undefined) {
      args.push('-N', changes.quota_mb > 0 ? String(changes.quota_mb) : '');
      patch.quota_mb = changes.quota_mb;
    }
    if (args.length > 2) {
      args.push('-m');
      await sys.exec('pure-pw', args, { accountId: account.id });
    }
    if (Object.keys(patch).length) run(`UPDATE files_ftp_accounts SET ${Object.keys(patch).map((k) => `${k} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`, ...Object.values(patch), row.id);
    else run(`UPDATE files_ftp_accounts SET updated_at = datetime('now') WHERE id = ?`, row.id);
  } catch (err) {
    throw friendly(err, 'Gagal memperbarui akun FTP di server.', 'Could not update the FTP account on the server.');
  }
  return get<FtpRow>('SELECT * FROM files_ftp_accounts WHERE id = ?', row.id)!;
}

export async function deleteFtpAccount(account: AccountRow, row: FtpRow, opts: { ignoreErrors?: boolean } = {}) {
  try {
    await sys.exec('pure-pw', ['userdel', row.login, '-m'], { accountId: account.id, allowFail: true });
  } catch (err) {
    if (!opts.ignoreErrors) throw friendly(err, 'Gagal menghapus akun FTP di server.', 'Could not delete the FTP account on the server.');
  }
  run('DELETE FROM files_ftp_accounts WHERE id = ?', row.id);
  dropSimSessions(row.login);
}

/** Block (suspend) or allow every virtual user of an account. */
export async function setFtpSuspended(account: AccountRow, suspended: boolean) {
  const rows = all<FtpRow>('SELECT * FROM files_ftp_accounts WHERE account_id = ?', account.id);
  for (const r of rows) {
    // deny every client address (IPv4 + IPv6); older builds that reject the IPv6 mask fall back to IPv4 only
    const res = await sys.exec('pure-pw', ['usermod', r.login, '-R', suspended ? '0.0.0.0/0,::/0' : '', '-m'], { accountId: account.id, allowFail: true });
    if (suspended && res.code !== 0) await sys.exec('pure-pw', ['usermod', r.login, '-R', '0.0.0.0/0', '-m'], { accountId: account.id, allowFail: true });
    run(`UPDATE files_ftp_accounts SET status = ?, updated_at = datetime('now') WHERE id = ?`, suspended ? 'suspended' : 'active', r.id);
    if (suspended) dropSimSessions(r.login);
  }
  if (suspended && sys.isLinux) {
    const logins = new Set([account.username, ...rows.map((r) => r.login)]);
    for (const s of await liveSessions()) if (logins.has(s.login)) await sys.exec('kill', ['-TERM', String(s.pid)], { allowFail: true });
  }
}

export function ftpLoginsOf(account: AccountRow): string[] {
  return [account.username, ...all<{ login: string }>('SELECT login FROM files_ftp_accounts WHERE account_id = ?', account.id).map((r) => r.login)];
}

// ------------------------------------------------------------------ sessions

export interface FtpSession {
  pid: number;
  login: string;
  state: string;
  file: string;
  peer: string;
  elapsed_seconds: number;
  local_port: number;
  current_bytes: number;
  total_bytes: number;
  percent: number;
}

const simSessions = new Map<string, FtpSession[]>();
const simBooted = Date.now();
let simPid = 24100;
const SIM_PEERS = ['198.51.100.142', '198.51.100.201', '198.51.100.21', '198.51.100.66']; // RFC 5737

function simFor(login: string, seed: number): FtpSession[] {
  let cur = simSessions.get(login);
  if (!cur) {
    cur = [];
    // deterministic, believable sessions for every other login so the demo UI is alive
    if (seed % 2 === 0) {
      cur.push({
        pid: simPid++, login, state: seed % 4 === 0 ? 'UP' : 'IDLE', file: seed % 4 === 0 ? 'wp-content/uploads/2026/12/banner-promo.jpg' : '',
        peer: SIM_PEERS[seed % SIM_PEERS.length], elapsed_seconds: 40 + seed * 17, local_port: 21,
        current_bytes: seed % 4 === 0 ? 1_450_000 : 0, total_bytes: seed % 4 === 0 ? 2_900_000 : 0, percent: seed % 4 === 0 ? 50 : 0,
      });
    }
    simSessions.set(login, cur);
  }
  return cur;
}

function dropSimSessions(login: string) {
  simSessions.delete(login);
}

export async function liveSessions(): Promise<FtpSession[]> {
  if (sys.isSim) {
    const logins = all<{ login: string; id: number; status: string }>(`SELECT login, id, status FROM files_ftp_accounts WHERE status = 'active'`);
    const out: FtpSession[] = [];
    for (const l of logins) for (const s of simFor(l.login, l.id)) out.push({ ...s, elapsed_seconds: s.elapsed_seconds + Math.floor((Date.now() - simBooted) / 1000) });
    await sys.exec('pure-ftpwho', [], { simulate: () => ({ stdout: out.map((s) => `${s.pid} | ${s.login} | ${s.elapsed_seconds}s | ${s.state} | ${s.file} | ${s.peer} | localhost | ${s.local_port} | ${s.current_bytes} | ${s.total_bytes} | ${s.percent}%`).join('\n') }) });
    return out;
  }
  const res = await sys.exec('pure-ftpwho', [], { allowFail: true });
  return parseFtpWho(res.stdout);
}

function elapsedToSeconds(s: string): number {
  const m = /(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?/.exec(s.trim());
  if (!m) return 0;
  return Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
}

/** Parse `pure-ftpwho` pipe-separated output: pid | account | elapsed | state | file | peer | local | port | current | total | % */
export function parseFtpWho(text: string): FtpSession[] {
  const out: FtpSession[] = [];
  for (const line of text.split('\n')) {
    const f = line.split('|').map((x) => x.trim());
    if (f.length < 8 || !/^\d+$/.test(f[0])) continue;
    out.push({
      pid: Number(f[0]), login: f[1], elapsed_seconds: elapsedToSeconds(f[2]) || Number(f[2].replace(/\D/g, '')) || 0, state: f[3] || 'IDLE',
      file: f[4] ?? '', peer: f[5] ?? '', local_port: Number(f[7]) || 21, current_bytes: Number(f[8]) || 0, total_bytes: Number(f[9]) || 0,
      percent: Number((f[10] ?? '0').replace('%', '')) || 0,
    });
  }
  return out;
}

export async function accountSessions(account: AccountRow): Promise<FtpSession[]> {
  const logins = new Set(ftpLoginsOf(account));
  return (await liveSessions()).filter((s) => logins.has(s.login));
}

export async function killSession(account: AccountRow, pid: number) {
  const s = (await accountSessions(account)).find((x) => x.pid === pid);
  if (!s) throw httpError.notFound({ id: 'Sesi FTP tidak ditemukan atau sudah berakhir.', en: 'The FTP session was not found or has already ended.' });
  await sys.exec('kill', ['-TERM', String(pid)], { accountId: account.id, allowFail: true });
  for (const [login, list] of simSessions) simSessions.set(login, list.filter((x) => x.pid !== pid));
  if (sys.isSim) {
    // keep the killed login from reappearing immediately
    const cur = simSessions.get(s.login);
    if (!cur) simSessions.set(s.login, []);
  }
  return s;
}

// ------------------------------------------------------------------ connection info / FileZilla

export function connectionInfo(account: AccountRow) {
  const server = getSetting<{ hostname: string; ip_address: string }>('server');
  const s = ftpSettings();
  return {
    host: server.hostname,
    host_alt: `ftp.${account.primary_domain}`,
    ip: account.ip_address ?? server.ip_address,
    port: 21,
    protocol: s.tls === 'disabled' ? 'FTP' : 'FTPES',
    protocol_label: s.tls === 'disabled' ? 'FTP (tanpa enkripsi)' : 'FTP dengan TLS eksplisit (FTPES)',
    tls: s.tls,
    passive_ports: `${s.passive_min}-${s.passive_max}`,
    main_login: account.username,
    home: account.home_dir,
    max_per_ip: s.max_per_ip,
  };
}

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function fileZillaXml(account: AccountRow, login: string, directory: string): string {
  const info = connectionInfo(account);
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<FileZilla3 version="3.66.0" platform="*nix">
  <Servers>
    <Server>
      <Host>${xml(info.host)}</Host>
      <Port>${info.port}</Port>
      <Protocol>${info.protocol === 'FTPES' ? 4 : 0}</Protocol>
      <Type>0</Type>
      <User>${xml(login)}</User>
      <Logontype>2</Logontype>
      <TimezoneOffset>0</TimezoneOffset>
      <PasvMode>MODE_DEFAULT</PasvMode>
      <MaximumMultipleConnections>0</MaximumMultipleConnections>
      <EncodingType>Auto</EncodingType>
      <BypassProxy>0</BypassProxy>
      <Name>${xml(`${login} - ${account.primary_domain}`)}</Name>
      <Comments>${xml(`Dibuat oleh Krevia Panel. Folder: /${directory}`)}</Comments>
      <LocalDir></LocalDir>
      <RemoteDir></RemoteDir>
      <SyncBrowsing>0</SyncBrowsing>
      <DirectoryComparison>0</DirectoryComparison>
    </Server>
  </Servers>
</FileZilla3>
`;
}

// ------------------------------------------------------------------ admin: server settings

const CONF_FILES = ['TLS', 'PassivePortRange', 'MaxClientsNumber', 'MaxClientsPerIP', 'MaxIdleTime', 'NoAnonymous', 'ChrootEveryone', 'PureDB', 'DontResolve', 'ForcePassiveIP', 'Umask', 'MinUID', 'UnixAuthentication'] as const;

export function renderFtpConf(s: FtpSettings): Record<(typeof CONF_FILES)[number], string | null> {
  return {
    TLS: s.tls === 'disabled' ? '0' : s.tls === 'optional' ? '1' : '2',
    PassivePortRange: `${s.passive_min} ${s.passive_max}`,
    MaxClientsNumber: String(s.max_clients),
    MaxClientsPerIP: String(s.max_per_ip),
    MaxIdleTime: String(s.max_idle_minutes),
    NoAnonymous: 'yes',
    ChrootEveryone: 'yes',
    PureDB: FTP_PDB,
    DontResolve: 'yes',
    ForcePassiveIP: s.force_passive_ip || null,
    Umask: '133 022',
    MinUID: '1000',
    UnixAuthentication: 'yes',
  };
}

export async function applyFtpSettings(next: FtpSettings): Promise<{ restarted: boolean }> {
  const prev = ftpSettings();
  if (sys.isLinux && next.tls !== 'disabled' && !(await sys.exists(FTP_CERT))) {
    throw httpError.badRequest({
      id: `Sertifikat TLS FTP (${FTP_CERT}) belum ada. Buat dulu sertifikatnya atau pilih TLS "nonaktif".`,
      en: `The FTP TLS certificate (${FTP_CERT}) does not exist yet. Create it first or set TLS to "disabled".`,
    });
  }
  const files = renderFtpConf(next);
  const backups = new Map<string, string | null>();
  for (const name of CONF_FILES) backups.set(name, await sys.readFile(`${FTP_CONF_DIR}/${name}`));
  const restore = async () => {
    for (const [name, content] of backups) {
      const p = `${FTP_CONF_DIR}/${name}`;
      if (content === null) await sys.remove(p).catch(() => {});
      else await sys.writeFile(p, content, { mode: 0o644 });
    }
  };
  try {
    for (const name of CONF_FILES) {
      const p = `${FTP_CONF_DIR}/${name}`;
      const value = files[name];
      if (value === null) {
        if (await sys.exists(p)) await sys.remove(p);
      } else {
        await sys.writeFile(p, `${value}\n`, { mode: 0o644 });
      }
    }
    // enable the PureDB (virtual users) and Unix (main login) backends — idempotent
    await sys.mkdir(FTP_AUTH_DIR, { mode: 0o755 });
    for (const [link, target] of FTP_AUTH_LINKS) await sys.exec('ln', ['-sfn', target, `${FTP_AUTH_DIR}/${link}`], { allowFail: true });
    // Pure-FTPd has no reload and no config test: restart, then make sure it is really up.
    await sys.service('pure-ftpd', 'restart', { allowFail: false });
    const active = await sys.service('pure-ftpd', 'is-active', { allowFail: true, simulate: () => ({ stdout: 'active' }) });
    if (active.code !== 0 || (active.stdout.trim() && active.stdout.trim() !== 'active')) throw new Error('pure-ftpd not active');
  } catch {
    await restore();
    await sys.service('pure-ftpd', 'restart', { allowFail: true });
    throw httpError.server({
      id: 'Pure-FTPd menolak pengaturan baru dan gagal berjalan. Pengaturan sebelumnya dipulihkan.',
      en: 'Pure-FTPd rejected the new settings and failed to start. The previous settings were restored.',
    });
  }
  if (prev.passive_min !== next.passive_min || prev.passive_max !== next.passive_max) {
    await sys.exec('ufw', ['allow', `${next.passive_min}:${next.passive_max}/tcp`, 'comment', 'krevia-ftp-passive'], { allowFail: true });
    await sys.exec('ufw', ['delete', 'allow', `${prev.passive_min}:${prev.passive_max}/tcp`], { allowFail: true });
  }
  patchSetting<FtpSettings>('ftp', next);
  return { restarted: true };
}

export async function ftpServiceStatus() {
  const res = await sys.service('pure-ftpd', 'is-active', { allowFail: true, simulate: () => ({ stdout: 'active' }) });
  const certPresent = sys.isSim ? true : await sys.exists(FTP_CERT);
  return { active: res.stdout.trim() === 'active', tls_certificate_present: certPresent, total_accounts: Number(get<{ c: number }>('SELECT COUNT(*) c FROM files_ftp_accounts')?.c ?? 0) };
}

export function ftpConfPath(name: string) {
  return path.posix.join(FTP_CONF_DIR, name);
}

