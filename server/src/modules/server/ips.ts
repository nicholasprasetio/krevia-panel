/** IP address pool: shared/dedicated addresses, interface binding (netplan) and assignment to accounts. */
import { isIP } from 'node:net';
import type { SessionUser } from '../../core/types.ts';
import { accountScope } from '../../core/auth.ts';
import { all, get, paginate, run, scalar, tx } from '../../core/db.ts';
import { applyZone, updateRecord } from '../../core/dns.ts';
import { emit } from '../../core/events.ts';
import { badRequest, conflict, likeTerm, pickMsg, type Locale } from '../../core/http.ts';
import { getAccount } from '../../core/provision.ts';
import { getSetting, type ServerSettings } from '../../core/settings.ts';
import { allowCommands, sys } from '../../core/system.ts';
import type { AccountRow } from '../../core/types.ts';
import { rebuildAccount } from '../../core/webserver.ts';
import { m, serial, tail } from './common.ts';
import { listInterfaces } from './host.ts';

allowCommands(['ip', 'netplan']);

export const NETPLAN_FILE = '/etc/netplan/60-krevia-ips.yaml';

export interface IpRow {
  id: number;
  address: string;
  version: number;
  is_shared: number;
  account_id: number | null;
  note: string | null;
  created_at: string;
}

const mainAddress = () => getSetting<ServerSettings>('server').ip_address;

/** Canonical text form (IPv6 compressed, lowercase). */
export function canonicalIp(raw: string): string | null {
  const v = isIP(raw.trim());
  if (!v) return null;
  if (v === 4) return raw.trim();
  try {
    return new URL(`http://[${raw.trim()}]/`).hostname.replace(/^\[|\]$/g, '');
  } catch {
    return raw.trim().toLowerCase();
  }
}

/** Addresses that make no sense in a hosting pool. */
export function unusableIp(ip: string): boolean {
  if (isIP(ip) === 4) return /^(0\.|127\.|169\.254\.|22[4-9]\.|23\d\.|24\d\.|25[0-5]\.)/.test(ip);
  return ip === '::' || ip === '::1' || /^(ff|fe80)/i.test(ip);
}

/** Make sure the primary server address (and IPv6 when configured) is in the pool as a shared IP. */
export function ensureMainIps() {
  const s = getSetting<ServerSettings>('server');
  for (const [addr, note] of [
    [s.ip_address, 'IP utama server'],
    [s.ipv6_address, 'IPv6 utama server'],
  ] as const) {
    const ip = addr ? canonicalIp(addr) : null;
    if (!ip) continue;
    run('INSERT OR IGNORE INTO ip_addresses (address, version, is_shared, note) VALUES (?, ?, 1, ?)', ip, isIP(ip), note);
  }
}

export interface IpListOptions {
  user: SessionUser;
  page: number;
  perPage: number;
  search: string;
  status: string;
  sort: string;
  order: 'ASC' | 'DESC';
}

const IP_SORT: Record<string, string> = { address: 'i.version, i.address', note: 'i.note', created_at: 'i.created_at', id: 'i.id' };

