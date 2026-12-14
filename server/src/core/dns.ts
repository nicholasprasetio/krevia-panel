/**
 * DNS zone service (BIND9 backend). Zones and records live in SQLite; applyZone()
 * renders the zone file, validates it and reloads BIND (recorded in sim mode).
 *
 *   createZone('example.com', account.id, { ip })
 *   addRecord(zoneId, { name: 'blog', type: 'A', content: '1.2.3.4' })
 *   upsertManagedRecord('example.com', 'mail', { name: 'default._domainkey', type: 'TXT', content: 'v=DKIM1; ...' })
 *   removeManagedRecords('example.com', 'mail')
 *   await applyZone(zoneId)
 */
import { isIP } from 'node:net';
import { all, get, insert, run, tx } from './db.ts';
import { badRequest } from './http.ts';
import { getSetting, type ServerSettings } from './settings.ts';
import { sys } from './system.ts';
import type { RecordRow, ZoneRow } from './types.ts';
import { normalizeDomain } from './validators.ts';

export const RECORD_TYPES = ['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'SRV', 'CAA', 'NS', 'PTR', 'ALIAS'] as const;
export type RecordType = (typeof RECORD_TYPES)[number];

export interface RecordInput {
  name: string;
  type: string;
  content: string;
  ttl?: number;
  priority?: number | null;
  managed_by?: string | null;
}

export const ZONE_DIR = '/etc/bind/krevia';
export const ZONES_CONF = '/etc/bind/named.conf.krevia';

export function zoneFilePath(zone: string) {
  return `${ZONE_DIR}/db.${zone}`;
}

/** Serial in YYYYMMDDnn form that always increases. */
export function nextSerial(current?: number): number {
  const d = new Date();
  const base = Number(`${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}00`);
  if (!current || current < base) return base + 1;
  return current + 1;
}

function fqdn(name: string): string {
  return name.endsWith('.') ? name : `${name}.`;
}

export type DefaultRecordsProvider = (zone: string, ip: string) => RecordInput[] | null | undefined;
let defaultRecordsProvider: DefaultRecordsProvider | null = null;

/** The dns module registers the admin-editable DNS template here (falls back to the built-in records). */
export function registerDefaultRecordsProvider(fn: DefaultRecordsProvider) {
  defaultRecordsProvider = fn;
}

/** Default records for a new hosting zone. */
export function defaultRecords(zone: string, ip: string): RecordInput[] {
  if (defaultRecordsProvider) {
    try {
      const custom = defaultRecordsProvider(zone, ip);
      if (custom?.length) return withNameserverGlue(zone, custom);
    } catch (err) {
      console.error('[dns] template provider failed, using built-in records:', err);
    }
  }
  return withNameserverGlue(zone, builtinDefaultRecords(zone, ip));
}

/**
 * A zone whose own name holds the server's nameservers (prasetiokreasi.com for ns1/ns2.prasetiokreasi.com) must carry
 * their address records, or BIND refuses to load it ("NS has no address records") and account creation fails.
 * Adds an A/AAAA for each in-zone nameserver the records do not already resolve (ns IP from server settings, else the server IP).
 */
export function withNameserverGlue(zone: string, recs: RecordInput[]): RecordInput[] {
  const s = getSetting<ServerSettings>('server');
  const apex = zone.toLowerCase().replace(/\.$/, '');
  const out = [...recs];
  for (const [ns, nsIp] of [[s.ns1, s.ns1_ip], [s.ns2, s.ns2_ip]] as const) {
    const host = (ns ?? '').toLowerCase().replace(/\.$/, '');
    if (!host || (host !== apex && !host.endsWith(`.${apex}`))) continue;
    const name = host === apex ? '@' : host.slice(0, -(apex.length + 1));
    if (out.some((r) => (r.type === 'A' || r.type === 'AAAA') && r.name.toLowerCase() === name)) continue;
    const addr = nsIp || s.ip_address;
    if (!addr || !isIP(addr)) continue;
    out.push({ name, type: isIP(addr) === 6 ? 'AAAA' : 'A', content: addr, ttl: s.default_ttl || 14400, managed_by: 'system' });
  }
  return out;
}

/** Built-in default records (used when no template is configured). */
export function builtinDefaultRecords(zone: string, ip: string): RecordInput[] {
  const s = getSetting<ServerSettings>('server');
  const ttl = s.default_ttl || 14400;
  const recs: RecordInput[] = [
    { name: '@', type: 'NS', content: fqdn(s.ns1), ttl: 86400, managed_by: 'system' },
    { name: '@', type: 'NS', content: fqdn(s.ns2), ttl: 86400, managed_by: 'system' },
    { name: '@', type: isIP(ip) === 6 ? 'AAAA' : 'A', content: ip, ttl, managed_by: 'system' },
    { name: 'www', type: 'CNAME', content: fqdn(zone), ttl, managed_by: 'system' },
    { name: 'mail', type: isIP(ip) === 6 ? 'AAAA' : 'A', content: ip, ttl, managed_by: 'system' },
    { name: 'ftp', type: 'CNAME', content: fqdn(zone), ttl, managed_by: 'system' },
    { name: 'webmail', type: 'CNAME', content: fqdn(zone), ttl, managed_by: 'system' },
    { name: '@', type: 'MX', content: fqdn(`mail.${zone}`), priority: 10, ttl, managed_by: 'system' },
    { name: '@', type: 'TXT', content: `v=spf1 a mx ${isIP(ip) === 6 ? 'ip6' : 'ip4'}:${ip} ~all`, ttl, managed_by: 'system' },
    { name: '_dmarc', type: 'TXT', content: `v=DMARC1; p=none; rua=mailto:postmaster@${zone}`, ttl, managed_by: 'system' },
    { name: '@', type: 'CAA', content: '0 issue "letsencrypt.org"', ttl, managed_by: 'system' },
  ];
  if (s.ipv6_address && isIP(ip) === 4) {
    recs.push({ name: '@', type: 'AAAA', content: s.ipv6_address, ttl, managed_by: 'system' });
  }
  return recs;
}

/** Validate and normalise one record. Throws 400 with a helpful message. */
export function validateRecord(zone: string, rec: RecordInput): RecordInput {
  const type = rec.type.toUpperCase();
  if (!(RECORD_TYPES as readonly string[]).includes(type)) throw badRequest({ id: `Tipe record ${type} tidak didukung.`, en: `Record type ${type} is not supported.` });
  let name = rec.name.trim().toLowerCase();
  if (name === '' || name === zone || name === `${zone}.`) name = '@';
  if (name.endsWith(`.${zone}.`)) name = name.slice(0, -(zone.length + 2));
  else if (name.endsWith(`.${zone}`)) name = name.slice(0, -(zone.length + 1));
  if (name !== '@' && !/^(\*\.)?([a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?)(\.[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?)*$|^\*$/.test(name)) {
    throw badRequest({ id: 'Nama record tidak valid.', en: 'Invalid record name.' });
  }
  let content = rec.content.trim();
  const ttl = Math.max(60, Math.min(604800, Number(rec.ttl ?? 14400) || 14400));
  let priority = rec.priority ?? null;
  const hostTarget = (v: string) => {
    if (v === '@') return fqdn(zone);
    const n = normalizeDomain(v);
    if (!n) throw badRequest({ id: 'Target harus berupa nama host yang valid.', en: 'Target must be a valid hostname.' });
    return fqdn(n);
  };
  switch (type) {
    case 'A':
      if (isIP(content) !== 4) throw badRequest({ id: 'Record A membutuhkan alamat IPv4.', en: 'An A record needs an IPv4 address.' });
      break;
    case 'AAAA':
      if (isIP(content) !== 6) throw badRequest({ id: 'Record AAAA membutuhkan alamat IPv6.', en: 'An AAAA record needs an IPv6 address.' });
      break;
    case 'CNAME':
    case 'NS':
    case 'PTR':
    case 'ALIAS':
      content = hostTarget(content);
      break;
    case 'MX':
      content = hostTarget(content);
      priority = Number(priority ?? 10);
      if (!Number.isInteger(priority) || priority < 0 || priority > 65535) throw badRequest({ id: 'Prioritas MX 0–65535.', en: 'MX priority must be 0–65535.' });
      break;
    case 'TXT':
      content = content.replace(/^"(.*)"$/s, '$1');
      if (!content.length || content.length > 4000) throw badRequest({ id: 'Isi TXT kosong atau terlalu panjang.', en: 'TXT content is empty or too long.' });
      break;
    case 'SRV': {
      // "weight port target", priority separate
      const parts = content.split(/\s+/);
      if (parts.length !== 3) throw badRequest({ id: 'Format SRV: bobot port target (contoh: 5 5060 sip.example.com).', en: 'SRV format: weight port target (e.g. 5 5060 sip.example.com).' });
      const [w, p, t] = parts;
      if (!/^\d+$/.test(w) || !/^\d+$/.test(p)) throw badRequest({ id: 'Bobot dan port SRV harus angka.', en: 'SRV weight and port must be numbers.' });
      content = `${w} ${p} ${t === '.' ? '.' : hostTarget(t)}`;
      priority = Number(priority ?? 0);
      break;
    }
    case 'CAA': {
      const m = /^(\d{1,3})\s+(issue|issuewild|iodef)\s+"?([^"]+)"?$/i.exec(content);
      if (!m) throw badRequest({ id: 'Format CAA: 0 issue "letsencrypt.org"', en: 'CAA format: 0 issue "letsencrypt.org"' });
      content = `${m[1]} ${m[2].toLowerCase()} "${m[3]}"`;
      break;
    }
  }
  if (type === 'CNAME' && name === '@') throw badRequest({ id: 'CNAME tidak boleh di root domain (@). Gunakan A atau ALIAS.', en: 'CNAME is not allowed at the zone apex (@). Use A or ALIAS.' });
  return { name, type, content, ttl, priority: type === 'MX' || type === 'SRV' ? priority : null, managed_by: rec.managed_by ?? null };
}

export function getZone(id: number): ZoneRow | undefined {
  return get<ZoneRow>('SELECT * FROM dns_zones WHERE id = ?', id);
}

export function getZoneByName(name: string): ZoneRow | undefined {
  return get<ZoneRow>('SELECT * FROM dns_zones WHERE name = ?', name.toLowerCase());
}

export function listRecords(zoneId: number): RecordRow[] {
  return all<RecordRow>(
    `SELECT * FROM dns_records WHERE zone_id = ?
     ORDER BY CASE type WHEN 'NS' THEN 0 WHEN 'A' THEN 1 WHEN 'AAAA' THEN 2 WHEN 'CNAME' THEN 3 WHEN 'MX' THEN 4 WHEN 'TXT' THEN 5 ELSE 6 END, name, id`,
    zoneId,
  );
}

/** Zone whose name is the longest suffix of host (e.g. blog.shop.example.com -> example.com). */
export function zoneForHost(host: string): ZoneRow | undefined {
  const labels = host.toLowerCase().split('.');
  for (let i = 0; i < labels.length - 1; i++) {
    const candidate = labels.slice(i).join('.');
    const z = getZoneByName(candidate);
    if (z) return z;
  }
  return undefined;
}

/** Relative record name of host inside zone ('@' for apex). */
export function relativeName(host: string, zone: string): string {
  const h = host.toLowerCase().replace(/\.$/, '');
  if (h === zone) return '@';
  return h.endsWith(`.${zone}`) ? h.slice(0, -(zone.length + 1)) : h;
}

function bumpSerial(zoneId: number) {
  const z = getZone(zoneId);
  if (z) run(`UPDATE dns_zones SET serial = ?, updated_at = datetime('now') WHERE id = ?`, nextSerial(z.serial), zoneId);
}

export async function createZone(name: string, accountId: number | null, opts: { ip?: string; records?: RecordInput[]; apply?: boolean } = {}): Promise<ZoneRow> {
  const zone = name.toLowerCase();
  const existing = getZoneByName(zone);
  if (existing) return existing;
  const s = getSetting<ServerSettings>('server');
  const ip = opts.ip || s.ip_address || '127.0.0.1';
  const id = tx(() => {
    const zoneId = insert('dns_zones', {
      account_id: accountId,
      name: zone,
      serial: nextSerial(),
      ttl: s.default_ttl || 14400,
      soa_email: `hostmaster.${zone}`,
    });
    for (const r of opts.records ?? defaultRecords(zone, ip)) {
      const v = validateRecord(zone, r);
      insert('dns_records', { zone_id: zoneId, ...v });
    }
    return zoneId;
  });
  if (opts.apply !== false) await applyZone(id, { newZone: true });
  return getZone(id)!;
}

export async function addRecord(zoneId: number, input: RecordInput, opts: { apply?: boolean } = {}): Promise<RecordRow> {
  const zone = getZone(zoneId);
  if (!zone) throw badRequest({ id: 'Zona DNS tidak ditemukan.', en: 'DNS zone not found.' });
  const v = validateRecord(zone.name, input);
  if (v.type === 'CNAME') {
    const clash = get('SELECT id FROM dns_records WHERE zone_id = ? AND name = ? AND type != ?', zoneId, v.name, 'CNAME');
    if (clash) throw badRequest({ id: `Sudah ada record lain bernama "${v.name}". CNAME tidak boleh berbagi nama.`, en: `Another record named "${v.name}" exists. A CNAME cannot share its name.` });
  } else {
    const cname = get('SELECT id FROM dns_records WHERE zone_id = ? AND name = ? AND type = ?', zoneId, v.name, 'CNAME');
    if (cname) throw badRequest({ id: `Nama "${v.name}" sudah dipakai record CNAME.`, en: `"${v.name}" is already used by a CNAME record.` });
  }
  const id = insert('dns_records', { zone_id: zoneId, ...v });
  bumpSerial(zoneId);
  if (opts.apply !== false) await applyZone(zoneId);
  return get<RecordRow>('SELECT * FROM dns_records WHERE id = ?', id)!;
}

export async function updateRecord(recordId: number, input: RecordInput, opts: { apply?: boolean } = {}): Promise<RecordRow> {
  const rec = get<RecordRow>('SELECT * FROM dns_records WHERE id = ?', recordId);
  if (!rec) throw badRequest({ id: 'Record tidak ditemukan.', en: 'Record not found.' });
  const zone = getZone(rec.zone_id)!;
  const v = validateRecord(zone.name, { ...input, managed_by: input.managed_by === undefined ? rec.managed_by : input.managed_by });
  run(
    `UPDATE dns_records SET name = ?, type = ?, content = ?, ttl = ?, priority = ?, managed_by = ?, updated_at = datetime('now') WHERE id = ?`,
    v.name, v.type, v.content, v.ttl ?? 14400, v.priority ?? null, v.managed_by ?? null, recordId,
  );
  bumpSerial(zone.id);
  if (opts.apply !== false) await applyZone(zone.id);
  return get<RecordRow>('SELECT * FROM dns_records WHERE id = ?', recordId)!;
}

export async function deleteRecord(recordId: number, opts: { apply?: boolean } = {}) {
  const rec = get<RecordRow>('SELECT * FROM dns_records WHERE id = ?', recordId);
  if (!rec) return;
  run('DELETE FROM dns_records WHERE id = ?', recordId);
  bumpSerial(rec.zone_id);
  if (opts.apply !== false) await applyZone(rec.zone_id);
}

/**
 * Create or replace the record owned by `managedBy` with the same name+type
 * (used by modules such as mail for DKIM, or domains for subdomain A records).
 */
export async function upsertManagedRecord(zoneName: string, managedBy: string, input: RecordInput, opts: { apply?: boolean; replaceAllOfType?: boolean } = {}) {
  const zone = getZoneByName(zoneName);
  if (!zone) return null;
  const v = validateRecord(zone.name, { ...input, managed_by: managedBy });
  const existing = get<RecordRow>(
    'SELECT * FROM dns_records WHERE zone_id = ? AND name = ? AND type = ? AND managed_by = ?',
    zone.id, v.name, v.type, managedBy,
  );
  if (existing) {
    run(`UPDATE dns_records SET content = ?, ttl = ?, priority = ?, updated_at = datetime('now') WHERE id = ?`, v.content, v.ttl ?? 14400, v.priority ?? null, existing.id);
  } else {
    insert('dns_records', { zone_id: zone.id, ...v });
  }
  bumpSerial(zone.id);
  if (opts.apply !== false) await applyZone(zone.id);
  return zone;
}

export async function removeManagedRecords(zoneName: string, managedBy: string, filter: { name?: string; type?: string } = {}, opts: { apply?: boolean } = {}) {
  const zone = getZoneByName(zoneName);
  if (!zone) return;
  let sql = 'DELETE FROM dns_records WHERE zone_id = ? AND managed_by = ?';
  const params: (string | number)[] = [zone.id, managedBy];
  if (filter.name) {
    sql += ' AND name = ?';
    params.push(filter.name);
  }
  if (filter.type) {
    sql += ' AND type = ?';
    params.push(filter.type);
  }
  if (run(sql, ...params).changes) {
    bumpSerial(zone.id);
    if (opts.apply !== false) await applyZone(zone.id);
  }
}

function quoteTxt(content: string): string {
  const chunks: string[] = [];
  for (let i = 0; i < content.length; i += 255) chunks.push(content.slice(i, i + 255));
  return chunks.map((c) => `"${c.replace(/(["\\])/g, '\\$1')}"`).join(' ');
}

/** Render a zone in BIND format. */
export function renderZone(zoneId: number): string {
  const z = getZone(zoneId);
  if (!z) throw new Error(`Zone ${zoneId} not found`);
  const s = getSetting<ServerSettings>('server');
  const recs = listRecords(zoneId);
  const lines = [
    `; Zone file for ${z.name} — generated by Krevia Panel. Manual edits will be overwritten.`,
    `$ORIGIN ${z.name}.`,
    `$TTL ${z.ttl}`,
    `@\tIN\tSOA\t${fqdn(s.ns1)} ${fqdn((z.soa_email ?? `hostmaster.${z.name}`).replace('@', '.'))} (`,
    `\t\t${z.serial}\t; serial`,
    `\t\t${z.refresh}\t; refresh`,
    `\t\t${z.retry}\t; retry`,
    `\t\t${z.expire}\t; expire`,
    `\t\t${z.minimum} )\t; minimum`,
    '',
  ];
  for (const r of recs) {
    const type = r.type === 'ALIAS' ? 'CNAME' : r.type; // BIND has no ALIAS; flattened to CNAME on non-apex names
    if (r.type === 'ALIAS' && r.name === '@') continue; // apex ALIAS needs resolution; handled by the DNS module
    let value = r.content;
    if (r.type === 'TXT') value = quoteTxt(r.content);
    if (r.type === 'MX' || r.type === 'SRV') value = `${r.priority ?? 0} ${r.content}`;
    lines.push(`${r.name}\t${r.ttl}\tIN\t${type}\t${value}`);
  }
  return lines.join('\n') + '\n';
}

/** Per-zone options the dns module contributes to named.conf.krevia (secondary DNS, DNSSEC). */
export interface ZoneConfOptions {
  /** replaces the default allow-transfer list; an empty array renders `allow-transfer { none; }` */
  allowTransfer?: string[];
  /** replaces the default also-notify list */
  alsoNotify?: string[];
  /** raw extra statements inside the zone block, e.g. 'dnssec-policy "default";' */
  extra?: string[];
}
export type ZoneConfProvider = (zone: ZoneRow) => ZoneConfOptions | null | undefined;
let zoneConfProvider: ZoneConfProvider | null = null;
/** The dns module registers per-zone named.conf options (secondary DNS lists, DNSSEC policy) here. */
export function registerZoneConfProvider(fn: ZoneConfProvider) {
  zoneConfProvider = fn;
}

/** Render named.conf.krevia listing every zone. */
export function renderZonesConf(): string {
  const s = getSetting<ServerSettings>('server');
  const defaultTransfer = [s.ns1_ip, s.ns2_ip].filter((ip) => ip && ip !== s.ip_address);
  const zones = all<ZoneRow>('SELECT * FROM dns_zones ORDER BY name');
  return (
    '// Generated by Krevia Panel — do not edit.\n' +
    zones
      .map((z) => {
        const o = zoneConfProvider?.(z) ?? {};
        const transfer = o.allowTransfer ?? defaultTransfer;
        const notify = o.alsoNotify ?? transfer;
        let body = 'zone "' + z.name + '" {\n\ttype primary;\n\tfile "' + zoneFilePath(z.name) + '";\n';
        if (transfer.length) body += '\tallow-transfer { ' + transfer.join('; ') + '; };\n';
        else if (o.allowTransfer) body += '\tallow-transfer { none; };\n';
        if (notify.length) body += '\talso-notify { ' + notify.join('; ') + '; };\n';
        for (const line of o.extra ?? []) body += '\t' + line + '\n';
        return body + '};\n';
      })
      .join('')
  );
}

/** Write the zone file + zone list, validate with named-checkzone and reload BIND. */
export async function applyZone(zoneId: number, opts: { newZone?: boolean } = {}) {
  const z = getZone(zoneId);
  if (!z) return;
  const file = zoneFilePath(z.name);
  const previous = await sys.readFile(file);
  await sys.writeFile(file, renderZone(zoneId), { mode: 0o644, owner: sys.isLinux ? 'bind' : undefined });
  const check = await sys.exec('named-checkzone', [z.name, file], {
    allowFail: true,
    accountId: z.account_id,
    simulate: () => ({ stdout: `zone ${z.name}/IN: loaded serial ${z.serial}\nOK\n` }),
  });
  if (check.code !== 0) {
    if (previous !== null) await sys.writeFile(file, previous);
    throw badRequest({ id: `Zona DNS tidak valid: ${check.stdout || check.stderr}`, en: `Invalid DNS zone: ${check.stdout || check.stderr}` });
  }
  if (opts.newZone || !(await sys.exists(ZONES_CONF))) {
    await sys.writeFile(ZONES_CONF, renderZonesConf(), { mode: 0o644 });
    await sys.exec('rndc', ['reconfig'], { allowFail: true, accountId: z.account_id });
  }
  await sys.exec('rndc', ['reload', z.name], { allowFail: true, accountId: z.account_id, simulate: () => ({ stdout: 'zone reload queued' }) });
}

export async function deleteZone(zoneId: number) {
  const z = getZone(zoneId);
  if (!z) return;
  run('DELETE FROM dns_zones WHERE id = ?', zoneId);
  await sys.writeFile(ZONES_CONF, renderZonesConf(), { mode: 0o644 });
  await sys.exec('rndc', ['reconfig'], { allowFail: true, accountId: z.account_id });
  await sys.remove(zoneFilePath(z.name));
}
