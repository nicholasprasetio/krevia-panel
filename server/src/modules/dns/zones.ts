/**
 * Zone-level helpers shared by the routes: summaries, named.conf handling (secondary DNS / DNSSEC),
 * glue hints and the full rebuild.
 */
import { applyZone, getZone, nextSerial, renderZonesConf, ZONE_DIR, ZONES_CONF, type RecordInput } from '../../core/dns.ts';
import { all, get, insert, json, run, scalar, tx } from '../../core/db.ts';
import { badRequest, pickMsg, type Locale } from '../../core/http.ts';
import { getSetting, type ServerSettings } from '../../core/settings.ts';
import { sys } from '../../core/system.ts';
import type { AccountRow, RecordRow, ZoneRow } from '../../core/types.ts';
import { recordCounts, restoreZone, snapshotZone } from './records.ts';
import { safeValidateRecord as validateRecord } from './settings.ts';

/** BIND working directory on Ubuntu (`directory` in named.conf.options); dnssec-policy keeps its keys here. */
export const BIND_WORKDIR = '/var/cache/bind';

export interface ZoneSettingsJson {
  /** 'signed' | 'unsigning' (policy "insecure" until the DS is removed at the registrar) */
  dnssec_state?: string | null;
  dnssec_changed_at?: string | null;
  [k: string]: unknown;
}

export function zoneSettings(zone: Pick<ZoneRow, 'settings'>): ZoneSettingsJson {
  return json<ZoneSettingsJson>(zone.settings, {});
}

/** `hostmaster.example.com` (stored) -> `hostmaster@example.com` (shown). */
export function soaEmailOf(zone: ZoneRow): string {
  const raw = zone.soa_email ?? `hostmaster.${zone.name}`;
  if (raw.includes('@')) return raw;
  const i = raw.indexOf('.');
  return i > 0 ? `${raw.slice(0, i)}@${raw.slice(i + 1)}` : raw;
}

export function apexNsRecords(): RecordInput[] {
  const s = getSetting<ServerSettings>('server');
  return [s.ns1, s.ns2].filter(Boolean).map((ns) => ({ name: '@', type: 'NS', content: ns, ttl: 86400, managed_by: 'system' }));
}

export function zoneSummary(zone: ZoneRow, account?: Pick<AccountRow, 'id' | 'username'> | null) {
  const st = zoneSettings(zone);
  const health = get<{ status: string; checked_at: string; simulated: number }>('SELECT status, checked_at, simulated FROM dns_health WHERE zone_id = ?', zone.id);
  const s = getSetting<ServerSettings>('server');
  return {
    id: zone.id,
    name: zone.name,
    account_id: zone.account_id,
    account: account ? { id: account.id, username: account.username } : null,
    serial: zone.serial,
    ttl: zone.ttl,
    soa: {
      mname: s.ns1,
      email: soaEmailOf(zone),
      serial: zone.serial,
      refresh: zone.refresh,
      retry: zone.retry,
      expire: zone.expire,
      minimum: zone.minimum,
    },
    records: recordCounts(zone.id),
    dnssec: { enabled: !!zone.dnssec, state: zone.dnssec ? 'active' : st.dnssec_state === 'unsigning' ? 'unsigning' : 'off' },
    ddns_count: scalar('SELECT COUNT(*) FROM dns_ddns WHERE zone_id = ?', zone.id),
    health: health ? { status: health.status, checked_at: health.checked_at, simulated: !!health.simulated } : null,
    nameservers: [s.ns1, s.ns2].filter(Boolean),
    created_at: zone.created_at,
    updated_at: zone.updated_at,
  };
}

/**
 * Rewrite named.conf.krevia (secondary DNS lists, DNSSEC policies, zone list), validate it with
 * named-checkconf and reload BIND. The previous file is restored when validation fails.
 * Returns warnings (e.g. rndc not reachable) instead of failing when BIND merely is not running.
 */