export async function listIps(o: IpListOptions) {
  ensureMainIps();
  const where: string[] = [];
  const params: any[] = [];
  if (o.user.role !== 'super_admin') {
    const scope = accountScope(o.user, 'a');
    where.push(`(i.is_shared = 0 AND (i.account_id IS NULL OR i.account_id IN (SELECT a.id FROM accounts a WHERE ${scope.where})))`);
    params.push(...scope.params);
  }
  if (o.search) {
    const t = `%${likeTerm(o.search)}%`;
    where.push(`(i.address LIKE ? ESCAPE '\\' OR i.note LIKE ? ESCAPE '\\' OR a.username LIKE ? ESCAPE '\\' OR a.primary_domain LIKE ? ESCAPE '\\')`);
    params.push(t, t, t, t);
  }
  if (o.status === 'shared') where.push('i.is_shared = 1');
  else if (o.status === 'dedicated') where.push('i.is_shared = 0');
  else if (o.status === 'free') where.push('i.is_shared = 0 AND i.account_id IS NULL');
  else if (o.status === 'assigned') where.push('i.is_shared = 0 AND i.account_id IS NOT NULL');
  const sql = `SELECT i.*, a.username AS account_username, a.primary_domain AS account_domain,
      c.interface AS interface, c.prefix AS prefix, COALESCE(c.bound, 0) AS bound,
      (SELECT COUNT(*) FROM accounts x WHERE x.ip_address = i.address) AS usage
    FROM ip_addresses i
    LEFT JOIN accounts a ON a.id = i.account_id
    LEFT JOIN server_ip_config c ON c.ip_id = i.id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}`;
  const page = paginate<any>(sql, params, { page: o.page, perPage: o.perPage, orderBy: `${(IP_SORT[o.sort] ?? IP_SORT.address)} ${o.order}` });
  const present = await presentAddresses();
  const main = mainAddress();
  const items = page.items.map((r) => shape(r, present, main));
  // the summary covers what this user may see (a reseller only counts dedicated IPs that are free or theirs)
  const scope = o.user.role === 'super_admin' ? null : accountScope(o.user, 'a');
  const scopeSql = scope ? `(i.is_shared = 0 AND (i.account_id IS NULL OR i.account_id IN (SELECT a.id FROM accounts a WHERE ${scope.where})))` : '';
  const scopeParams: any[] = scope ? scope.params : [];
  const count = (extra: string) =>
    Number(scalar(`SELECT COUNT(*) FROM ip_addresses i WHERE ${[scopeSql, extra].filter(Boolean).join(' AND ') || '1'}`, ...scopeParams) ?? 0);
  const summary = {
    total: count(''),
    shared: count('i.is_shared = 1'),
    dedicated: count('i.is_shared = 0'),
    free_dedicated: count('i.is_shared = 0 AND i.account_id IS NULL'),
  };
  return { ...page, items, summary, main_address: main };
}

function shape(r: any, present: Set<string>, main: string) {
  return {
    id: r.id,
    address: r.address,
    version: r.version,
    is_shared: !!r.is_shared,
    is_main: r.address === main,
    account_id: r.account_id,
    account: r.account_id ? { id: r.account_id, username: r.account_username, primary_domain: r.account_domain } : null,
    accounts_using: Number(r.usage ?? 0),
    note: r.note,
    interface: r.interface ?? null,
    prefix: r.prefix ?? null,
    bound: !!r.bound,
    present: sys.isSim ? true : present.has(r.address),
    created_at: r.created_at,
  };
}

export function getIp(id: number): IpRow | undefined {
  return get<IpRow>('SELECT * FROM ip_addresses WHERE id = ?', id);
}

export async function ipView(id: number) {
  const r = get<any>(
    `SELECT i.*, a.username AS account_username, a.primary_domain AS account_domain, c.interface AS interface, c.prefix AS prefix, COALESCE(c.bound, 0) AS bound,
       (SELECT COUNT(*) FROM accounts x WHERE x.ip_address = i.address) AS usage
     FROM ip_addresses i LEFT JOIN accounts a ON a.id = i.account_id LEFT JOIN server_ip_config c ON c.ip_id = i.id WHERE i.id = ?`,
    id,
  );
  return r ? shape(r, await presentAddresses(), mainAddress()) : null;
}

async function presentAddresses(): Promise<Set<string>> {
  const out = new Set<string>();
  for (const i of await listInterfaces()) for (const a of i.addresses) out.add(canonicalIp(a.address) ?? a.address);
  return out;
}

// ------------------------------------------------------------------------------------------------
// Interface binding
// ------------------------------------------------------------------------------------------------

