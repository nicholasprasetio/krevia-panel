/**
 * dns — zones, records, templates, health, lookup tool, dynamic DNS, secondary DNS and DNSSEC.
 * Zones/records live in core (core/dns.ts, BIND9 backend); this module is the API on top of it.
 * See docs/api/dns.md.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { audit, auditSystem } from '../../core/audit.ts';
import { accountScope, canAccessAccount, isStaff, loadAccount, requirePerm, requireRole, requireUser } from '../../core/auth.ts';
import { all, get, json, paginate, run, scalar } from '../../core/db.ts';
import {
  applyZone, createZone, defaultRecords, deleteZone, getZone, getZoneByName, registerDefaultRecordsProvider,
  registerZoneConfProvider, renderZone, RECORD_TYPES, zoneForHost, type RecordInput,
} from '../../core/dns.ts';
import { accountHasFeature, registerUsageProvider } from '../../core/features.ts';
import { badRequest, conflict, httpError, likeTerm, listQuery, localeOf, parse, pickMsg, sortColumn, type Locale } from '../../core/http.ts';
import { enqueue } from '../../core/jobs.ts';
import { defineModule, readSchema } from '../../core/modules.ts';
import { registerSearchProvider } from '../../core/search.ts';
import { getSetting, patchSetting, setSetting, type ServerSettings } from '../../core/settings.ts';
import { sys } from '../../core/system.ts';
import type { AccountRow, RecordRow, SessionUser, ZoneRow } from '../../core/types.ts';
import { zDomain, zIp, zIpOrCidr } from '../../core/validators.ts';
import {
  applyDdnsUpdate, createDdns, ddnsCreateSchema, ddnsUpdateSchema, deleteDdns, findByToken, listDdns, normalizeClientIp,
  publicDdnsUrl, rotateDdnsToken, serializeDdns, throttled, type DdnsRow,
} from './ddns.ts';
import { bindDnssecStatus, dnssecStatus } from './dnssec.ts';
import { healthCheck, localizeChecks, LOOKUP_TYPES, lookup, RESOLVERS, type LookupType } from './lookup.ts';
import {
  applyPreset, createRecord, editRecord, importZoneFile, isUserRecord, mutateZone, presetCatalog, recordCreateSchema,
  recordUpdateSchema, removeRecords, resetZoneToTemplate, restoreZone, serializeRecord, snapshotZone, type Actor,
} from './records.ts';
import {
  currentTemplate, DNS_DEFAULTS, dnsSettings, EDITABLE_TYPES, effectiveSecondary, expandTemplate, PLACEHOLDERS,
  templateProvider, validateTemplate, type DnsSettings, type TemplateRecord,
} from './settings.ts';
import { apexNsRecords, applyZonesConf, cleanupOrphanZoneFiles, glueHints, rebuildAll, touchZoneRow, zoneSettings, zoneSummary } from './zones.ts';

// ---------------------------------------------------------------------------------------------
// Registration with core
// ---------------------------------------------------------------------------------------------

registerDefaultRecordsProvider(templateProvider);

registerZoneConfProvider((zone) => {
  const sec = effectiveSecondary();
  const extra: string[] = [];
  const state = zoneSettings(zone).dnssec_state;
  if (zone.dnssec) extra.push('dnssec-policy "default";', 'inline-signing yes;');
  else if (state === 'unsigning') extra.push('dnssec-policy "insecure";', 'inline-signing yes;');
  return { allowTransfer: sec.allow_transfer, alsoNotify: sec.also_notify, extra };
});

registerUsageProvider('dns_zones', (a) => Number(get('SELECT COUNT(*) c FROM dns_zones WHERE account_id = ?', a.id)?.c ?? 0));
registerUsageProvider('dns_records', (a) =>
  Number(get('SELECT COUNT(*) c FROM dns_records r JOIN dns_zones z ON z.id = r.zone_id WHERE z.account_id = ?', a.id)?.c ?? 0),
);
registerUsageProvider('dns_ddns', (a) => Number(get('SELECT COUNT(*) c FROM dns_ddns WHERE account_id = ?', a.id)?.c ?? 0));

registerSearchProvider('dns', (user, q) => {
  const term = likeTerm(q.trim());
  if (q.trim().length < 2) return [];
  const rows =
    user.role === 'super_admin'
      ? all<{ name: string; account_id: number | null; id: number }>("SELECT id, name, account_id FROM dns_zones WHERE name LIKE ? ESCAPE '\\' ORDER BY name LIMIT 10", term)
      : (() => {
          const s = accountScope(user, 'a');
          return all<{ name: string; account_id: number | null; id: number }>(
            `SELECT z.id, z.name, z.account_id FROM dns_zones z JOIN accounts a ON a.id = z.account_id WHERE (${s.where}) AND z.name LIKE ? ESCAPE '\\' ORDER BY z.name LIMIT 10`,
            ...s.params, term,
          );
        })();
  return rows.map((z) => ({
    type: 'dns',
    title: z.name,
    subtitle: 'Zona DNS',
    url: z.account_id ? `/hosting/${z.account_id}/dns?zone=${z.id}` : `/admin/dns?zone=${z.id}`,
  }));
});

// ---------------------------------------------------------------------------------------------
// Access helpers
// ---------------------------------------------------------------------------------------------

interface Access {
  user: SessionUser;
  zone: ZoneRow;
  account: AccountRow | null;
  actor: Actor;
  locale: Locale;
  /** where the web UI lives: hosting (account scoped) or admin */
  area: 'hosting' | 'admin';
}
type AccessFn = (req: FastifyRequest, write: boolean) => Access;

const params = (req: FastifyRequest) => req.params as Record<string, string>;
const accountOf = (id: number | null) => (id ? get<AccountRow>('SELECT * FROM accounts WHERE id = ?', id) ?? null : null);

const hostingAccess: AccessFn = (req, write) => {
  const p = params(req);
  const account = loadAccount(req, p.accountId, { feature: 'dns', write });
  const zone = getZone(Number(p.zoneId));
  if (!zone || zone.account_id !== account.id) throw httpError.notFound({ id: 'Zona DNS tidak ditemukan.', en: 'DNS zone not found.' });
  const user = requireUser(req);
  return { user, zone, account, actor: { staff: isStaff(user) }, locale: localeOf(req), area: 'hosting' };
};

/** Zone of the admin area: super admin sees everything, resellers only zones of their accounts. */
function adminZone(req: FastifyRequest, user: SessionUser, zoneId: number | string): { zone: ZoneRow; account: AccountRow | null } {
  const zone = getZone(Number(zoneId));
  const notFound = httpError.notFound({ id: 'Zona DNS tidak ditemukan.', en: 'DNS zone not found.' });
  if (!zone) throw notFound;
  const account = accountOf(zone.account_id);
  if (user.role !== 'super_admin' && (!account || !canAccessAccount(user, account))) throw notFound;
  return { zone, account };
}

const adminAccess: AccessFn = (req) => {
  const user = requirePerm(req, 'dns.manage');
  const { zone, account } = adminZone(req, user, params(req).zoneId);
  return { user, zone, account, actor: { staff: true }, locale: localeOf(req), area: 'admin' };
};

function serverIpFor(account: AccountRow | null): string {
  return account?.ip_address || getSetting<ServerSettings>('server').ip_address;
}

const TTL_OPTIONS = [60, 300, 600, 1800, 3600, 14400, 43200, 86400];

