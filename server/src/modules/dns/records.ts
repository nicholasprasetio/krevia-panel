/**
 * Record helpers of the dns module: structured <-> BIND content conversion, conflict checks,
 * transactional zone mutation (rolls the database back when the zone does not validate),
 * BIND zone-file parser (import) and one-click presets.
 */
import { z } from 'zod';
import { applyZone, addRecord, nextSerial, deleteRecord, getZone, updateRecord, type RecordInput } from '../../core/dns.ts';
import { all, get, insert, run, scalar, tx } from '../../core/db.ts';
import { badRequest, conflict, httpError, pickMsg, type Locale, type Msg } from '../../core/http.ts';
import type { RecordRow, ZoneRow } from '../../core/types.ts';
import { dnsSettings, EDITABLE_TYPES, safeValidateRecord as validateRecord, type EditableType } from './settings.ts';

// ---------------------------------------------------------------------------------------------
// Input schema
// ---------------------------------------------------------------------------------------------

const intField = (min: number, max: number, label: string) =>
  z.coerce.number({ error: `${label} harus berupa angka. / ${label} must be a number.` }).int().min(min, { error: `${label} minimal ${min}. / ${label} must be at least ${min}.` }).max(max, { error: `${label} maksimal ${max}. / ${label} must be at most ${max}.` });

/** Body of POST/PUT record endpoints. Either `content`, or the structured fields of the record type. */
export const recordFields = {
  name: z.string().trim().min(1, { error: 'Nama record wajib diisi (gunakan @ untuk root domain). / Record name is required (use @ for the root).' }).max(253),
  type: z
    .string()
    .trim()
    .transform((v) => v.toUpperCase())
    .pipe(z.enum(EDITABLE_TYPES, { error: `Tipe record harus salah satu dari ${EDITABLE_TYPES.join(', ')}. / Record type must be one of ${EDITABLE_TYPES.join(', ')}.` })),
  content: z.string().max(4096).optional(),
  ttl: intField(60, 604800, 'TTL').optional(),
  priority: intField(0, 65535, 'Prioritas').nullish(),
  target: z.string().trim().max(253).optional(),
  weight: intField(0, 65535, 'Bobot').optional(),
  port: intField(0, 65535, 'Port').optional(),
  flags: intField(0, 255, 'Flag').optional(),
  tag: z.enum(['issue', 'issuewild', 'iodef'], { error: 'Tag CAA harus issue, issuewild atau iodef. / CAA tag must be issue, issuewild or iodef.' }).optional(),
  value: z.string().max(1024).optional(),
};
export const recordCreateSchema = z.object(recordFields);
export const recordUpdateSchema = z.object(recordFields).partial();
export type RecordCreateBody = z.infer<typeof recordCreateSchema>;

export interface StructuredFields {
  content?: string;
  priority?: number | null;
  target?: string;
  weight?: number;
  port?: number;
  flags?: number;
  tag?: string;
  value?: string;
}

/** Structured breakdown of a stored record (what the friendly forms edit). */
export function parseData(type: string, content: string, priority: number | null): Record<string, string | number | null> {
  switch (type) {
    case 'MX':
      return { priority: priority ?? 10, target: content.replace(/\.$/, '') };
    case 'SRV': {
      const [weight, port, target] = content.split(/\s+/);
      return { priority: priority ?? 0, weight: Number(weight ?? 0), port: Number(port ?? 0), target: (target ?? '').replace(/\.$/, '') || '.' };
    }
    case 'CAA': {
      const m = /^(\d+)\s+(\S+)\s+"?(.*?)"?$/.exec(content);
      return { flags: Number(m?.[1] ?? 0), tag: m?.[2] ?? 'issue', value: m?.[3] ?? '' };
    }
    case 'CNAME':
    case 'NS':
      return { target: content.replace(/\.$/, '') };
    default:
      return { value: content };
  }
}