export async function defaultInterface(): Promise<string> {
  const list = await listInterfaces();
  return list.find((i) => i.name !== 'lo' && i.state !== 'down' && i.addresses.length)?.name ?? list.find((i) => i.name !== 'lo')?.name ?? 'eth0';
}

async function renderNetplan(): Promise<string | null> {
  const rows = all<{ address: string; interface: string; prefix: number }>(
    `SELECT i.address, c.interface, c.prefix FROM server_ip_config c JOIN ip_addresses i ON i.id = c.ip_id WHERE c.bound = 1 AND c.interface IS NOT NULL ORDER BY c.interface, i.address`,
  );
  if (!rows.length) return null;
  const byIf = new Map<string, string[]>();
  for (const r of rows) byIf.set(r.interface, [...(byIf.get(r.interface) ?? []), `${r.address}/${r.prefix}`]);
  const lines = ['# Managed by Krevia Panel - alamat IP tambahan', 'network:', '  version: 2', '  ethernets:'];
  for (const [name, addrs] of byIf) {
    lines.push(`    ${name}:`, '      addresses:', ...addrs.map((a) => `        - ${a}`));
  }
  return lines.join('\n') + '\n';
}

/** Re-render the netplan drop-in from server_ip_config; validated with `netplan generate`, restored on failure. */
export function syncNetplan(): Promise<void> {
  return serial('netplan', syncNetplanNow);
}

async function syncNetplanNow(): Promise<void> {
  const content = await renderNetplan();
  const previous = await sys.readFile(NETPLAN_FILE);
  if (content === null) {
    if (previous !== null) await sys.remove(NETPLAN_FILE);
    return;
  }
  await sys.writeFile(NETPLAN_FILE, content, { mode: 0o600, mkdir: true });
  const r = await sys.exec('netplan', ['generate'], { allowFail: true, timeoutMs: 30_000, simulate: () => ({ stdout: '' }) });
  if (r.code !== 0) {
    if (previous === null) await sys.remove(NETPLAN_FILE);
    else await sys.writeFile(NETPLAN_FILE, previous, { mode: 0o600 });
    throw conflict(
      m(`Netplan menolak konfigurasi alamat IP: ${tail(r.stderr || r.stdout, 6)}. Perubahan dibatalkan.`, `Netplan rejected the IP configuration: ${tail(r.stderr || r.stdout, 6)}. The change was rolled back.`),
    );
  }
}

export async function bindToInterface(ip: IpRow, iface: string, prefix: number): Promise<void> {
  const existing = get<any>('SELECT * FROM server_ip_config WHERE ip_id = ?', ip.id);
  run(
    `INSERT INTO server_ip_config (ip_id, interface, prefix, bound, updated_at) VALUES (?, ?, ?, 1, datetime('now'))
     ON CONFLICT(ip_id) DO UPDATE SET interface = excluded.interface, prefix = excluded.prefix, bound = 1, updated_at = datetime('now')`,
    ip.id, iface, prefix,
  );
  try {
    await syncNetplan();
  } catch (err) {
    if (existing) run('UPDATE server_ip_config SET interface = ?, prefix = ?, bound = ? WHERE ip_id = ?', existing.interface, existing.prefix, existing.bound, ip.id);
    else run('DELETE FROM server_ip_config WHERE ip_id = ?', ip.id);
    throw err;
  }
  const add = await sys.exec('ip', ['addr', 'add', `${ip.address}/${prefix}`, 'dev', iface], { allowFail: true, timeoutMs: 15_000 });
  if (add.code !== 0 && !/File exists/i.test(add.stderr)) {
    run('DELETE FROM server_ip_config WHERE ip_id = ?', ip.id);
    await syncNetplan().catch(() => {});
    throw conflict(m(`Alamat IP tidak bisa dipasang pada ${iface}: ${tail(add.stderr, 4)}`, `The address could not be added to ${iface}: ${tail(add.stderr, 4)}`));
  }
}