function typeCatalog(locale: Locale) {
  const m = (id: string, en: string) => pickMsg({ id, en }, locale);
  return [
    { type: 'A', label: m('Alamat IPv4', 'IPv4 address'), fields: [{ key: 'content', label: m('Alamat IPv4', 'IPv4 address'), placeholder: '103.150.10.20' }], example: '103.150.10.20' },
    { type: 'AAAA', label: m('Alamat IPv6', 'IPv6 address'), fields: [{ key: 'content', label: m('Alamat IPv6', 'IPv6 address'), placeholder: '2001:db8::10' }], example: '2001:db8::10' },
    { type: 'CNAME', label: m('Alias (CNAME)', 'Alias (CNAME)'), fields: [{ key: 'target', label: m('Mengarah ke', 'Points to'), placeholder: 'contoh.com' }], example: 'toko.contoh.com' },
    {
      type: 'MX', label: m('Server email (MX)', 'Mail server (MX)'),
      fields: [{ key: 'priority', label: m('Prioritas', 'Priority'), placeholder: '10', number: true }, { key: 'target', label: m('Server email', 'Mail server'), placeholder: 'mail.contoh.com' }],
      example: '10 mail.contoh.com',
    },
    { type: 'TXT', label: m('Teks (TXT)', 'Text (TXT)'), fields: [{ key: 'content', label: m('Isi teks', 'Text value'), placeholder: 'v=spf1 a mx ~all', multiline: true }], example: 'v=spf1 a mx ~all' },
    {
      type: 'SRV', label: m('Layanan (SRV)', 'Service (SRV)'),
      fields: [
        { key: 'priority', label: m('Prioritas', 'Priority'), number: true }, { key: 'weight', label: m('Bobot', 'Weight'), number: true },
        { key: 'port', label: 'Port', number: true }, { key: 'target', label: m('Target', 'Target'), placeholder: 'sip.contoh.com' },
      ],
      example: '_sip._tcp → 10 5 5060 sip.contoh.com',
      name_hint: '_layanan._protokol',
    },
    {
      type: 'CAA', label: m('Otoritas sertifikat (CAA)', 'Certificate authority (CAA)'),
      fields: [{ key: 'flags', label: 'Flag', number: true }, { key: 'tag', label: 'Tag', options: ['issue', 'issuewild', 'iodef'] }, { key: 'value', label: m('Nilai', 'Value'), placeholder: 'letsencrypt.org' }],
      example: '0 issue "letsencrypt.org"',
    },
    { type: 'NS', label: m('Delegasi nameserver (NS)', 'Nameserver delegation (NS)'), fields: [{ key: 'target', label: 'Nameserver', placeholder: 'ns1.contoh.com' }], example: 'ns1.contoh.com', note: m('Hanya untuk subdomain; NS di root dikelola sistem.', 'Subdomains only; root NS records are managed by the system.') },
  ];
}

function metaPayload(locale: Locale, staff: boolean, account: AccountRow | null) {
  const s = getSetting<ServerSettings>('server');
  return {
    types: typeCatalog(locale),
    ttl_options: TTL_OPTIONS,
    default_ttl: s.default_ttl,
    nameservers: { ns1: s.ns1, ns2: s.ns2, ns1_ip: s.ns1_ip || null, ns2_ip: s.ns2_ip || null },
    server_ip: serverIpFor(account),
    max_records_per_zone: dnsSettings().max_records_per_zone,
    lookup_types: LOOKUP_TYPES,
    resolvers: Object.entries(RESOLVERS).filter(([, r]) => staff || !r.staffOnly).map(([key, r]) => ({ key, label: r.label })),
    presets: presetCatalog(locale),
  };
}

// ---------------------------------------------------------------------------------------------
// Validation schemas
// ---------------------------------------------------------------------------------------------