/** Build the BIND content string (and priority) for a record from either raw content or structured fields. */
export function composeContent(type: EditableType, f: StructuredFields): { content: string; priority: number | null } {
  const need = (v: string | undefined, id: string, en: string) => {
    if (v === undefined || v.trim() === '') throw badRequest({ id, en });
    return v.trim();
  };
  switch (type) {
    case 'A':
    case 'AAAA':
      return { content: need(f.content ?? f.value, `Alamat IP wajib diisi untuk record ${type}.`, `An IP address is required for ${type} records.`), priority: null };
    case 'TXT':
      return { content: need(f.content ?? f.value, 'Isi record TXT wajib diisi.', 'TXT content is required.'), priority: null };
    case 'CNAME':
    case 'NS':
      return { content: need(f.target ?? f.content, `Target (nama host) wajib diisi untuk record ${type}.`, `A target hostname is required for ${type} records.`), priority: null };
    case 'MX':
      return {
        content: need(f.target ?? f.content, 'Server email (target) wajib diisi untuk record MX.', 'A mail server (target) is required for MX records.'),
        priority: f.priority ?? 10,
      };
    case 'SRV': {
      if (f.weight !== undefined || f.port !== undefined || (f.target !== undefined && f.content === undefined)) {
        const target = need(f.target, 'Target wajib diisi untuk record SRV.', 'A target is required for SRV records.');
        if (f.port === undefined) throw badRequest({ id: 'Port wajib diisi untuk record SRV.', en: 'A port is required for SRV records.' });
        return { content: `${f.weight ?? 0} ${f.port} ${target}`, priority: f.priority ?? 0 };
      }
      return { content: need(f.content, 'Isi SRV: bobot port target (contoh: 5 5060 sip.contoh.com).', 'SRV content: weight port target (e.g. 5 5060 sip.example.com).'), priority: f.priority ?? 0 };
    }
    case 'CAA': {
      if (f.tag !== undefined || f.value !== undefined) {
        const value = need(f.value, 'Nilai CAA wajib diisi (contoh: letsencrypt.org).', 'A CAA value is required (e.g. letsencrypt.org).');
        return { content: `${f.flags ?? 0} ${f.tag ?? 'issue'} "${value.replace(/"/g, '')}"`, priority: null };
      }
      return { content: need(f.content, 'Isi CAA: 0 issue "letsencrypt.org"', 'CAA content: 0 issue "letsencrypt.org"'), priority: null };
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Serialisation
// ---------------------------------------------------------------------------------------------

const MANAGED_LABELS: Record<string, Msg> = {
  system: { id: 'Sistem', en: 'System' },
  mail: { id: 'Email', en: 'Email' },
  email: { id: 'Email', en: 'Email' },
  mailops: { id: 'Pengiriman email', en: 'Email delivery' },
  domains: { id: 'Domain', en: 'Domains' },
  ssl: { id: 'SSL', en: 'SSL' },
  ddns: { id: 'DNS Dinamis', en: 'Dynamic DNS' },
  apps: { id: 'Aplikasi', en: 'Apps' },
  security: { id: 'Keamanan', en: 'Security' },
};

/** Records of other modules / the system are read-only for customers. */
export function isUserRecord(r: Pick<RecordRow, 'managed_by'>): boolean {
  return r.managed_by === null || r.managed_by === '' || r.managed_by === 'user';
}

export function managedLabel(managedBy: string | null, locale: Locale): string | null {
  if (isUserRecord({ managed_by: managedBy })) return null;
  const m = MANAGED_LABELS[managedBy as string] ?? { id: `Dikelola modul ${managedBy}`, en: `Managed by ${managedBy}` };
  return pickMsg(m, locale);
}

export function fqdnOf(zone: string, name: string): string {
  return name === '@' ? zone : `${name}.${zone}`;
}

export function serializeRecord(r: RecordRow, zone: ZoneRow, opts: { canEditManaged: boolean; locale: Locale }) {
  const user = isUserRecord(r);
  return {
    id: r.id,
    zone_id: r.zone_id,
    name: r.name,
    fqdn: fqdnOf(zone.name, r.name),
    type: r.type,
    content: r.content,
    ttl: r.ttl,
    priority: r.priority,
    data: parseData(r.type, r.content, r.priority),
    managed_by: user ? null : r.managed_by,
    managed_label: managedLabel(r.managed_by, opts.locale),
    editable: user || opts.canEditManaged,
    created_at: r.created_at,
    updated_at: r.updated_at,
  };
}

// ---------------------------------------------------------------------------------------------
// Validation on top of core validateRecord
// ---------------------------------------------------------------------------------------------

const SRV_NAME = /^_[a-z0-9-]+\._(tcp|udp|tls|sctp)(\.[a-z0-9_.-]+)?$/;

export interface Actor {
  /** staff may edit records of other modules and add apex NS records */
  staff: boolean;
}

/** Extra checks for a validated record. `excludeId` = the record being edited. */
export function assertRecordAllowed(zone: ZoneRow, v: RecordInput, actor: Actor, excludeId?: number) {
  const name = v.name;
  const fq = fqdnOf(zone.name, name);
  if (fq.length > 253) throw badRequest({ id: 'Nama record terlalu panjang (maksimal 253 karakter).', en: 'The record name is too long (max 253 characters).' });
  if (v.type === 'NS' && name === '@' && !actor.staff) {
    throw badRequest({
      id: 'Record NS di root domain dikelola oleh sistem. Untuk mendelegasikan subdomain, gunakan NS dengan nama subdomain.',
      en: 'NS records at the zone root are managed by the system. To delegate a subdomain, use an NS record with the subdomain name.',
    });
  }
  if (v.type === 'SRV' && !SRV_NAME.test(name)) {
    throw badRequest({
      id: 'Nama record SRV harus berbentuk _layanan._protokol, misalnya _sip._tcp.',
      en: 'An SRV record name must look like _service._protocol, for example _sip._tcp.',
    });
  }
  if ((v.type === 'CNAME' || v.type === 'NS' || v.type === 'MX') && v.content.replace(/\.$/, '').toLowerCase() === fq && v.type === 'CNAME') {
    throw badRequest({ id: 'CNAME tidak boleh menunjuk ke dirinya sendiri.', en: 'A CNAME cannot point to itself.' });
  }
  const others = all<RecordRow>('SELECT * FROM dns_records WHERE zone_id = ? AND name = ?' + (excludeId ? ' AND id != ?' : ''), zone.id, name, ...(excludeId ? [excludeId] : []));
  if (v.type === 'CNAME') {
    if (others.length) {
      throw badRequest({
        id: `Sudah ada record lain bernama "${name}". CNAME tidak boleh berbagi nama dengan record apa pun.`,
        en: `Another record named "${name}" exists. A CNAME cannot share its name with any other record.`,
      });
    }
  } else if (others.some((o) => o.type === 'CNAME')) {
    throw badRequest({
      id: `Nama "${name}" sudah dipakai record CNAME. Hapus CNAME-nya dulu atau pakai nama lain.`,
      en: `"${name}" is already used by a CNAME record. Delete the CNAME first or pick another name.`,
    });
  }
  const dup = others.find((o) => o.type === v.type && o.content.toLowerCase() === v.content.toLowerCase() && (o.priority ?? null) === (v.priority ?? null));
  if (dup) throw conflict({ id: 'Record yang sama persis sudah ada.', en: 'An identical record already exists.' });
  const max = dnsSettings().max_records_per_zone;
  if (!excludeId && max > 0 && scalar('SELECT COUNT(*) FROM dns_records WHERE zone_id = ?', zone.id) >= max) {
    throw httpError.limit({ id: `Zona ini sudah mencapai batas ${max} record.`, en: `This zone has reached the limit of ${max} records.` });
  }
}

/** The apex NS set may never become empty (the zone would stop working). */
export function assertNotLastApexNs(zoneId: number, ids: number[]) {
  const apexNs = all<{ id: number }>("SELECT id FROM dns_records WHERE zone_id = ? AND name = '@' AND type = 'NS'", zoneId);
  if (apexNs.length && apexNs.every((r) => ids.includes(r.id))) {
    throw badRequest({
      id: 'Zona harus memiliki minimal satu record NS di root domain. Record ini tidak bisa dihapus.',
      en: 'A zone must keep at least one NS record at its root. This record cannot be deleted.',
    });
  }
}

// ---------------------------------------------------------------------------------------------
// Transactional mutation
// ---------------------------------------------------------------------------------------------

interface Snapshot {
  zone: ZoneRow;
  records: RecordRow[];
}

export function snapshotZone(zoneId: number): Snapshot {
  return { zone: getZone(zoneId)!, records: all<RecordRow>('SELECT * FROM dns_records WHERE zone_id = ? ORDER BY id', zoneId) };
}

export function restoreZone(s: Snapshot) {
  tx(() => {
    run('DELETE FROM dns_records WHERE zone_id = ?', s.zone.id);
    for (const r of s.records) insert('dns_records', { ...r });
    run(
      'UPDATE dns_zones SET serial = ?, ttl = ?, soa_email = ?, refresh = ?, retry = ?, expire = ?, minimum = ?, dnssec = ?, settings = ?, updated_at = ? WHERE id = ?',
      s.zone.serial, s.zone.ttl, s.zone.soa_email, s.zone.refresh, s.zone.retry, s.zone.expire, s.zone.minimum, s.zone.dnssec, s.zone.settings, s.zone.updated_at, s.zone.id,
    );
  });
}

/**
 * Run `fn` (database changes only, use `apply: false`), then render + validate + reload the zone.
 * If anything fails the database is restored, so the panel never shows records BIND refused.
 */
export async function mutateZone<T>(zoneId: number, fn: () => T | Promise<T>): Promise<T> {
  const snap = snapshotZone(zoneId);
  try {
    const out = await fn();
    await applyZone(zoneId);
    return out;
  } catch (err) {
    restoreZone(snap);
    throw err;
  }
}

export async function createRecord(zone: ZoneRow, body: RecordCreateBody, actor: Actor): Promise<RecordRow> {
  const { content, priority } = composeContent(body.type, body);
  const input: RecordInput = { name: body.name, type: body.type, content, priority, ttl: body.ttl ?? zone.ttl, managed_by: null };
  const v = validateRecord(zone.name, input);
  assertRecordAllowed(zone, v, actor);
  return mutateZone(zone.id, () => addRecord(zone.id, v, { apply: false }));
}

export async function editRecord(zone: ZoneRow, rec: RecordRow, body: Partial<RecordCreateBody>, actor: Actor): Promise<RecordRow> {
  if (!isUserRecord(rec) && !actor.staff) throw httpError.forbidden({ id: 'Record ini dikelola sistem dan tidak bisa diubah.', en: 'This record is managed by the system and cannot be changed.' });
  const type = (body.type ?? rec.type) as EditableType;
  if (!(EDITABLE_TYPES as readonly string[]).includes(type)) throw badRequest({ id: `Record bertipe ${type} tidak bisa diubah lewat panel.`, en: `${type} records cannot be edited through the panel.` });
  const sameType = type === rec.type;
  const existing = sameType ? parseData(rec.type, rec.content, rec.priority) : {};
  const hasStructured = ['target', 'weight', 'port', 'flags', 'tag', 'value'].some((k) => (body as any)[k] !== undefined);
  const fields: StructuredFields =
    body.content !== undefined && !hasStructured
      ? { content: body.content, priority: body.priority ?? (sameType ? rec.priority : undefined) }
      : sameType && !hasStructured && body.content === undefined && body.priority === undefined
        ? { content: rec.content, priority: rec.priority }
        : {
            ...(existing as StructuredFields),
            ...(body.content !== undefined ? { content: body.content } : {}),
            ...Object.fromEntries(['target', 'weight', 'port', 'flags', 'tag', 'value'].filter((k) => (body as any)[k] !== undefined).map((k) => [k, (body as any)[k]])),
            priority: body.priority ?? (sameType ? rec.priority : undefined),
          };
  const composed = composeContent(type, fields);
  const input: RecordInput = {
    name: body.name ?? rec.name,
    type,
    content: composed.content,
    priority: composed.priority,
    ttl: body.ttl ?? rec.ttl,
    managed_by: rec.managed_by,
  };
  const v = validateRecord(zone.name, input);
  assertRecordAllowed(zone, v, actor, rec.id);
  return mutateZone(zone.id, () => updateRecord(rec.id, v, { apply: false }));
}

export async function removeRecords(zone: ZoneRow, recs: RecordRow[], actor: Actor) {
  const locked = recs.filter((r) => !isUserRecord(r) && !actor.staff);
  if (locked.length) {
    throw httpError.forbidden({
      id: `${locked.length} record dikelola sistem dan tidak bisa dihapus (${locked.slice(0, 3).map((r) => `${r.type} ${r.name}`).join(', ')}).`,
      en: `${locked.length} record(s) are managed by the system and cannot be deleted (${locked.slice(0, 3).map((r) => `${r.type} ${r.name}`).join(', ')}).`,
    });
  }
  assertNotLastApexNs(zone.id, recs.map((r) => r.id));
  await mutateZone(zone.id, async () => {
    for (const r of recs) await deleteRecord(r.id, { apply: false });
  });
}

/**
 * Replace the zone content with the template. Records of other modules (DKIM, subdomains, certificates, ...)
 * are kept unless `keepCustom` is false and they are the user's own records.
 */
export async function resetZoneToTemplate(zone: ZoneRow, template: RecordInput[], opts: { keepCustom: boolean }) {
  let removed = 0;
  let added = 0;
  await mutateZone(zone.id, () => {
    tx(() => {
      const rows = all<RecordRow>('SELECT * FROM dns_records WHERE zone_id = ?', zone.id);
      for (const r of rows) {
        const user = isUserRecord(r);
        const system = r.managed_by === 'system';
        if (system || (user && !opts.keepCustom)) {
          run('DELETE FROM dns_records WHERE id = ?', r.id);
          removed++;
        }
      }
      for (const raw of template) {
        const v = validateRecord(zone.name, raw);
        const clash = get(
          'SELECT id FROM dns_records WHERE zone_id = ? AND name = ? AND type = ? AND content = ? AND COALESCE(priority, -1) = ?',
          zone.id, v.name, v.type, v.content, v.priority ?? -1,
        );
        if (clash) continue;
        // never create a CNAME next to another record (user records that survived)
        const sameName = all<{ type: string }>('SELECT type FROM dns_records WHERE zone_id = ? AND name = ?', zone.id, v.name);
        if (v.type === 'CNAME' ? sameName.length > 0 : sameName.some((o) => o.type === 'CNAME')) continue;
        insert('dns_records', { zone_id: zone.id, ...v });
        added++;
      }
      const z = getZone(zone.id)!;
      run('UPDATE dns_zones SET serial = ?, updated_at = datetime(\'now\') WHERE id = ?', nextSerial(z.serial), zone.id);
    });
  });
  return { removed, added };
}


// ---------------------------------------------------------------------------------------------
// BIND zone-file parser (import)
// ---------------------------------------------------------------------------------------------

export interface SkippedLine {
  line: number;
  text: string;
  reason: Msg;
}
export interface ParsedZone {
  records: (RecordInput & { line: number })[];
  soa: { mname: string; rname: string; serial: number; refresh: number; retry: number; expire: number; minimum: number } | null;
  skipped: SkippedLine[];
}

interface Tok {
  text: string;
  quoted: boolean;
}

function tokenize(line: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < line.length) {
    const ch = line[i];
    if (ch === ' ' || ch === '\t') {
      i++;
    } else if (ch === '"') {
      let s = '';
      i++;
      while (i < line.length && line[i] !== '"') {
        if (line[i] === '\\' && i + 1 < line.length) {
          const dec = /^\\(\d{3})/.exec(line.slice(i));
          if (dec) {
            s += String.fromCharCode(Number(dec[1]));
            i += 4;
          } else {
            s += line[i + 1];
            i += 2;
          }
        } else s += line[i++];
      }
      i++;
      out.push({ text: s, quoted: true });
    } else {
      let s = '';
      while (i < line.length && line[i] !== ' ' && line[i] !== '\t') s += line[i++];
      out.push({ text: s, quoted: false });
    }
  }
  return out;
}

/** Remove `; comments` and flatten ( multi-line ) groups into logical lines. */
function logicalLines(text: string): { no: number; raw: string; startsBlank: boolean }[] {
  const out: { no: number; raw: string; startsBlank: boolean }[] = [];
  let depth = 0;
  let buf = '';
  let startNo = 0;
  let startsBlank = false;
  text.split(/\r?\n/).forEach((physical, idx) => {
    let clean = '';
    let inQuote = false;
    for (let i = 0; i < physical.length; i++) {
      const ch = physical[i];
      if (inQuote) {
        clean += ch;
        if (ch === '\\' && i + 1 < physical.length) clean += physical[++i];
        else if (ch === '"') inQuote = false;
        continue;
      }
      if (ch === '"') {
        inQuote = true;
        clean += ch;
      } else if (ch === ';') break;
      else if (ch === '(') {
        depth++;
        clean += ' ';
      } else if (ch === ')') {
        depth = Math.max(0, depth - 1);
        clean += ' ';
      } else clean += ch;
    }
    if (!buf) {
      startNo = idx + 1;
      startsBlank = /^\s/.test(physical);
    }
    buf += (buf ? ' ' : '') + clean;
    if (depth === 0) {
      if (buf.trim()) out.push({ no: startNo, raw: buf, startsBlank });
      buf = '';
    }
  });
  if (buf.trim()) out.push({ no: startNo, raw: buf, startsBlank });
  return out;
}

function parseTtl(v: string): number | null {
  if (/^\d+$/.test(v)) return Number(v);
  const m = /^((?:\d+[wdhms])+)$/i.exec(v);
  if (!m) return null;
  const unit: Record<string, number> = { w: 604800, d: 86400, h: 3600, m: 60, s: 1 };
  let total = 0;
  for (const part of v.matchAll(/(\d+)([wdhms])/gi)) total += Number(part[1]) * unit[part[2].toLowerCase()];
  return total;
}

export function parseZoneFile(text: string, zone: string): ParsedZone {
  const result: ParsedZone = { records: [], soa: null, skipped: [] };
  let origin = zone;
  let defaultTtl: number | null = null;
  let lastOwner = '@';
  const abs = (t: string): string => {
    if (t === '@') return origin;
    if (t.endsWith('.')) return t.slice(0, -1).toLowerCase();
    return `${t}.${origin}`.toLowerCase();
  };
  const skip = (no: number, raw: string, id: string, en: string) => result.skipped.push({ line: no, text: raw.trim().slice(0, 160), reason: { id, en } });
  for (const { no, raw, startsBlank } of logicalLines(text)) {
    const trimmed = raw.trim();
    if (trimmed.startsWith('$')) {
      const [dir, arg] = trimmed.split(/\s+/);
      const d = dir.toUpperCase();
      if (d === '$ORIGIN' && arg) origin = arg.replace(/\.$/, '').toLowerCase();
      else if (d === '$TTL' && arg) defaultTtl = parseTtl(arg);
      else skip(no, raw, `Perintah ${dir} tidak didukung.`, `The ${dir} directive is not supported.`);
      continue;
    }
    const toks = tokenize(raw);
    if (!toks.length) continue;
    let owner = lastOwner;
    if (!startsBlank) owner = toks.shift()!.text;
    lastOwner = owner;
    let ttl: number | null = null;
    for (let n = 0; n < 2 && toks.length; n++) {
      const t = toks[0];
      if (!t.quoted && /^(IN|CH|HS)$/i.test(t.text)) toks.shift();
      else if (!t.quoted && ttl === null && parseTtl(t.text) !== null && !/^(A|NS|MX)$/i.test(t.text)) ttl = parseTtl(toks.shift()!.text);
      else break;
    }
    const typeTok = toks.shift();
    if (!typeTok) {
      skip(no, raw, 'Baris tidak lengkap.', 'Incomplete line.');
      continue;
    }
    const type = typeTok.text.toUpperCase();
    const full = abs(owner);
    const rd = toks;
    if (type === 'SOA') {
      if (rd.length >= 7) {
        result.soa = {
          mname: abs(rd[0].text),
          rname: abs(rd[1].text),
          serial: Number(rd[2].text),
          refresh: parseTtl(rd[3].text) ?? 3600,
          retry: parseTtl(rd[4].text) ?? 1800,
          expire: parseTtl(rd[5].text) ?? 1209600,
          minimum: parseTtl(rd[6].text) ?? 86400,
        };
      }
      continue;
    }
    if (full !== zone && !full.endsWith(`.${zone}`)) {
      skip(no, raw, `Nama ${full} berada di luar zona ${zone}.`, `The name ${full} is outside the zone ${zone}.`);
      continue;
    }
    const name = full === zone ? '@' : full.slice(0, -(zone.length + 1));
    const base = { name, ttl: ttl ?? defaultTtl ?? undefined, line: no };
    try {
      switch (type) {
        case 'A':
        case 'AAAA':
          result.records.push({ ...base, type, content: rd[0].text });
          break;
        case 'CNAME':
        case 'NS':
          result.records.push({ ...base, type, content: abs(rd[0].text) });
          break;
        case 'MX':
          result.records.push({ ...base, type, priority: Number(rd[0].text), content: abs(rd[1].text) });
          break;
        case 'TXT':
          result.records.push({ ...base, type, content: rd.map((t) => t.text).join('') });
          break;
        case 'SRV':
          result.records.push({ ...base, type, priority: Number(rd[0].text), content: `${rd[1].text} ${rd[2].text} ${rd[3].text === '.' ? '.' : abs(rd[3].text)}` });
          break;
        case 'CAA':
          result.records.push({ ...base, type, content: `${rd[0].text} ${rd[1].text} "${rd.slice(2).map((t) => t.text).join(' ')}"` });
          break;
        default:
          skip(no, raw, `Tipe record ${type} tidak didukung dan dilewati.`, `Record type ${type} is not supported and was skipped.`);
      }
    } catch {
      skip(no, raw, 'Isi record tidak lengkap atau salah format.', 'The record data is incomplete or malformed.');
    }
  }
  return result;
}

export interface ImportResult {
  dry_run: boolean;
  mode: 'merge' | 'replace';
  parsed: number;
  added: number;
  duplicates: number;
  removed: number;
  kept_managed: number;
  skipped: SkippedLine[];
  soa: ParsedZone['soa'];
  preview: { name: string; type: string; content: string; ttl: number | null; priority: number | null }[];
}

export async function importZoneFile(
  zone: ZoneRow,
  text: string,
  opts: { mode: 'merge' | 'replace'; dryRun: boolean; importNs: boolean; ensureNs: () => RecordInput[] },
): Promise<ImportResult> {
  const parsed = parseZoneFile(text, zone.name);
  const skipped = [...parsed.skipped];
  const accepted: RecordInput[] = [];
  const max = dnsSettings().max_records_per_zone;
  const seen = new Set<string>();
  for (const r of parsed.records) {
    const { line, ...input } = r;
    if (input.type === 'NS' && input.name === '@' && !opts.importNs) {
      skipped.push({ line, text: `${input.name} NS ${input.content}`, reason: { id: 'NS di root domain dikelola panel dan tidak diimpor.', en: 'Apex NS records are managed by the panel and were not imported.' } });
      continue;
    }
    try {
      const v = validateRecord(zone.name, { ...input, managed_by: null });
      const key = `${v.name}|${v.type}|${v.content.toLowerCase()}|${v.priority ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      accepted.push(v);
    } catch (err: any) {
      const m: Msg = err?.msg ?? { id: 'Record tidak valid.', en: 'Invalid record.' };
      const mm = typeof m === 'string' ? { id: m, en: m } : m;
      skipped.push({ line, text: `${input.name} ${input.type} ${input.content}`.slice(0, 160), reason: mm });
    }
  }

  let added = 0;
  let duplicates = 0;
  let removed = 0;
  let keptManaged = 0;
  const preview: ImportResult['preview'] = [];
  const doImport = () => {
    tx(() => {
      if (opts.mode === 'replace') {
        for (const r of all<RecordRow>('SELECT * FROM dns_records WHERE zone_id = ?', zone.id)) {
          if (isUserRecord(r) || r.managed_by === 'system') {
            if (!opts.dryRun) run('DELETE FROM dns_records WHERE id = ?', r.id);
            removed++;
          } else keptManaged++;
        }
      }
      const pool: RecordInput[] = [...accepted];
      let count = opts.dryRun && opts.mode === 'replace' ? keptManaged : scalar('SELECT COUNT(*) FROM dns_records WHERE zone_id = ?', zone.id);
      const apexSql = opts.dryRun && opts.mode === 'replace'
        ? "SELECT id FROM dns_records WHERE zone_id = ? AND name = '@' AND type = 'NS' AND managed_by IS NOT NULL AND managed_by NOT IN ('system', 'user', '')"
        : "SELECT id FROM dns_records WHERE zone_id = ? AND name = '@' AND type = 'NS'";
      if (!pool.some((r) => r.type === 'NS' && r.name === '@') && !get(apexSql, zone.id)) pool.unshift(...opts.ensureNs());
      for (const v of pool) {
        const existing = opts.dryRun && opts.mode === 'replace'
          ? undefined
          : all<RecordRow>('SELECT * FROM dns_records WHERE zone_id = ? AND name = ?', zone.id, v.name);
        if (existing?.some((o) => o.type === v.type && o.content.toLowerCase() === v.content.toLowerCase() && (o.priority ?? null) === (v.priority ?? null))) {
          duplicates++;
          continue;
        }
        if (existing && (v.type === 'CNAME' ? existing.length > 0 : existing.some((o) => o.type === 'CNAME'))) {
          skipped.push({ line: 0, text: `${v.name} ${v.type} ${v.content}`, reason: { id: `"${v.name}" bentrok dengan CNAME / record lain di zona.`, en: `"${v.name}" conflicts with a CNAME or another record in the zone.` } });
          continue;
        }
        if (max > 0 && count >= max) {
          skipped.push({ line: 0, text: `${v.name} ${v.type}`, reason: { id: `Batas ${max} record per zona tercapai.`, en: `The limit of ${max} records per zone was reached.` } });
          continue;
        }
        if (!opts.dryRun) insert('dns_records', { zone_id: zone.id, ...v, managed_by: v.managed_by ?? null });
        if (preview.length < 200) preview.push({ name: v.name, type: v.type, content: v.content, ttl: v.ttl ?? null, priority: v.priority ?? null });
        added++;
        count++;
      }
      if (!opts.dryRun) {
        const z = getZone(zone.id)!;
        run("UPDATE dns_zones SET serial = ?, updated_at = datetime('now') WHERE id = ?", nextSerial(z.serial), zone.id);
      }
    });
  };
  if (opts.dryRun) doImport();
  else await mutateZone(zone.id, doImport);
  return { dry_run: opts.dryRun, mode: opts.mode, parsed: parsed.records.length, added, duplicates, removed, kept_managed: keptManaged, skipped, soa: parsed.soa, preview };
}

// ---------------------------------------------------------------------------------------------
// Presets (quick-add)
// ---------------------------------------------------------------------------------------------

export interface PresetParam {
  key: string;
  label: Msg;
  placeholder?: string;
  required: boolean;
  options?: string[];
}
interface Preset {
  key: string;
  label: Msg;
  description: Msg;
  params: PresetParam[];
  /** apex MX records are replaced by this preset */
  replaceMx?: boolean;
  /** TXT name whose existing record is replaced (e.g. _dmarc) */
  replaceTxtAt?: string;
  /** add this include: mechanism to the apex SPF record */
  spfInclude?: string | ((p: Record<string, string>) => string);
  build: (p: Record<string, string>, zone: string) => RecordInput[];
}

const mx = (priority: number, host: string): RecordInput => ({ name: '@', type: 'MX', content: host, priority });

export const PRESETS: Preset[] = [
  {
    key: 'google-workspace',
    label: { id: 'Google Workspace (Gmail)', en: 'Google Workspace (Gmail)' },
    description: { id: 'Arahkan email domain ke server Gmail dan izinkan Google mengirim email (SPF).', en: 'Route the domain\'s email to Gmail and authorise Google in SPF.' },
    params: [],
    replaceMx: true,
    spfInclude: '_spf.google.com',
    build: () => [mx(1, 'aspmx.l.google.com'), mx(5, 'alt1.aspmx.l.google.com'), mx(5, 'alt2.aspmx.l.google.com'), mx(10, 'alt3.aspmx.l.google.com'), mx(10, 'alt4.aspmx.l.google.com')],
  },
  {
    key: 'microsoft-365',
    label: { id: 'Microsoft 365 (Outlook)', en: 'Microsoft 365 (Outlook)' },
    description: { id: 'MX, Autodiscover dan SPF untuk Exchange Online.', en: 'MX, Autodiscover and SPF for Exchange Online.' },
    params: [],
    replaceMx: true,
    spfInclude: 'spf.protection.outlook.com',
    build: (_p, zone) => [mx(0, `${zone.replace(/\./g, '-')}.mail.protection.outlook.com`), { name: 'autodiscover', type: 'CNAME', content: 'autodiscover.outlook.com' }],
  },
  {
    key: 'zoho-mail',
    label: { id: 'Zoho Mail', en: 'Zoho Mail' },
    description: { id: 'MX dan SPF untuk Zoho Mail.', en: 'MX and SPF for Zoho Mail.' },
    params: [],
    replaceMx: true,
    spfInclude: 'zoho.com',
    build: () => [mx(10, 'mx.zoho.com'), mx(20, 'mx2.zoho.com'), mx(50, 'mx3.zoho.com')],
  },
  {
    key: 'spf-include',
    label: { id: 'Izinkan layanan pengirim email (SPF)', en: 'Authorise an email sender (SPF)' },
    description: { id: 'Tambahkan include: ke record SPF, misalnya untuk Mailchimp atau SendGrid.', en: 'Add an include: to the SPF record, e.g. for Mailchimp or SendGrid.' },
    params: [{ key: 'include', label: { id: 'Domain SPF layanan', en: 'Service SPF domain' }, placeholder: 'servers.mcsv.net', required: true }],
    spfInclude: (p) => p.include,
    build: () => [],
  },
  {
    key: 'dmarc',
    label: { id: 'Kebijakan DMARC', en: 'DMARC policy' },
    description: { id: 'Atur apa yang dilakukan penerima terhadap email yang gagal verifikasi.', en: 'Choose what receivers do with mail that fails authentication.' },
    params: [
      { key: 'policy', label: { id: 'Kebijakan', en: 'Policy' }, required: true, options: ['none', 'quarantine', 'reject'] },
      { key: 'rua', label: { id: 'Email laporan (opsional)', en: 'Report email (optional)' }, placeholder: 'dmarc@contoh.com', required: false },
    ],
    replaceTxtAt: '_dmarc',
    build: (p, zone) => [{ name: '_dmarc', type: 'TXT', content: `v=DMARC1; p=${p.policy}; rua=mailto:${p.rua || `postmaster@${zone}`}` }],
  },
  {
    key: 'letsencrypt-caa',
    label: { id: 'CAA Let\'s Encrypt', en: 'Let\'s Encrypt CAA' },
    description: { id: 'Hanya izinkan Let\'s Encrypt menerbitkan sertifikat SSL untuk domain ini.', en: 'Only allow Let\'s Encrypt to issue SSL certificates for this domain.' },
    params: [],
    build: () => [
      { name: '@', type: 'CAA', content: '0 issue "letsencrypt.org"' },
      { name: '@', type: 'CAA', content: '0 issuewild "letsencrypt.org"' },
    ],
  },
  {
    key: 'site-verification',
    label: { id: 'Verifikasi domain (TXT)', en: 'Domain verification (TXT)' },
    description: { id: 'Tambahkan record TXT untuk verifikasi Google Search Console, Facebook, dsb.', en: 'Add a TXT record for Google Search Console, Facebook, etc.' },
    params: [
      { key: 'value', label: { id: 'Isi TXT', en: 'TXT value' }, placeholder: 'google-site-verification=abc123', required: true },
      { key: 'name', label: { id: 'Nama (default @)', en: 'Name (default @)' }, placeholder: '@', required: false },
    ],
    build: (p) => [{ name: p.name || '@', type: 'TXT', content: p.value }],
  },
];

export function presetCatalog(locale: Locale) {
  return PRESETS.map((p) => ({
    key: p.key,
    label: pickMsg(p.label, locale),
    description: pickMsg(p.description, locale),
    params: p.params.map((x) => ({ key: x.key, label: pickMsg(x.label, locale), placeholder: x.placeholder ?? null, required: x.required, options: x.options ?? null })),
    replaces_mx: !!p.replaceMx,
  }));
}

function insertInSpf(content: string, include: string): string {
  if (new RegExp(`include:${include.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\s|$)`, 'i').test(content)) return content;
  const m = /\s([~+?-]?all)\s*$/i.exec(content);
  return m ? `${content.slice(0, m.index)} include:${include} ${m[1]}` : `${content} include:${include} ~all`;
}

export async function applyPreset(zone: ZoneRow, key: string, params: Record<string, string>, actor: Actor, locale: Locale) {
  const preset = PRESETS.find((p) => p.key === key);
  if (!preset) throw httpError.notFound({ id: 'Preset tidak ditemukan.', en: 'Preset not found.' });
  for (const p of preset.params) {
    const v = params[p.key]?.trim();
    if (p.required && !v) throw badRequest({ id: `Isian "${pickMsg(p.label, 'id')}" wajib diisi.`, en: `"${pickMsg(p.label, 'en')}" is required.` });
    if (v && p.options && !p.options.includes(v)) throw badRequest({ id: `Nilai "${p.key}" harus salah satu dari ${p.options.join(', ')}.`, en: `"${p.key}" must be one of ${p.options.join(', ')}.` });
    if (v) params[p.key] = v;
  }
  const notes: string[] = [];
  const added: RecordRow[] = [];
  await mutateZone(zone.id, async () => {
    if (preset.replaceMx) {
      const mxRows = all<RecordRow>("SELECT * FROM dns_records WHERE zone_id = ? AND name = '@' AND type = 'MX'", zone.id);
      const locked = mxRows.filter((r) => !isUserRecord(r) && !actor.staff);
      if (locked.length) {
        throw conflict({
          id: 'Record MX dikelola oleh modul Email. Ubah routing email di menu Email → Routing Email, lalu coba lagi.',
          en: 'The MX records are managed by the Email module. Change email routing under Email → Email Routing, then try again.',
        });
      }
      for (const r of mxRows) run('DELETE FROM dns_records WHERE id = ?', r.id);
    }
    if (preset.replaceTxtAt) {
      for (const r of all<RecordRow>("SELECT * FROM dns_records WHERE zone_id = ? AND name = ? AND type = 'TXT'", zone.id, preset.replaceTxtAt)) {
        if (!isUserRecord(r) && !actor.staff) {
          const at = preset.replaceTxtAt === '@' ? zone.name : `${preset.replaceTxtAt}.${zone.name}`;
          throw httpError.forbidden({
            id: `Record TXT di ${at} dikelola sistem, jadi tidak bisa diganti lewat pengaturan siap pakai. Hubungi penyedia hosting Anda untuk mengubahnya.`,
            en: `The TXT record at ${at} is managed by the system, so a quick setup cannot replace it. Ask your hosting provider to change it.`,
          });
        }
        run('DELETE FROM dns_records WHERE id = ?', r.id);
      }
    }
    for (const raw of preset.build(params, zone.name)) {
      const v = validateRecord(zone.name, { ...raw, ttl: raw.ttl ?? zone.ttl });
      assertRecordAllowed(zone, v, actor);
      added.push(await addRecord(zone.id, v, { apply: false }));
    }
    const include = typeof preset.spfInclude === 'function' ? preset.spfInclude(params) : preset.spfInclude;
    if (include) {
      if (!/^[a-z0-9._-]+$/i.test(include)) throw badRequest({ id: 'Domain SPF tidak valid.', en: 'Invalid SPF domain.' });
      const spf = all<RecordRow>("SELECT * FROM dns_records WHERE zone_id = ? AND name = '@' AND type = 'TXT' AND content LIKE 'v=spf1%'", zone.id);
      if (!spf.length) {
        added.push(await addRecord(zone.id, { name: '@', type: 'TXT', content: `v=spf1 a mx include:${include} ~all`, ttl: zone.ttl }, { apply: false }));
      } else if (spf.some((r) => !isUserRecord(r)) && !actor.staff) {
        notes.push(pickMsg({ id: 'Record SPF dikelola sistem; tambahkan include secara manual lewat admin.', en: 'The SPF record is system-managed; ask an administrator to add the include.' }, locale));
      } else {
        const r = spf[0];
        await updateRecord(r.id, { name: r.name, type: 'TXT', content: insertInSpf(r.content, include), ttl: r.ttl }, { apply: false });
      }
    }
  });
  return { added: added.map((r) => r.id), notes };
}

export function recordCounts(zoneId: number) {
  const total = scalar('SELECT COUNT(*) FROM dns_records WHERE zone_id = ?', zoneId);
  const managed = scalar("SELECT COUNT(*) FROM dns_records WHERE zone_id = ? AND managed_by IS NOT NULL AND managed_by NOT IN ('', 'user')", zoneId);
  return { total, managed, custom: total - managed };
}