export async function unbindFromInterface(ip: IpRow): Promise<void> {
  const cfg = get<any>('SELECT * FROM server_ip_config WHERE ip_id = ?', ip.id);
  if (!cfg) return;
  run('DELETE FROM server_ip_config WHERE ip_id = ?', ip.id);
  await syncNetplan();
  if (cfg.bound && cfg.interface) await sys.exec('ip', ['addr', 'del', `${ip.address}/${cfg.prefix}`, 'dev', cfg.interface], { allowFail: true, timeoutMs: 15_000 });
}

export async function resolvePrefix(iface: string, version: number, wanted?: number): Promise<number> {
  if (wanted) return wanted;
  const info = (await listInterfaces()).find((i) => i.name === iface);
  const same = info?.addresses.find((a) => a.family === version);
  return same?.prefix ?? (version === 4 ? 32 : 128);
}

export async function assertInterface(name: string, locale: Locale = 'id'): Promise<void> {
  const list = await listInterfaces();
  if (!list.some((i) => i.name === name)) throw badRequest(m(`Antarmuka jaringan ${name} tidak ditemukan di server.`, `Network interface ${name} was not found on the server.`), { fields: { interface: pickMsg(m('Antarmuka tidak ditemukan', 'Interface not found'), locale) } });
}

// ------------------------------------------------------------------------------------------------
// Assignment of dedicated IPs
// ------------------------------------------------------------------------------------------------

async function moveDnsRecords(account: AccountRow, from: string, to: string): Promise<{ id: string; en: string }[]> {
  const warnings: { id: string; en: string }[] = [];
  if (!from || from === to) return warnings;
  const zones = all<{ id: number; name: string }>('SELECT id, name FROM dns_zones WHERE account_id = ?', account.id);
  for (const z of zones) {
    const recs = all<any>(`SELECT * FROM dns_records WHERE zone_id = ? AND type = 'A' AND content = ?`, z.id, from);
    if (!recs.length) continue;
    try {
      for (const r of recs) {
        await updateRecord(r.id, { name: r.name, type: 'A', content: to, ttl: r.ttl, priority: r.priority, managed_by: r.managed_by }, { apply: false });
      }
      await applyZone(z.id);
    } catch (err: any) {
      warnings.push(m(`Record A pada zona ${z.name} belum bisa dipindahkan otomatis: ${err?.message ?? err}`, `The A records of zone ${z.name} could not be moved automatically: ${err?.message ?? err}`));
    }
  }
  return warnings;
}

export interface AssignResult {
  account: AccountRow;
  ip: IpRow | null;
  previous: string | null;
  warnings: { id: string; en: string }[];
}

async function switchAddress(account: AccountRow, target: { address: string; row: IpRow | null }): Promise<AssignResult> {
  const previous = account.ip_address;
  const warnings: { id: string; en: string }[] = [];
  const oldDedicated = all<IpRow>('SELECT * FROM ip_addresses WHERE account_id = ? AND is_shared = 0', account.id);
  tx(() => {
    // re-check inside the transaction: a parallel request may have taken this dedicated IP after our first look
    if (target.row && !target.row.is_shared) {
      const holder = get<{ account_id: number | null }>('SELECT account_id FROM ip_addresses WHERE id = ?', target.row.id);
      if (!holder) throw conflict(m('Alamat IP ini baru saja dihapus dari daftar.', 'This IP address was just removed from the pool.'));
      if (holder.account_id && holder.account_id !== account.id) throw conflict(m('IP khusus ini sudah dipakai akun lain. Lepaskan dahulu dari akun tersebut.', 'This dedicated IP is already used by another account. Release it from that account first.'));
    }
    run('UPDATE accounts SET ip_address = ?, updated_at = datetime(\'now\') WHERE id = ?', target.address, account.id);
    run('UPDATE ip_addresses SET account_id = NULL WHERE account_id = ? AND is_shared = 0', account.id);
    if (target.row && !target.row.is_shared) run('UPDATE ip_addresses SET account_id = ? WHERE id = ?', account.id, target.row.id);
  });
  try {
    await rebuildAccount(account.id);
  } catch (err) {
    tx(() => {
      run('UPDATE accounts SET ip_address = ? WHERE id = ?', previous, account.id);
      run('UPDATE ip_addresses SET account_id = NULL WHERE account_id = ? AND is_shared = 0', account.id);
      for (const o of oldDedicated) run('UPDATE ip_addresses SET account_id = ? WHERE id = ?', account.id, o.id);
    });
    await rebuildAccount(account.id).catch(() => {});
    throw err;
  }
  warnings.push(...(await moveDnsRecords(account, previous ?? mainAddress(), target.address)));
  const fresh = getAccount(account.id)!;
  warnings.push(...(await emit('account.updated', { account: fresh, changes: { ip_address: { from: previous, to: target.address } } })).map((e: any) => m(`Hook ${e.source ?? ''} gagal: ${e.message ?? ''}`, `Hook ${e.source ?? ''} failed: ${e.message ?? ''}`)));
  return { account: fresh, ip: target.row, previous, warnings };
}