export async function applyZonesConf(locale: Locale = 'id'): Promise<{ changed: boolean; warnings: string[] }> {
  const previous = await sys.readFile(ZONES_CONF);
  const next = renderZonesConf();
  if (previous === next) return { changed: false, warnings: [] };
  await sys.writeFile(ZONES_CONF, next, { mode: 0o644 });
  const check = await sys.exec('named-checkconf', ['/etc/bind/named.conf'], { allowFail: true, simulate: () => ({ stdout: '' }) });
  if (check.code !== 0) {
    if (previous !== null) await sys.writeFile(ZONES_CONF, previous, { mode: 0o644 });
    else await sys.remove(ZONES_CONF);
    const detail = (check.stderr || check.stdout).trim().split('\n').slice(0, 3).join(' | ');
    throw badRequest({
      id: `Konfigurasi BIND ditolak oleh named-checkconf dan dikembalikan seperti semula: ${detail}`,
      en: `named-checkconf rejected the BIND configuration; it was rolled back: ${detail}`,
    });
  }
  const warnings: string[] = [];
  const reload = await sys.exec('rndc', ['reconfig'], { allowFail: true, simulate: () => ({ stdout: 'server reconfigured' }) });
  if (reload.code !== 0) {
    warnings.push(pickMsg({ id: `Konfigurasi tersimpan, tetapi BIND belum dimuat ulang (${(reload.stderr || reload.stdout).trim().slice(0, 120)}). Pastikan layanan named berjalan.`, en: `The configuration was saved but BIND was not reloaded (${(reload.stderr || reload.stdout).trim().slice(0, 120)}). Make sure the named service is running.` }, locale));
  }
  return { changed: true, warnings };
}

export interface GlueHint {
  nameserver: string;
  role: 'ns1' | 'ns2';
  ip: string | null;
  /** the parent zone is hosted on this server */
  hosted_zone: string | null;
  /** an A record for the nameserver exists in that zone */
  has_record: boolean;
  /** the registrar must register this host as a "child nameserver" / glue record */
  needs_registrar_glue: boolean;
  hint: string;
}

export function glueHints(locale: Locale): GlueHint[] {
  const s = getSetting<ServerSettings>('server');
  const out: GlueHint[] = [];
  for (const role of ['ns1', 'ns2'] as const) {
    const ns = s[role];
    if (!ns) continue;
    const ip = (role === 'ns1' ? s.ns1_ip : s.ns2_ip) || s.ip_address || null;
    const labels = ns.toLowerCase().split('.');
    let hosted: string | null = null;
    for (let i = 1; i < labels.length - 1; i++) {
      const cand = labels.slice(i).join('.');
      if (get('SELECT id FROM dns_zones WHERE name = ?', cand)) {
        hosted = cand;
        break;
      }
    }
    let hasRecord = false;
    if (hosted) {
      const rel = ns.toLowerCase().slice(0, -(hosted.length + 1));
      const z = get<{ id: number }>('SELECT id FROM dns_zones WHERE name = ?', hosted)!;
      hasRecord = !!get("SELECT id FROM dns_records WHERE zone_id = ? AND name = ? AND type IN ('A', 'AAAA')", z.id, rel);
    }
    const needsGlue = !!hosted;
    out.push({
      nameserver: ns,
      role,
      ip,
      hosted_zone: hosted,
      has_record: hasRecord,
      needs_registrar_glue: needsGlue,
      hint: pickMsg(
        needsGlue
          ? { id: `${ns} berada di zona ${hosted} yang dilayani server ini. Daftarkan "child nameserver" ${ns} → ${ip ?? '(isi IP)'} di registrar ${hosted}, dan pastikan record A-nya ada${hasRecord ? ' (sudah ada)' : ' (belum ada, gunakan tombol Buat record glue)'}.`, en: `${ns} lives in zone ${hosted}, which is served by this server. Register ${ns} → ${ip ?? '(set an IP)'} as a child nameserver (glue) at the ${hosted} registrar and make sure its A record exists${hasRecord ? ' (it does)' : ' (missing: use Create glue records)'}.` }
          : { id: `${ns} berada di domain lain; tidak perlu glue record. Pastikan ${ns} memiliki record A di DNS domain tersebut.`, en: `${ns} lives in another domain; no glue is needed. Make sure ${ns} has an A record in that domain's DNS.` },
        locale,
      ),
    });
  }
  return out;
}

const normHost = (h: string) => h.toLowerCase().replace(/\.$/, '');

/**
 * Replace apex NS records that still point to a nameserver the admin replaced (`previousNs`) with the current
 * ns1/ns2 (managed_by 'system'). Zones that deliberately use other nameservers are left alone. DB only;
 * the caller applies the zone. Returns true when the zone changed (serial bumped).
 */
