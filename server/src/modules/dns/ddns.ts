/**
 * Dynamic DNS: a secret token URL updates one A/AAAA record of a zone owned by the account.
 * Only the sha256 of the token is stored; the token itself is shown once (create / rotate).
 */
import { isIP } from 'node:net';
import { z } from 'zod';
import { deleteRecord, getZone, relativeName, upsertManagedRecord } from '../../core/dns.ts';
import { all, get, insert, run, scalar } from '../../core/db.ts';
import { badRequest, conflict, httpError } from '../../core/http.ts';
import { getSetting, type ServerSettings } from '../../core/settings.ts';
import type { AccountRow, RecordRow, ZoneRow } from '../../core/types.ts';
import { randomToken, sha256, sqlDate } from '../../core/util.ts';
import { assertRecordAllowed, mutateZone, snapshotZone, restoreZone } from './records.ts';
import { applyZone } from '../../core/dns.ts';
import { dnsSettings, safeValidateRecord as validateRecord } from './settings.ts';

export const TOKEN_PREFIX = 'kpddns_';

export interface DdnsRow {
  id: number;
  account_id: number;
  zone_id: number;
  name: string;
  type: 'A' | 'AAAA';
  ttl: number;
  description: string | null;
  token_hash: string;
  token_hint: string;
  enabled: number;
  last_ip: string | null;
  last_update_at: string | null;
  last_client_ip: string | null;
  update_count: number;
  created_at: string;
}

export const ddnsCreateSchema = z.object({
  zone_id: z.coerce.number().int().positive({ error: 'Pilih zona DNS. / Choose a DNS zone.' }),
  name: z.string().trim().min(1, { error: 'Nama host wajib diisi (@ untuk root domain). / Host name is required (@ for the root).' }).max(253),
  type: z.string().trim().transform((v) => v.toUpperCase()).pipe(z.enum(['A', 'AAAA'], { error: 'Tipe harus A atau AAAA. / Type must be A or AAAA.' })).default('A'),
  ttl: z.coerce.number().int().min(30, { error: 'TTL minimal 30 detik. / TTL must be at least 30 seconds.' }).max(86400).optional(),
  description: z.string().trim().max(200).optional(),
});
export const ddnsUpdateSchema = z.object({
  enabled: z.boolean().optional(),
  ttl: z.coerce.number().int().min(30).max(86400).optional(),
  description: z.string().trim().max(200).nullable().optional(),
});

export function publicDdnsUrl(token: string): string {
  const s = getSetting<ServerSettings>('server');
  return `https://${s.hostname}/api/dns/ddns/${token}`;
}

export function serializeDdns(row: DdnsRow, zoneName: string, extra: { token?: string } = {}) {
  return {
    id: row.id,
    zone_id: row.zone_id,
    zone: zoneName,
    name: row.name,
    hostname: row.name === '@' ? zoneName : `${row.name}.${zoneName}`,
    type: row.type,
    ttl: row.ttl,
    description: row.description,
    enabled: !!row.enabled,
    token_hint: `…${row.token_hint}`,
    last_ip: row.last_ip,
    last_update_at: row.last_update_at,
    last_client_ip: row.last_client_ip,
    update_count: row.update_count,
    created_at: row.created_at,
    ...(extra.token ? { token: extra.token, update_url: publicDdnsUrl(extra.token) } : {}),
  };
}

/** Public IP that is acceptable as a DDNS target (no loopback / unspecified / multicast / link-local). */
export function assertPublicishIp(ip: string) {
  const v = isIP(ip);
  const bad =
    v === 0 ||
    (v === 4 && (/^(0|127)\./.test(ip) || /^169\.254\./.test(ip) || Number(ip.split('.')[0]) >= 224)) ||
    (v === 6 && (/^(::1?|fe80:|ff[0-9a-f]{2}:)/i.test(ip) || /^::ffff:/i.test(ip)));
  if (bad) throw badRequest({ id: `Alamat IP ${ip} tidak bisa dipakai untuk DNS dinamis (loopback, multicast, atau tidak valid).`, en: `The address ${ip} cannot be used for dynamic DNS (loopback, multicast or invalid).` });
}

export function normalizeClientIp(ip: string): string {
  return ip.replace(/^::ffff:/i, '');
}

export async function createDdns(account: AccountRow, zone: ZoneRow, body: z.infer<typeof ddnsCreateSchema>) {
  if (zone.account_id !== account.id) throw httpError.notFound();
  const max = dnsSettings().ddns_max_per_account;
  if (max > 0 && scalar('SELECT COUNT(*) FROM dns_ddns WHERE account_id = ?', account.id) >= max) {
    throw httpError.limit({ id: `Batas DNS dinamis (${max} host) sudah tercapai.`, en: `The dynamic DNS limit (${max} hosts) has been reached.` });
  }
  const rel = relativeName(body.name.toLowerCase(), zone.name);
  // validate the name using the core rules (checks labels and the `@` shorthand)
  const probe = validateRecord(zone.name, { name: rel, type: body.type, content: body.type === 'A' ? '192.0.2.1' : '2001:db8::1' });
  assertRecordAllowed(zone, { ...probe, managed_by: 'ddns' }, { staff: false });
  if (get('SELECT id FROM dns_ddns WHERE zone_id = ? AND name = ? AND type = ?', zone.id, probe.name, body.type)) {
    throw conflict({
      id: `Nama "${probe.name}" (${body.type}) sudah memakai DNS dinamis.`,
      en: `The name "${probe.name}" (${body.type}) already uses dynamic DNS.`,
    });
  }
  const clash = get<RecordRow>('SELECT * FROM dns_records WHERE zone_id = ? AND name = ? AND type = ?', zone.id, probe.name, body.type);
  if (clash) {
    throw conflict({
      id: `Sudah ada record ${body.type} bernama "${probe.name}". Hapus record tersebut dulu agar bisa dikelola oleh DNS dinamis.`,
      en: `A ${body.type} record named "${probe.name}" already exists. Delete it first so it can be managed by dynamic DNS.`,
    });
  }
  const token = TOKEN_PREFIX + randomToken(24);
  const ttl = body.ttl ?? dnsSettings().ddns_ttl;
  const id = insert('dns_ddns', {
    account_id: account.id,
    zone_id: zone.id,
    name: probe.name,
    type: body.type,
    ttl,
    description: body.description ?? null,
    token_hash: sha256(token),
    token_hint: token.slice(-4),
  });
  return { row: get<DdnsRow>('SELECT * FROM dns_ddns WHERE id = ?', id)!, token };
}