export async function assignDedicated(account: AccountRow, ip: IpRow): Promise<AssignResult> {
  if (ip.is_shared) throw badRequest(m('Alamat ini adalah IP bersama. Pilih IP khusus (dedicated) untuk ditetapkan ke akun.', 'This is a shared IP. Choose a dedicated IP to assign to the account.'));
  if (ip.version !== 4) throw badRequest(m('Saat ini hanya IP khusus IPv4 yang bisa ditetapkan ke akun.', 'Only IPv4 dedicated IPs can be assigned to accounts for now.'));
  if (ip.account_id && ip.account_id !== account.id) throw conflict(m('IP khusus ini sudah dipakai akun lain. Lepaskan dahulu dari akun tersebut.', 'This dedicated IP is already used by another account. Release it from that account first.'));
  if (account.ip_address === ip.address && ip.account_id === account.id) {
    return { account, ip, previous: account.ip_address, warnings: [m('Akun ini sudah memakai IP tersebut.', 'The account already uses this IP.')] };
  }
  if (sys.isLinux && !(await presentAddresses()).has(ip.address)) {
    throw conflict(
      m(
        `IP ${ip.address} belum terpasang pada antarmuka jaringan server. Pasang dahulu (opsi "pasang ke antarmuka" saat menambah IP) atau minta penyedia server mengarahkannya.`,
        `IP ${ip.address} is not configured on a server network interface yet. Add it first (use the "configure on interface" option) or ask your provider to route it.`,
      ),
    );
  }
  return switchAddress(account, { address: ip.address, row: ip });
}

export async function releaseDedicated(account: AccountRow): Promise<AssignResult> {
  const row = get<IpRow>('SELECT * FROM ip_addresses WHERE account_id = ? AND is_shared = 0', account.id);
  if (!row) throw conflict(m('Akun ini tidak memakai IP khusus.', 'This account does not use a dedicated IP.'));
  ensureMainIps();
  const main = mainAddress();
  return switchAddress(account, { address: main, row: get<IpRow>('SELECT * FROM ip_addresses WHERE address = ?', main) ?? null });
}

export function accountIpInfo(account: AccountRow) {
  const row = account.ip_address ? get<IpRow>('SELECT * FROM ip_addresses WHERE address = ?', account.ip_address) : undefined;
  return {
    address: account.ip_address ?? mainAddress(),
    dedicated: !!row && !row.is_shared && row.account_id === account.id,
    shared_with: row?.is_shared ? Number(scalar('SELECT COUNT(*) FROM accounts WHERE ip_address = ?', account.ip_address ?? '') ?? 0) : 0,
    server_ip: mainAddress(),
  };
}