const idSchema = z.coerce.number().int().positive();
const soaSchema = z
  .object({
    email: z.string().trim().max(254).optional(),
    ttl: z.coerce.number().int().min(60).max(604800).optional(),
    refresh: z.coerce.number().int().min(300).max(2419200).optional(),
    retry: z.coerce.number().int().min(60).max(604800).optional(),
    expire: z.coerce.number().int().min(3600).max(4838400).optional(),
    minimum: z.coerce.number().int().min(60).max(259200).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { error: 'Tidak ada perubahan. / Nothing to change.' });

const templateRecordSchema = z.object({
  name: z.string().trim().min(1).max(253),
  type: z.string().trim().transform((v) => v.toUpperCase()).pipe(z.enum(EDITABLE_TYPES)),
  content: z.string().trim().min(1).max(4096),
  ttl: z.coerce.number().int().min(60).max(604800).nullish(),
  priority: z.coerce.number().int().min(0).max(65535).nullish(),
  locked: z.boolean().optional(),
});

const recordsQuery = z
  .object({
    type: z.string().trim().max(100).regex(/^[A-Za-z,\s]*$/, { error: 'Filter tipe tidak valid. / Invalid type filter.' }).optional(),
    managed: z.enum(['user', 'managed', 'all', '']).optional(),
  })
  .passthrough();

const resolverQuery = z.object({
  name: z.string().trim().min(1, { error: 'Nama domain wajib diisi. / Domain name is required.' }).max(300),
  type: z.string().trim().toUpperCase().default('A'),
  resolver: z.string().trim().toLowerCase().default('google'),
});

function parseSoaEmail(email: string, zone: string): string {
  const v = email.trim().toLowerCase();
  const m = /^([a-z0-9_-]+)(?:@|\.)([a-z0-9.-]+\.[a-z]{2,})$/.exec(v);
  if (!m) {
    throw badRequest({
      id: `Email kontak SOA tidak valid. Gunakan bentuk hostmaster@${zone} (nama sebelum @ tanpa titik).`,
      en: `Invalid SOA contact email. Use the form hostmaster@${zone} (no dots before the @).`,
    });
  }
  return `${m[1]}.${m[2]}`;
}

function parseIpList(label: string, items: string[], schema: z.ZodType<string>): string[] {
  const out: string[] = [];
  for (const item of items) {
    const r = schema.safeParse(item);
    if (!r.success) throw badRequest({ id: `${label}: "${item}" bukan alamat IP yang valid.`, en: `${label}: "${item}" is not a valid IP address.` });
    out.push(r.data);
  }
  return [...new Set(out)];
}

// ---------------------------------------------------------------------------------------------
// Shared zone routes (hosting + admin)
// ---------------------------------------------------------------------------------------------

function registerZoneRoutes(app: FastifyInstance, base: string, access: AccessFn) {
  const auditFor = (req: FastifyRequest, a: Access, action: string, target: string, details: Record<string, unknown> = {}) =>
    audit(req, action, { accountId: a.zone.account_id, target, details: { zone: a.zone.name, ...details } });

  app.get(base, async (req) => {
    const a = access(req, false);
    return zoneSummary(a.zone, a.account);
  });

  app.get(`${base}/records`, async (req) => {
    const a = access(req, false);
    const lq = listQuery(req);
    const q = parse(recordsQuery, req.query ?? {}, req);
    const where = ['r.zone_id = ?'];
    const ps: (string | number)[] = [a.zone.id];
    if (q.type) {
      const types = q.type.toUpperCase().split(',').map((t) => t.trim()).filter((t) => (RECORD_TYPES as readonly string[]).includes(t));
      if (types.length) {
        where.push(`r.type IN (${types.map(() => '?').join(',')})`);
        ps.push(...types);
      }
    }
    if (q.managed === 'user') where.push("(r.managed_by IS NULL OR r.managed_by IN ('', 'user'))");
    else if (q.managed === 'managed') where.push("(r.managed_by IS NOT NULL AND r.managed_by NOT IN ('', 'user'))");
    if (lq.search) {
      where.push("(r.name LIKE ? ESCAPE '\\' OR r.content LIKE ? ESCAPE '\\' OR (CASE WHEN r.name = '@' THEN ? ELSE r.name || '.' || ? END) LIKE ? ESCAPE '\\')");
      const t = likeTerm(lq.search);
      ps.push(t, t, a.zone.name, a.zone.name, t);
    }
    const dir = lq.order;
    const orderBy = lq.sort
      ? `${sortColumn(lq.sort, { name: 'r.name', type: 'r.type', content: 'r.content', ttl: 'r.ttl', updated: 'r.updated_at', created: 'r.created_at' }, 'r.name')} ${dir}, r.id`
      : "CASE r.type WHEN 'NS' THEN 0 WHEN 'A' THEN 1 WHEN 'AAAA' THEN 2 WHEN 'CNAME' THEN 3 WHEN 'MX' THEN 4 WHEN 'TXT' THEN 5 ELSE 6 END, r.name, r.id";
    const page = paginate<RecordRow>(`SELECT r.* FROM dns_records r WHERE ${where.join(' AND ')}`, ps, { page: lq.page, perPage: lq.perPage, orderBy });
    const types: Record<string, number> = {};
    for (const t of all<{ type: string; n: number }>('SELECT type, COUNT(*) n FROM dns_records WHERE zone_id = ? GROUP BY type', a.zone.id)) types[t.type] = t.n;
    return {
      ...page,
      items: page.items.map((r) => serializeRecord(r, a.zone, { canEditManaged: a.actor.staff, locale: a.locale })),
      types,
    };
  });

  app.post(`${base}/records`, async (req, reply) => {
    const a = access(req, true);
    const body = parse(recordCreateSchema, req.body, req);
    const rec = await createRecord(a.zone, body, a.actor);
    auditFor(req, a, 'dns.record.create', `${rec.type} ${rec.name}`, { id: rec.id, content: rec.content });
    reply.code(201);
    return serializeRecord(rec, getZone(a.zone.id)!, { canEditManaged: a.actor.staff, locale: a.locale });
  });

  const recordOf = (a: Access, req: FastifyRequest): RecordRow => {
    const rec = get<RecordRow>('SELECT * FROM dns_records WHERE id = ? AND zone_id = ?', Number(params(req).recordId), a.zone.id);
    if (!rec) throw httpError.notFound({ id: 'Record tidak ditemukan.', en: 'Record not found.' });
    return rec;
  };

  app.get(`${base}/records/:recordId`, async (req) => {
    const a = access(req, false);
    return serializeRecord(recordOf(a, req), a.zone, { canEditManaged: a.actor.staff, locale: a.locale });
  });

  app.put(`${base}/records/:recordId`, async (req) => {
    const a = access(req, true);
    const rec = recordOf(a, req);
    const body = parse(recordUpdateSchema, req.body, req);
    if (!Object.keys(body).length) throw badRequest({ id: 'Tidak ada perubahan yang dikirim.', en: 'No changes were sent.' });
    const updated = await editRecord(a.zone, rec, body, a.actor);
    auditFor(req, a, 'dns.record.update', `${updated.type} ${updated.name}`, { id: rec.id, before: `${rec.content}`, after: updated.content });
    return serializeRecord(updated, getZone(a.zone.id)!, { canEditManaged: a.actor.staff, locale: a.locale });
  });

  app.delete(`${base}/records/:recordId`, async (req) => {
    const a = access(req, true);
    const rec = recordOf(a, req);
    await removeRecords(a.zone, [rec], a.actor);
    auditFor(req, a, 'dns.record.delete', `${rec.type} ${rec.name}`, { id: rec.id, content: rec.content });
    return { ok: true };
  });

  app.post(`${base}/records/bulk-delete`, async (req) => {
    const a = access(req, true);
    const { ids } = parse(z.object({ ids: z.array(idSchema).min(1, { error: 'Pilih minimal satu record. / Select at least one record.' }).max(200) }), req.body, req);
    const unique = [...new Set(ids)];
    const recs = all<RecordRow>(`SELECT * FROM dns_records WHERE zone_id = ? AND id IN (${unique.map(() => '?').join(',')})`, a.zone.id, ...unique);
    if (recs.length !== unique.length) throw httpError.notFound({ id: 'Sebagian record tidak ditemukan di zona ini.', en: 'Some records were not found in this zone.' });
    await removeRecords(a.zone, recs, a.actor);
    auditFor(req, a, 'dns.record.bulk_delete', a.zone.name, { count: recs.length, ids: unique });
    return { ok: true, deleted: recs.length };
  });

  app.post(`${base}/reset`, async (req) => {
    const a = access(req, true);
    const body = parse(z.object({ confirm: z.boolean().default(false), keep_custom: z.boolean().default(false), dry_run: z.boolean().default(false) }), req.body, req);
    const template: RecordInput[] = defaultRecords(a.zone.name, serverIpFor(a.account));
    const rows = all<RecordRow>('SELECT * FROM dns_records WHERE zone_id = ?', a.zone.id);
    const willRemove = rows.filter((r) => r.managed_by === 'system' || (isUserRecord(r) && !body.keep_custom));
    if (body.dry_run) {
      return { dry_run: true, will_remove: willRemove.length, will_add: template.length, kept: rows.length - willRemove.length };
    }
    if (!body.confirm) {
      throw badRequest({
        id: `Reset akan menghapus ${willRemove.length} record dan memasang ${template.length} record template. Kirim confirm: true untuk melanjutkan.`,
        en: `Reset will delete ${willRemove.length} records and install ${template.length} template records. Send confirm: true to continue.`,
      });
    }
    const out = await resetZoneToTemplate(a.zone, template, { keepCustom: body.keep_custom });
    auditFor(req, a, 'dns.zone.reset', a.zone.name, { ...out, keep_custom: body.keep_custom });
    return { ok: true, ...out };
  });

  app.get(`${base}/export`, async (req, reply) => {
    const a = access(req, false);
    const content = renderZone(a.zone.id);
    const filename = `${a.zone.name}.zone`;
    auditFor(req, a, 'dns.zone.export', a.zone.name);
    if ((req.query as any)?.format === 'json') return { filename, content };
    reply.header('content-type', 'text/plain; charset=utf-8');
    reply.header('content-disposition', `attachment; filename="${filename}"`);
    return content;
  });

  app.get(`${base}/presets`, async (req) => {
    const a = access(req, false);
    return { items: presetCatalog(a.locale) };
  });

  app.post(`${base}/presets/:key`, async (req) => {
    const a = access(req, true);
    const body = parse(z.object({ params: z.record(z.string(), z.string().max(500)).default({}) }), req.body ?? {}, req);
    const { key } = parse(z.object({ key: z.string().regex(/^[a-z0-9-]{1,40}$/, { error: 'Preset tidak dikenal. / Unknown preset.' }) }), { key: params(req).key }, req);
    const out = await applyPreset(a.zone, key, { ...body.params }, a.actor, a.locale);
    auditFor(req, a, 'dns.zone.preset', key, { added: out.added.length });
    return { ok: true, ...out };
  });

  app.get(`${base}/health`, async (req) => {
    const a = access(req, false);
    const q = req.query as Record<string, string | undefined>;
    const cached = get<{ status: string; checks: string; simulated: number; checked_at: string }>('SELECT * FROM dns_health WHERE zone_id = ?', a.zone.id);
    const fresh = q.refresh === '1' || q.refresh === 'true';
    const ageMs = cached ? Date.now() - Date.parse(`${cached.checked_at.replace(' ', 'T')}Z`) : Infinity;
    if (cached && !fresh && ageMs < 15 * 60_000) {
      return { zone: a.zone.name, status: cached.status, simulated: !!cached.simulated, checked_at: cached.checked_at, checks: localizeChecks(json(cached.checks, []), a.locale), cached: true };
    }
    if (throttled(`health:${a.zone.id}`, 6, 60_000)) throw httpError.tooMany({ id: 'Pemeriksaan DNS terlalu sering. Tunggu sebentar.', en: 'DNS checks are too frequent. Please wait a moment.' });
    const report = await healthCheck(a.zone, serverIpFor(a.account), a.locale);
    run(
      `INSERT INTO dns_health (zone_id, status, checks, simulated, checked_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(zone_id) DO UPDATE SET status = excluded.status, checks = excluded.checks, simulated = excluded.simulated, checked_at = excluded.checked_at`,
      a.zone.id, report.status, JSON.stringify(report.checks), report.simulated ? 1 : 0, report.checked_at,
    );
    return { ...report, checks: localizeChecks(report.checks, a.locale), cached: false };
  });

  app.get(`${base}/dnssec`, async (req) => {
    const a = access(req, false);
    const status = await dnssecStatus(a.zone, zoneSettings(a.zone).dnssec_state);
    return {
      zone: a.zone.name,
      ...status,
      bind_status: a.actor.staff && status.enabled ? await bindDnssecStatus(a.zone) : null,
      instructions: pickMsg(
        status.enabled
          ? { id: 'Salin salah satu record DS di bawah ke registrar domain Anda (menu DNSSEC / DS records). Sebelum DS dipasang, DNSSEC belum melindungi domain.', en: 'Copy one of the DS records below to your domain registrar (DNSSEC / DS records page). Until the DS is published, DNSSEC does not protect the domain.' }
          : status.state === 'unsigning'
            ? { id: 'DNSSEC sedang dinonaktifkan. Hapus record DS di registrar, tunggu minimal 24 jam, lalu selesaikan penghapusan.', en: 'DNSSEC is being disabled. Remove the DS record at your registrar, wait at least 24 hours, then finish removal.' }
            : { id: 'DNSSEC belum aktif untuk zona ini. Hubungi penyedia hosting untuk mengaktifkannya.', en: 'DNSSEC is not enabled for this zone. Ask your hosting provider to enable it.' },
        a.locale,
      ),
    };
  });
}

// ---------------------------------------------------------------------------------------------
// Module
// ---------------------------------------------------------------------------------------------

export default defineModule({
  name: 'dns',
  order: 150,
  schema: readSchema(import.meta.url),
  features: [
    { key: 'dns', group: 'dns', label: { id: 'Editor zona DNS', en: 'DNS zone editor' }, description: { id: 'Kelola record DNS domain sendiri, cek kesehatan DNS dan alat lookup.', en: 'Manage the DNS records of your own domains, DNS health and lookup tools.' } },
    { key: 'dns_ddns', group: 'dns', label: { id: 'DNS dinamis', en: 'Dynamic DNS' }, description: { id: 'Perbarui record A/AAAA otomatis lewat URL token.', en: 'Update an A/AAAA record automatically through a token URL.' } },
  ],
  // permission `dns.manage` is registered by core

  async init() {
    if (!sys.isLinux) return;
    try {
      await sys.mkdir('/etc/bind/krevia', { mode: 0o755, owner: 'bind' });
      if (!(await sys.exists('/etc/bind/named.conf.krevia'))) await applyZonesConf();
    } catch (err) {
      console.warn('[dns] could not prepare /etc/bind/krevia:', (err as Error).message);
    }
  },

  async routes(app) {
    // ---------------------------------------------------------------- hosting (customer + staff)
    const H = '/accounts/:accountId/dns';

    app.get(`${H}/meta`, async (req) => {
      const account = loadAccount(req, params(req).accountId, { feature: 'dns' });
      return metaPayload(localeOf(req), isStaff(requireUser(req)), account);
    });

    app.get(`${H}/zones`, async (req) => {
      const account = loadAccount(req, params(req).accountId, { feature: 'dns' });
      const lq = listQuery(req);
      let sql = 'SELECT * FROM dns_zones WHERE account_id = ?';
      const ps: (string | number)[] = [account.id];
      if (lq.search) {
        sql += " AND name LIKE ? ESCAPE '\\'";
        ps.push(likeTerm(lq.search));
      }
      const page = paginate<ZoneRow>(sql, ps, { page: lq.page, perPage: lq.perPage, orderBy: lq.order === 'DESC' ? 'name DESC' : 'name' });
      return { ...page, items: page.items.map((z) => zoneSummary(z, account)) };
    });

    registerZoneRoutes(app, `${H}/zones/:zoneId`, hostingAccess);

    // lookup tool
    app.get(`${H}/lookup`, async (req) => {
      loadAccount(req, params(req).accountId, { feature: 'dns' });
      return runLookup(req);
    });

    // dynamic DNS
    const D = `${H}/ddns`;
    const ddnsAccount = (req: FastifyRequest, write: boolean) => loadAccount(req, params(req).accountId, { feature: 'dns_ddns', write });
    const ddnsRow = (account: AccountRow, req: FastifyRequest): DdnsRow => {
      const row = get<DdnsRow>('SELECT * FROM dns_ddns WHERE id = ? AND account_id = ?', Number(params(req).ddnsId), account.id);
      if (!row) throw httpError.notFound({ id: 'Entri DNS dinamis tidak ditemukan.', en: 'Dynamic DNS entry not found.' });
      return row;
    };
    const zoneName = (id: number) => getZone(id)?.name ?? '';

    app.get(D, async (req) => {
      const account = ddnsAccount(req, false);
      const max = dnsSettings().ddns_max_per_account;
      const rows = listDdns(account.id);
      return {
        items: rows.map((r) => serializeDdns(r, zoneName(r.zone_id))),
        limit: { used: rows.length, max },
        zones: all<{ id: number; name: string }>('SELECT id, name FROM dns_zones WHERE account_id = ? ORDER BY name', account.id),
        url_template: publicDdnsUrl('<token>') + '?ip=<alamat-ip>',
      };
    });

    app.post(D, async (req, reply) => {
      const account = ddnsAccount(req, true);
      const body = parse(ddnsCreateSchema, req.body, req);
      const zone = getZone(body.zone_id);
      if (!zone || zone.account_id !== account.id) throw httpError.notFound({ id: 'Zona DNS tidak ditemukan.', en: 'DNS zone not found.' });
      const { row, token } = await createDdns(account, zone, body);
      audit(req, 'dns.ddns.create', { accountId: account.id, target: serializeDdns(row, zone.name).hostname, details: { type: row.type } });
      reply.code(201);
      return serializeDdns(row, zone.name, { token });
    });

    app.patch(`${D}/:ddnsId`, async (req) => {
      const account = ddnsAccount(req, true);
      const row = ddnsRow(account, req);
      const body = parse(ddnsUpdateSchema, req.body, req);
      if (!Object.keys(body).length) throw badRequest({ id: 'Tidak ada perubahan yang dikirim.', en: 'No changes were sent.' });
      run(
        'UPDATE dns_ddns SET enabled = ?, ttl = ?, description = ? WHERE id = ?',
        body.enabled === undefined ? row.enabled : body.enabled ? 1 : 0,
        body.ttl ?? row.ttl,
        body.description === undefined ? row.description : body.description,
        row.id,
      );
      const updated = get<DdnsRow>('SELECT * FROM dns_ddns WHERE id = ?', row.id)!;
      if (body.ttl && body.ttl !== row.ttl) {
        const rec = get<RecordRow>("SELECT * FROM dns_records WHERE zone_id = ? AND name = ? AND type = ? AND managed_by = 'ddns'", row.zone_id, row.name, row.type);
        if (rec) await mutateZone(row.zone_id, () => { run("UPDATE dns_records SET ttl = ?, updated_at = datetime('now') WHERE id = ?", body.ttl!, rec.id); run("UPDATE dns_zones SET serial = serial + 1 WHERE id = ?", row.zone_id); });
      }
      audit(req, 'dns.ddns.update', { accountId: account.id, target: `${row.name}.${zoneName(row.zone_id)}`, details: body });
      return serializeDdns(updated, zoneName(updated.zone_id));
    });

    app.post(`${D}/:ddnsId/rotate`, async (req) => {
      const account = ddnsAccount(req, true);
      const { row, token } = rotateDdnsToken(ddnsRow(account, req));
      audit(req, 'dns.ddns.rotate', { accountId: account.id, target: `${row.name}.${zoneName(row.zone_id)}` });
      return serializeDdns(row, zoneName(row.zone_id), { token });
    });

    app.delete(`${D}/:ddnsId`, async (req) => {
      const account = ddnsAccount(req, true);
      const row = ddnsRow(account, req);
      await deleteDdns(row);
      audit(req, 'dns.ddns.delete', { accountId: account.id, target: `${row.name}.${zoneName(row.zone_id)}` });
      return { ok: true };
    });

    // ------------------------------------------------------- public Dynamic DNS update endpoint
    // GET only: DDNS clients (routers, curl, inadyn) cannot send the panel CSRF header.
    app.get('/dns/ddns/:token', async (req, reply) => {
      const q = req.query as Record<string, string | undefined>;
      const clientIp = normalizeClientIp(req.ip);
      const row = findByToken(String(params(req).token));
      if (!row) {
        if (throttled(`ddns-bad:${clientIp}`, 20, 60_000)) throw httpError.tooMany();
        throw httpError.notFound({ id: 'Token DNS dinamis tidak valid.', en: 'Invalid dynamic DNS token.' });
      }
      if (throttled(`ddns:${row.id}`, 30, 60_000)) throw httpError.tooMany({ id: 'Terlalu banyak pembaruan. Maksimal 30 per menit.', en: 'Too many updates. At most 30 per minute.' });
      const account = get<AccountRow>('SELECT * FROM accounts WHERE id = ?', row.account_id);
      if (!account) throw httpError.notFound();
      if (account.status === 'suspended') throw httpError.suspended();
      if (!accountHasFeature(account, 'dns_ddns')) throw httpError.featureDisabled();
      if (!row.enabled) throw httpError.forbidden({ id: 'Entri DNS dinamis ini dinonaktifkan.', en: 'This dynamic DNS entry is disabled.' });
      const ip = (q.ip ?? q.myip ?? q[row.type === 'A' ? 'ipv4' : 'ipv6'] ?? clientIp).trim();
      const res = await applyDdnsUpdate(row, normalizeClientIp(ip), clientIp);
      if (res.changed) auditSystem('dns.ddns.update', { accountId: account.id, target: res.hostname, details: { ip: res.ip, client: clientIp } });
      if (q.format === 'text') {
        reply.header('content-type', 'text/plain; charset=utf-8');
        return `${res.changed ? 'good' : 'nochg'} ${res.ip}\n`;
      }
      return res;
    });

    // ----------------------------------------------------------------------- admin (WHM-like)
    const A = '/admin/dns';

    app.get(`${A}/meta`, async (req) => {
      requirePerm(req, 'dns.manage');
      return metaPayload(localeOf(req), true, null);
    });

    app.get(`${A}/overview`, async (req) => {
      const user = requirePerm(req, 'dns.manage');
      const scope = user.role === 'super_admin' ? { where: '1=1', params: [] as number[] } : accountScope(user, 'a');
      const zoneFilter = user.role === 'super_admin' ? '1=1' : `z.account_id IN (SELECT a.id FROM accounts a WHERE ${scope.where})`;
      const n = (sql: string) => Number(scalar(sql, ...scope.params));
      return {
        zones: n(`SELECT COUNT(*) FROM dns_zones z WHERE ${zoneFilter}`),
        records: n(`SELECT COUNT(*) FROM dns_records r JOIN dns_zones z ON z.id = r.zone_id WHERE ${zoneFilter}`),
        signed_zones: n(`SELECT COUNT(*) FROM dns_zones z WHERE z.dnssec = 1 AND ${zoneFilter}`),
        ddns_entries: n(`SELECT COUNT(*) FROM dns_ddns d JOIN dns_zones z ON z.id = d.zone_id WHERE ${zoneFilter}`),
        unhealthy: n(`SELECT COUNT(*) FROM dns_health h JOIN dns_zones z ON z.id = h.zone_id WHERE h.status != 'ok' AND ${zoneFilter}`),
        rebuild_pending: dnsSettings().rebuild_pending,
      };
    });

    app.get(`${A}/zones`, async (req) => {
      const user = requirePerm(req, 'dns.manage');
      const lq = listQuery(req);
      const q = req.query as Record<string, string | undefined>;
      const where: string[] = [];
      const ps: (string | number)[] = [];
      if (user.role !== 'super_admin') {
        const s = accountScope(user, 'a');
        where.push(`a.id IS NOT NULL AND (${s.where})`);
        ps.push(...s.params);
      }
      if (lq.search) {
        where.push("(z.name LIKE ? ESCAPE '\\' OR a.username LIKE ? ESCAPE '\\' OR u.username LIKE ? ESCAPE '\\' OR u.name LIKE ? ESCAPE '\\')");
        const t = likeTerm(lq.search);
        ps.push(t, t, t, t);
      }
      if (q.account_id) {
        where.push('z.account_id = ?');
        ps.push(Number(q.account_id) || 0);
      }
      if (q.dnssec === '1' || q.dnssec === 'true') where.push('z.dnssec = 1');
      if (q.server === '1') where.push('z.account_id IS NULL');
      if (lq.status === 'unhealthy') where.push("h.status IN ('warn', 'fail')");
      const sql = `SELECT z.*, a.username AS account_username, u.username AS owner_username, u.name AS owner_name,
          h.status AS health_status, h.checked_at AS health_checked_at,
          (SELECT COUNT(*) FROM dns_records r WHERE r.zone_id = z.id) AS record_count
        FROM dns_zones z LEFT JOIN accounts a ON a.id = z.account_id LEFT JOIN users u ON u.id = a.owner_id LEFT JOIN dns_health h ON h.zone_id = z.id
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''}`;
      const dir = lq.order;
      const orderBy = `${sortColumn(lq.sort, { name: 'z.name', records: 'record_count', updated: 'z.updated_at', created: 'z.created_at', account: 'a.username' }, 'z.name')} ${dir}, z.id`;
      const page = paginate<any>(sql, ps, { page: lq.page, perPage: lq.perPage, orderBy });
      return {
        ...page,
        items: page.items.map((r) => ({
          id: r.id,
          name: r.name,
          account_id: r.account_id,
          account: r.account_id ? { id: r.account_id, username: r.account_username } : null,
          owner: r.owner_username ? { username: r.owner_username, name: r.owner_name } : null,
          serial: r.serial,
          ttl: r.ttl,
          record_count: r.record_count,
          dnssec: { enabled: !!r.dnssec, state: r.dnssec ? 'active' : zoneSettings(r).dnssec_state === 'unsigning' ? 'unsigning' : 'off' },
          health: r.health_status ? { status: r.health_status, checked_at: r.health_checked_at } : null,
          updated_at: r.updated_at,
          created_at: r.created_at,
        })),
      };
    });

    app.post(`${A}/zones`, async (req, reply) => {
      const user = requirePerm(req, 'dns.manage');
      const body = parse(
        z.object({
          name: zDomain,
          account_id: z.coerce.number().int().positive().nullish(),
          ip: zIp.optional(),
          template: z.boolean().default(true),
          import_content: z.string().max(900_000).optional(),
        }),
        req.body,
        req,
      );
      let account: AccountRow | null = null;
      if (body.account_id) {
        account = accountOf(body.account_id);
        if (!account || !canAccessAccount(user, account)) throw httpError.notFound({ id: 'Akun hosting tidak ditemukan.', en: 'Hosting account not found.' });
      } else if (user.role !== 'super_admin') {
        throw badRequest({ id: 'Pilih akun hosting pemilik zona ini.', en: 'Choose the hosting account that owns this zone.' });
      }
      if (getZoneByName(body.name)) throw conflict({ id: `Zona ${body.name} sudah ada.`, en: `The zone ${body.name} already exists.` });
      const owned = get<{ account_id: number }>('SELECT account_id FROM domains WHERE name = ?', body.name);
      if (owned && owned.account_id !== (account?.id ?? null)) {
        throw conflict({
          id: `${body.name} sudah terdaftar sebagai domain milik akun hosting lain. Zona hanya bisa dibuat untuk akun pemilik domain.`,
          en: `${body.name} is already a domain of another hosting account. The zone can only be created for the account that owns the domain.`,
        });
      }
      const parent = zoneForHost(body.name);
      if (parent && parent.account_id !== (account?.id ?? null)) {
        throw conflict({
          id: `${body.name} berada di dalam zona ${parent.name} milik akun lain. Buat sebagai record di zona tersebut.`,
          en: `${body.name} sits inside the zone ${parent.name} owned by another account. Create it as a record in that zone.`,
        });
      }
      const ip = body.ip ?? serverIpFor(account);
      const zone = await createZone(body.name, account?.id ?? null, { ip, records: body.template ? undefined : apexNsRecords(), apply: false });
      try {
        if (body.import_content) {
          await applyZone(zone.id, { newZone: true });
          await importZoneFile(zone, body.import_content, { mode: 'merge', dryRun: false, importNs: false, ensureNs: apexNsRecords });
        } else {
          await applyZone(zone.id, { newZone: true });
        }
      } catch (err) {
        await deleteZone(zone.id);
        throw err;
      }
      audit(req, 'dns.zone.create', { accountId: account?.id ?? null, target: body.name, details: { template: body.template, imported: !!body.import_content } });
      reply.code(201);
      return zoneSummary(getZone(zone.id)!, account);
    });

    registerZoneRoutes(app, `${A}/zones/:zoneId`, adminAccess);

    app.put(`${A}/zones/:zoneId`, async (req) => {
      const a = adminAccess(req, true);
      const body = parse(soaSchema, req.body, req);
      await mutateZone(a.zone.id, () => {
        run(
          "UPDATE dns_zones SET soa_email = ?, ttl = ?, refresh = ?, retry = ?, expire = ?, minimum = ?, serial = ?, updated_at = datetime('now') WHERE id = ?",
          body.email ? parseSoaEmail(body.email, a.zone.name) : a.zone.soa_email,
          body.ttl ?? a.zone.ttl, body.refresh ?? a.zone.refresh, body.retry ?? a.zone.retry, body.expire ?? a.zone.expire, body.minimum ?? a.zone.minimum,
          bumpedSerial(a.zone.serial), a.zone.id,
        );
      });
      audit(req, 'dns.zone.update', { accountId: a.zone.account_id, target: a.zone.name, details: body });
      return zoneSummary(getZone(a.zone.id)!, a.account);
    });

    app.delete(`${A}/zones/:zoneId`, async (req) => {
      const a = adminAccess(req, true);
      const force = ['1', 'true'].includes(String((req.query as any)?.force ?? ''));
      const domain = get<{ id: number; type: string }>('SELECT id, type FROM domains WHERE name = ?', a.zone.name);
      if (domain && !force) {
        throw conflict(
          {
            id: `${a.zone.name} masih terdaftar sebagai domain hosting. Menghapus zonanya akan membuat situs dan email domain ini tidak dapat ditemukan. Hapus domain di menu Domain, atau tambahkan ?force=1 jika Anda yakin.`,
            en: `${a.zone.name} is still a hosting domain. Deleting its zone makes the site and email unreachable. Remove the domain under Domains, or add ?force=1 if you are sure.`,
          },
          { domain_id: domain.id },
        );
      }
      const records = scalar('SELECT COUNT(*) FROM dns_records WHERE zone_id = ?', a.zone.id);
      await deleteZone(a.zone.id);
      await cleanupOrphanZoneFiles();
      audit(req, 'dns.zone.delete', { accountId: a.zone.account_id, target: a.zone.name, details: { records, force } });
      return { ok: true };
    });

    app.post(`${A}/zones/:zoneId/import`, async (req) => {
      const a = adminAccess(req, true);
      const body = parse(
        z.object({
          content: z.string().min(1, { error: 'Isi zone file kosong. / The zone file is empty.' }).max(900_000),
          mode: z.enum(['merge', 'replace']).default('merge'),
          dry_run: z.boolean().default(false),
          import_ns: z.boolean().default(false),
        }),
        req.body,
        req,
      );
      const out = await importZoneFile(a.zone, body.content, { mode: body.mode, dryRun: body.dry_run, importNs: body.import_ns, ensureNs: apexNsRecords });
      if (!body.dry_run) audit(req, 'dns.zone.import', { accountId: a.zone.account_id, target: a.zone.name, details: { mode: body.mode, added: out.added, skipped: out.skipped.length } });
      return out;
    });

    app.put(`${A}/zones/:zoneId/dnssec`, async (req) => {
      const a = adminAccess(req, true);
      const body = parse(z.object({ enabled: z.boolean(), remove_now: z.boolean().default(false) }), req.body, req);
      const snap = snapshotZone(a.zone.id);
      const st = zoneSettings(a.zone);
      const stamp = new Date().toISOString().slice(0, 19).replace('T', ' ');
      let action: string | null = null;
      if (body.enabled && !a.zone.dnssec) {
        touchZoneRow(a.zone.id, { dnssec: 1, settings: { ...st, dnssec_state: 'signed', dnssec_changed_at: stamp } });
        action = 'dns.dnssec.enable';
      } else if (!body.enabled && a.zone.dnssec) {
        touchZoneRow(a.zone.id, { dnssec: 0, settings: { ...st, dnssec_state: body.remove_now ? null : 'unsigning', dnssec_changed_at: stamp } });
        action = body.remove_now ? 'dns.dnssec.remove' : 'dns.dnssec.disable';
      } else if (!body.enabled && st.dnssec_state === 'unsigning' && body.remove_now) {
        touchZoneRow(a.zone.id, { dnssec: 0, settings: { ...st, dnssec_state: null, dnssec_changed_at: stamp } });
        action = 'dns.dnssec.remove';
      }
      let warnings: string[] = [];
      if (action) {
        try {
          warnings = (await applyZonesConf(a.locale)).warnings;
        } catch (err) {
          restoreZone(snap);
          throw err;
        }
        audit(req, action, { accountId: a.zone.account_id, target: a.zone.name });
      }
      const zone = getZone(a.zone.id)!;
      return { changed: !!action, warnings, ...(await dnssecStatus(zone, zoneSettings(zone).dnssec_state)) };
    });

    app.get(`${A}/lookup`, async (req) => {
      requirePerm(req, 'dns.manage');
      return runLookup(req);
    });

    // ---- server-wide configuration (super admin)
    app.get(`${A}/template`, async (req) => {
      requireRole(req, 'super_admin');
      return templatePayload(req);
    });

    app.put(`${A}/template`, async (req) => {
      requireRole(req, 'super_admin');
      const body = parse(z.object({ records: z.array(templateRecordSchema).min(1).max(100) }), req.body, req);
      const records = validateTemplate(body.records as TemplateRecord[]);
      setSetting('dns', { ...dnsSettings(), template: records });
      audit(req, 'dns.template.update', { target: 'template', details: { records: records.length } });
      return templatePayload(req);
    });

    app.post(`${A}/template/reset`, async (req) => {
      requireRole(req, 'super_admin');
      setSetting('dns', { ...dnsSettings(), template: null });
      audit(req, 'dns.template.reset', { target: 'template' });
      return templatePayload(req);
    });

    app.post(`${A}/template/preview`, async (req) => {
      requireRole(req, 'super_admin');
      const body = parse(
        z.object({ records: z.array(templateRecordSchema).max(100).optional(), domain: zDomain.default('contoh.com'), ip: zIp.optional() }),
        req.body ?? {},
        req,
      );
      const records = body.records ? validateTemplate(body.records as TemplateRecord[]) : currentTemplate().records;
      return { domain: body.domain, records: expandTemplate(records, body.domain, body.ip ?? getSetting<ServerSettings>('server').ip_address) };
    });

    app.get(`${A}/settings`, async (req) => {
      requireRole(req, 'super_admin');
      return settingsPayload(localeOf(req));
    });

    app.put(`${A}/settings`, async (req) => {
      requireRole(req, 'super_admin');
      const body = parse(
        z.object({
          default_ttl: z.coerce.number().int().min(60).max(604800).optional(),
          ns1: zDomain.optional(),
          ns2: zDomain.optional(),
          ns1_ip: z.union([zIp, z.literal('')]).optional(),
          ns2_ip: z.union([zIp, z.literal('')]).optional(),
          max_records_per_zone: z.coerce.number().int().min(0).max(100000).optional(),
          ddns_max_per_account: z.coerce.number().int().min(0).max(1000).optional(),
          ddns_ttl: z.coerce.number().int().min(30).max(86400).optional(),
        }),
        req.body,
        req,
      );
      const server = getSetting<ServerSettings>('server');
      const next = { ...server, ...Object.fromEntries(Object.entries(body).filter(([k, v]) => v !== undefined && ['default_ttl', 'ns1', 'ns2', 'ns1_ip', 'ns2_ip'].includes(k))) } as ServerSettings;
      if (next.ns1 && next.ns2 && next.ns1.toLowerCase() === next.ns2.toLowerCase()) {
        throw badRequest({ id: 'Nameserver 1 dan 2 harus berbeda.', en: 'Nameserver 1 and 2 must be different.' });
      }
      // the default TTL only applies to new zones/records; nameserver changes must reach the apex NS of every zone
      const nsChanged = next.ns1 !== server.ns1 || next.ns2 !== server.ns2;
      const ipsChanged = next.ns1_ip !== server.ns1_ip || next.ns2_ip !== server.ns2_ip;
      const dnsOld = dnsSettings();
      patchSetting<ServerSettings>('server', { default_ttl: next.default_ttl, ns1: next.ns1, ns2: next.ns2, ns1_ip: next.ns1_ip, ns2_ip: next.ns2_ip });
      setSetting('dns', {
        ...dnsOld,
        max_records_per_zone: body.max_records_per_zone ?? dnsOld.max_records_per_zone,
        ddns_max_per_account: body.ddns_max_per_account ?? dnsOld.ddns_max_per_account,
        ddns_ttl: body.ddns_ttl ?? dnsOld.ddns_ttl,
        rebuild_pending: dnsOld.rebuild_pending || nsChanged,
        previous_ns: nsChanged
          ? [...new Set([...(dnsOld.previous_ns ?? []), server.ns1, server.ns2].filter(Boolean).map((n) => n.toLowerCase()))].filter(
              (n) => n !== next.ns1?.toLowerCase() && n !== next.ns2?.toLowerCase(),
            )
          : (dnsOld.previous_ns ?? []),
      });
      let warnings: string[] = [];
      if (ipsChanged) {
        try {
          warnings = (await applyZonesConf(localeOf(req))).warnings;
        } catch (err) {
          patchSetting<ServerSettings>('server', { default_ttl: server.default_ttl, ns1: server.ns1, ns2: server.ns2, ns1_ip: server.ns1_ip, ns2_ip: server.ns2_ip });
          setSetting('dns', dnsOld);
          throw err;
        }
      }
      audit(req, 'dns.settings.update', { target: 'settings', details: body });
      return { ...settingsPayload(localeOf(req)), warnings };
    });

    app.post(`${A}/nameservers/glue`, async (req) => {
      requireRole(req, 'super_admin');
      const server = getSetting<ServerSettings>('server');
      const created: string[] = [];
      for (const hint of glueHints(localeOf(req))) {
        const zone = hint.hosted_zone ? getZoneByName(hint.hosted_zone) : undefined;
        if (!zone || !hint.ip) continue;
        const rel = hint.nameserver.toLowerCase().slice(0, -(zone.name.length + 1));
        const exists = get("SELECT id FROM dns_records WHERE zone_id = ? AND name = ? AND type IN ('A', 'AAAA')", zone.id, rel);
        if (exists) continue;
        await mutateZone(zone.id, async () => {
          const { upsertManagedRecord } = await import('../../core/dns.ts');
          await upsertManagedRecord(zone.name, 'system', { name: rel, type: hint.ip!.includes(':') ? 'AAAA' : 'A', content: hint.ip!, ttl: server.default_ttl }, { apply: false });
        });
        created.push(hint.nameserver);
      }
      audit(req, 'dns.glue.create', { target: 'nameservers', details: { created } });
      return { ok: true, created, glue: glueHints(localeOf(req)) };
    });

    app.get(`${A}/secondary`, async (req) => {
      requireRole(req, 'super_admin');
      return secondaryPayload();
    });

    app.put(`${A}/secondary`, async (req) => {
      requireRole(req, 'super_admin');
      const body = parse(
        z.object({
          allow_transfer: z.array(z.string().trim().max(64)).max(30).optional(),
          also_notify: z.array(z.string().trim().max(64)).max(30).optional(),
          include_nameserver_ips: z.boolean().optional(),
        }),
        req.body,
        req,
      );
      const old = dnsSettings();
      const next: DnsSettings = {
        ...old,
        allow_transfer: body.allow_transfer ? parseIpList('Allow-transfer', body.allow_transfer, zIpOrCidr) : old.allow_transfer,
        also_notify: body.also_notify ? parseIpList('Also-notify', body.also_notify, zIp) : old.also_notify,
        include_nameserver_ips: body.include_nameserver_ips ?? old.include_nameserver_ips,
      };
      setSetting('dns', next);
      let warnings: string[] = [];
      try {
        warnings = (await applyZonesConf(localeOf(req))).warnings;
      } catch (err) {
        setSetting('dns', old);
        throw err;
      }
      audit(req, 'dns.secondary.update', { target: 'secondary', details: { allow_transfer: next.allow_transfer, also_notify: next.also_notify } });
      return { ...secondaryPayload(), warnings };
    });

    app.get(`${A}/secondary/config`, async (req, reply) => {
      requireRole(req, 'super_admin');
      const s = getSetting<ServerSettings>('server');
      const zones = all<{ name: string }>('SELECT name FROM dns_zones ORDER BY name');
      const content =
        `// Secondary DNS for the zones of ${s.hostname} — generated by Krevia Panel\n` +
        zones.map((z) => `zone "${z.name}" {\n\ttype secondary;\n\tfile "/var/cache/bind/db.${z.name}";\n\tprimaries { ${s.ip_address}; };\n};\n`).join('');
      if ((req.query as any)?.format === 'text') {
        reply.header('content-type', 'text/plain; charset=utf-8');
        return content;
      }
      return { zones: zones.length, primary_ip: s.ip_address, content };
    });

    app.post(`${A}/rebuild`, async (req, reply) => {
      const user = requireRole(req, 'super_admin');
      const id = enqueue('dns.rebuild', {}, { title: 'Bangun ulang semua zona DNS', userId: user.id });
      audit(req, 'dns.rebuild', { target: 'all-zones' });
      reply.code(202);
      return { job: { id, type: 'dns.rebuild' } };
    });
  },

  hooks: {
    // core deletes the zones of removed domains/accounts; drop the journals and DNSSEC keys BIND left behind
    'domain.deleted': async () => {
      await cleanupOrphanZoneFiles();
    },
    'account.deleted': async () => {
      await cleanupOrphanZoneFiles();
    },
  },

  jobs: {
    'dns.rebuild': async (ctx) => {
      ctx.progress(1, 'Memulai');
      const out = await rebuildAll(ctx.progress, ctx.log, dnsSettings().previous_ns ?? []);
      const ok = out.failed.length === 0;
      patchSetting<DnsSettings>('dns', ok ? { rebuild_pending: false, previous_ns: [] } : { rebuild_pending: true });
      return out;
    },
  },

  timers: [
    {
      // self-heal: if named.conf.krevia drifted from the database (manual edit, restored backup) rewrite it
      name: 'zones-conf-drift',
      everyMs: 6 * 3600_000,
      run: async () => {
        try {
          await applyZonesConf();
          await cleanupOrphanZoneFiles();
        } catch (err) {
          console.warn('[dns] zones-conf-drift:', (err as Error).message);
        }
      },
    },
  ],

  async seed(ctx) {
    const { seedDns } = await import('./seed.ts');
    await seedDns(ctx);
  },
});

// ---------------------------------------------------------------------------------------------
// Local helpers needing module scope
// ---------------------------------------------------------------------------------------------

function bumpedSerial(current: number) {
  const d = new Date();
  const base = Number(`${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}00`);
  return !current || current < base ? base + 1 : current + 1;
}

async function runLookup(req: FastifyRequest) {
  const user = requireUser(req);
  const q = parse(resolverQuery, req.query, req);
  if (throttled(`lookup:${user.id}`, 60, 60_000)) throw httpError.tooMany({ id: 'Terlalu banyak pencarian DNS. Coba lagi dalam semenit.', en: 'Too many DNS lookups. Try again in a minute.' });
  const wanted = q.type === 'ALL' ? [...LOOKUP_TYPES].filter((t) => t !== 'SRV' && t !== 'PTR') : q.type.split(',').map((t) => t.trim()).filter(Boolean);
  const bad = wanted.filter((t) => !(LOOKUP_TYPES as readonly string[]).includes(t));
  if (bad.length || !wanted.length) {
    throw badRequest({ id: `Tipe lookup tidak didukung: ${bad.join(', ') || '-'}. Pilihan: ${LOOKUP_TYPES.join(', ')}, ALL.`, en: `Unsupported lookup type: ${bad.join(', ') || '-'}. Options: ${LOOKUP_TYPES.join(', ')}, ALL.` });
  }
  const locale = localeOf(req);
  const results = await Promise.all(wanted.map((t) => lookup(q.name, t as LookupType, { resolver: q.resolver, staff: isStaff(user), locale })));
  return { name: results[0].name, resolver: q.resolver, results };
}

function templatePayload(req: FastifyRequest) {
  const t = currentTemplate();
  const s = getSetting<ServerSettings>('server');
  const descriptions: Record<string, { id: string; en: string }> = {
    domain: { id: 'Nama domain zona, mis. contoh.com', en: 'The zone domain, e.g. example.com' },
    ip: { id: 'Alamat IP akun hosting', en: 'The hosting account IP address' },
    ipv6: { id: 'Alamat IPv6 server (baris dilewati bila kosong)', en: 'The server IPv6 address (line skipped when empty)' },
    ns1: { id: 'Nameserver utama (pengaturan server)', en: 'Primary nameserver (server settings)' },
    ns2: { id: 'Nameserver kedua (pengaturan server)', en: 'Secondary nameserver (server settings)' },
    hostname: { id: 'Hostname server', en: 'Server hostname' },
    mail: { id: 'Server email domain: mail.<domain>', en: 'The domain mail host: mail.<domain>' },
  };
  const locale = localeOf(req);
  return {
    is_default: t.is_default,
    records: t.records.map((r) => ({ ...r, ttl: r.ttl ?? null, priority: r.priority ?? null, locked: r.locked !== false })),
    placeholders: PLACEHOLDERS.map((p) => ({ key: `{${p}}`, description: pickMsg(descriptions[p], locale) })),
    types: EDITABLE_TYPES,
    preview: expandTemplate(t.records, 'contoh.com', s.ip_address),
  };
}

function settingsPayload(locale: Locale) {
  const s = getSetting<ServerSettings>('server');
  const d = dnsSettings();
  return {
    default_ttl: s.default_ttl,
    ns1: s.ns1,
    ns2: s.ns2,
    ns1_ip: s.ns1_ip,
    ns2_ip: s.ns2_ip,
    server_ip: s.ip_address,
    hostname: s.hostname,
    max_records_per_zone: d.max_records_per_zone,
    ddns_max_per_account: d.ddns_max_per_account,
    ddns_ttl: d.ddns_ttl,
    rebuild_pending: d.rebuild_pending,
    glue: glueHints(locale),
    defaults: { max_records_per_zone: DNS_DEFAULTS.max_records_per_zone, ddns_max_per_account: DNS_DEFAULTS.ddns_max_per_account, ddns_ttl: DNS_DEFAULTS.ddns_ttl },
  };
}

function secondaryPayload() {
  const d = dnsSettings();
  const s = getSetting<ServerSettings>('server');
  return {
    allow_transfer: d.allow_transfer,
    also_notify: d.also_notify,
    include_nameserver_ips: d.include_nameserver_ips,
    effective: effectiveSecondary(),
    nameserver_ips: [s.ns1_ip, s.ns2_ip].filter((ip) => ip && ip !== s.ip_address),
    server_ip: s.ip_address,
    zones: scalar('SELECT COUNT(*) FROM dns_zones'),
  };
}