export function rotateDdnsToken(row: DdnsRow) {
  const token = TOKEN_PREFIX + randomToken(24);
  run('UPDATE dns_ddns SET token_hash = ?, token_hint = ? WHERE id = ?', sha256(token), token.slice(-4), row.id);
  return { row: get<DdnsRow>('SELECT * FROM dns_ddns WHERE id = ?', row.id)!, token };
}

/** Delete the DDNS entry and the record it maintained. */
export async function deleteDdns(row: DdnsRow) {
  const zone = getZone(row.zone_id);
  if (zone) {
    const rec = get<RecordRow>("SELECT * FROM dns_records WHERE zone_id = ? AND name = ? AND type = ? AND managed_by = 'ddns'", zone.id, row.name, row.type);
    if (rec) {
      await mutateZone(zone.id, () => deleteRecord(rec.id, { apply: false }));
    }
  }
  run('DELETE FROM dns_ddns WHERE id = ?', row.id);
}

export interface DdnsUpdateResult {
  ok: true;
  changed: boolean;
  ip: string;
  hostname: string;
  type: 'A' | 'AAAA';
  ttl: number;
}

/** Apply an update coming from the token URL. Throws friendly errors; `changed:false` = already up to date. */
export async function applyDdnsUpdate(row: DdnsRow, ip: string, clientIp: string): Promise<DdnsUpdateResult> {
  const zone = getZone(row.zone_id);
  if (!zone) throw httpError.notFound();
  if (row.type === 'A' && isIP(ip) !== 4) throw badRequest({ id: 'Entri ini mengelola record A (IPv4), tetapi alamat yang dikirim bukan IPv4. Kirim parameter ip=… atau buat entri AAAA.', en: 'This entry manages an A (IPv4) record but the address sent is not IPv4. Send ip=… or create an AAAA entry.' });
  if (row.type === 'AAAA' && isIP(ip) !== 6) throw badRequest({ id: 'Entri ini mengelola record AAAA (IPv6), tetapi alamat yang dikirim bukan IPv6.', en: 'This entry manages an AAAA (IPv6) record but the address sent is not IPv6.' });
  assertPublicishIp(ip);
  const hostname = row.name === '@' ? zone.name : `${row.name}.${zone.name}`;
  const current = get<RecordRow>("SELECT * FROM dns_records WHERE zone_id = ? AND name = ? AND type = ? AND managed_by = 'ddns'", zone.id, row.name, row.type);
  const norm = (v: string) => v.toLowerCase();
  const touch = (changed: boolean) =>
    run(
      'UPDATE dns_ddns SET last_client_ip = ?, update_count = update_count + 1, last_ip = ?, last_update_at = CASE WHEN ? THEN ? ELSE last_update_at END WHERE id = ?',
      clientIp, ip, changed ? 1 : 0, sqlDate(), row.id,
    );
  if (current && norm(current.content) === norm(ip) && current.ttl === row.ttl) {
    touch(false);
    return { ok: true, changed: false, ip, hostname, type: row.type, ttl: row.ttl };
  }
  const snap = snapshotZone(zone.id);
  try {
    await upsertManagedRecord(zone.name, 'ddns', { name: row.name, type: row.type, content: ip, ttl: row.ttl }, { apply: false });
    await applyZone(zone.id);
  } catch (err) {
    restoreZone(snap);
    throw err;
  }
  touch(true);
  return { ok: true, changed: true, ip, hostname, type: row.type, ttl: row.ttl };
}

export function findByToken(token: string): DdnsRow | undefined {
  if (!token.startsWith(TOKEN_PREFIX) || token.length > 120) return undefined;
  return get<DdnsRow>('SELECT * FROM dns_ddns WHERE token_hash = ?', sha256(token));
}

export function listDdns(accountId: number): DdnsRow[] {
  return all<DdnsRow>('SELECT * FROM dns_ddns WHERE account_id = ? ORDER BY id', accountId);
}

/** Tiny in-memory sliding window limiter (per key). */
const hits = new Map<string, number[]>();
export function throttled(key: string, limit: number, windowMs: number): boolean {
  const now = Date.now();
  const list = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  list.push(now);
  hits.set(key, list);
  if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((t) => now - t < windowMs)) hits.delete(k);
  return list.length > limit;
}
export function resetThrottle() {
  hits.clear();
}