export function syncApexNs(zoneId: number, previousNs: string[]): boolean {
  const prev = new Set(previousNs.map(normHost));
  if (!prev.size) return false;
  const z = getZone(zoneId);
  if (!z) return false;
  const rows = all<RecordRow>("SELECT * FROM dns_records WHERE zone_id = ? AND name = '@' AND type = 'NS'", zoneId);
  const stale = rows.filter((r) => prev.has(normHost(r.content)));
  if (!stale.length) return false;
  const keep = rows.filter((r) => !stale.includes(r));
  tx(() => {
    for (const r of stale) run('DELETE FROM dns_records WHERE id = ?', r.id);
    for (const want of apexNsRecords()) {
      const v = validateRecord(z.name, want);
      if (keep.some((r) => normHost(r.content) === normHost(v.content))) continue;
      insert('dns_records', { zone_id: zoneId, ...v, managed_by: 'system' });
    }
    run("UPDATE dns_zones SET serial = ?, updated_at = datetime('now') WHERE id = ?", nextSerial(z.serial), zoneId);
  });
  return true;
}

/**
 * Re-render every zone file and the zone list (after nameserver changes). Apex NS records that still name a
 * replaced nameserver are switched to the current ns1/ns2 first (DB restored for a zone that fails to validate).
 */
export async function rebuildAll(progress?: (pct: number, msg?: string) => void, log?: (m: string) => void, previousNs: string[] = []) {
  const zones = all<{ id: number; name: string }>('SELECT id, name FROM dns_zones ORDER BY name');
  let done = 0;
  const failed: string[] = [];
  let nsUpdated = 0;
  for (const z of zones) {
    const snap = snapshotZone(z.id);
    try {
      if (syncApexNs(z.id, previousNs)) nsUpdated++;
      await applyZone(z.id);
    } catch (err: any) {
      restoreZone(snap);
      failed.push(z.name);
      log?.(`${z.name}: ${err?.message ?? err}`);
    }
    done++;
    progress?.(Math.round((done / Math.max(1, zones.length)) * 90), `${done}/${zones.length}`);
  }
  await applyZonesConf();
  progress?.(100, 'Selesai');
  return { zones: zones.length, failed, ns_updated: nsUpdated };
}

const ARTIFACT_SUFFIXES = ['.signed.jnl', '.signed.jbk', '.signed', '.jnl', '.jbk'];

/**
 * Remove files BIND left behind for zones that no longer exist in the panel: journals / inline-signing
 * copies next to the zone file in /etc/bind/krevia and the DNSSEC keys (`K<zone>.+alg+tag.{key,private,state}`)
 * in BIND's working directory /var/cache/bind. Only names that have a leftover `db.<zone>*` file are touched,
 * so keys of zones configured outside the panel are never removed. Returns the cleaned zone names.
 */
export async function cleanupOrphanZoneFiles(): Promise<string[]> {
  let files: string[] = [];
  try {
    files = await sys.readDir(ZONE_DIR);
  } catch {
    return [];
  }
  const known = new Set(all<{ name: string }>('SELECT name FROM dns_zones').map((z) => z.name));
  const orphans = new Map<string, string[]>();
  for (const f of files) {
    if (!f.startsWith('db.')) continue;
    let rest = f.slice(3);
    const suffix = ARTIFACT_SUFFIXES.find((s) => rest.endsWith(s));
    if (suffix) rest = rest.slice(0, -suffix.length);
    if (!/^[a-z0-9.-]+$/.test(rest) || known.has(rest)) continue;
    orphans.set(rest, [...(orphans.get(rest) ?? []), f]);
  }
  if (!orphans.size) return [];
  let keyFiles: string[] = [];
  try {
    keyFiles = await sys.readDir(BIND_WORKDIR);
  } catch {
    keyFiles = [];
  }
  for (const [zone, list] of orphans) {
    for (const f of list) await sys.remove(`${ZONE_DIR}/${f}`).catch(() => {});
    const keyRe = new RegExp(`^K${zone.replace(/\./g, '\\.')}\\.\\+\\d{3}\\+\\d{5}\\.(key|private|state)$`);
    for (const k of keyFiles.filter((x) => keyRe.test(x))) await sys.remove(`${BIND_WORKDIR}/${k}`).catch(() => {});
  }
  return [...orphans.keys()];
}

export function touchZoneRow(zoneId: number, patch: { dnssec?: number; settings?: ZoneSettingsJson }) {
  const z = getZone(zoneId);
  if (!z) return;
  run(
    "UPDATE dns_zones SET dnssec = ?, settings = ?, updated_at = datetime('now') WHERE id = ?",
    patch.dnssec ?? z.dnssec,
    JSON.stringify(patch.settings ?? zoneSettings(z)),
    zoneId,
  );
}
