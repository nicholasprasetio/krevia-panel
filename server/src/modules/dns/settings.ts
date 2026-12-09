/**
 * DNS module settings: the admin-editable zone template, secondary DNS lists and limits.
 * Stored in the panel settings table under the key `dns`. Nameserver names / IPs and the default TTL
 * stay in the core `server` setting (they are shared with the rest of the panel).
 */
import { isIP } from 'node:net';
import { badRequest, HttpError } from '../../core/http.ts';
import { getSetting, registerSettingDefaults, type ServerSettings } from '../../core/settings.ts';
import { validateRecord, type RecordInput } from '../../core/dns.ts';

/** Record types customers and admins can manage through the panel. */
export const EDITABLE_TYPES = ['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'SRV', 'CAA', 'NS'] as const;
export type EditableType = (typeof EDITABLE_TYPES)[number];

export const PLACEHOLDERS = ['domain', 'ip', 'ipv6', 'ns1', 'ns2', 'hostname', 'mail'] as const;

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/**
 * core validateRecord + a guard against control characters (newline, NUL, ...). A newline inside TXT/CAA
 * content would end the quoted string in the rendered zone file and let a customer inject arbitrary
 * records (e.g. apex NS) or `$INCLUDE` directives. Every record the dns module writes goes through here.
 */
export function safeValidateRecord(zone: string, rec: RecordInput): RecordInput {
  for (const v of [rec.name, rec.content]) {
    if (typeof v === 'string' && CONTROL_CHARS.test(v)) {
      throw badRequest({
        id: 'Nama atau isi record tidak boleh mengandung baris baru, tab, atau karakter kontrol lainnya.',
        en: 'Record names and values cannot contain line breaks, tabs or other control characters.',
      });
    }
  }
  return validateRecord(zone, rec);
}

export interface TemplateRecord {
  name: string;
  type: EditableType;
  content: string;
  ttl?: number | null;
  priority?: number | null;
  /** true (default): managed_by = 'system', read-only for customers. false: customers may edit it. */
  locked?: boolean;
}

export interface DnsSettings {
  /** null = use the built-in default records of core/dns.ts */
  template: TemplateRecord[] | null;
  max_records_per_zone: number;
  ddns_max_per_account: number;
  ddns_ttl: number;
  /** extra IPs/CIDRs allowed to AXFR our zones (secondary DNS servers) */
  allow_transfer: string[];
  /** extra IPs to send NOTIFY to */
  also_notify: string[];
  /** also allow transfers / notify to ns1_ip + ns2_ip of the server settings (when they differ from this server) */
  include_nameserver_ips: boolean;
  /** nameservers / default TTL changed: existing zone files still carry the old values until a rebuild */
  rebuild_pending: boolean;
  /** nameserver hostnames replaced in the server settings; the rebuild swaps them for ns1/ns2 in apex NS records */
  previous_ns: string[];
}

export const DNS_DEFAULTS: DnsSettings = {
  template: null,
  max_records_per_zone: 1000,
  ddns_max_per_account: 10,
  ddns_ttl: 60,
  allow_transfer: [],
  also_notify: [],
  include_nameserver_ips: true,
  rebuild_pending: false,
  previous_ns: [],
};
registerSettingDefaults<DnsSettings>('dns', DNS_DEFAULTS);

export function dnsSettings(): DnsSettings {
  return { ...DNS_DEFAULTS, ...getSetting<DnsSettings>('dns') };
}

/** The template shown when no custom template was saved: the same records core/dns.ts creates. */
export function builtinTemplate(): TemplateRecord[] {
  return [
    { name: '@', type: 'NS', content: '{ns1}', ttl: 86400 },
    { name: '@', type: 'NS', content: '{ns2}', ttl: 86400 },
    { name: '@', type: 'A', content: '{ip}' },
    { name: '@', type: 'AAAA', content: '{ipv6}' },
    { name: 'www', type: 'CNAME', content: '{domain}' },
    { name: 'mail', type: 'A', content: '{ip}' },
    { name: 'ftp', type: 'CNAME', content: '{domain}' },
    { name: 'webmail', type: 'CNAME', content: '{domain}' },
    { name: '@', type: 'MX', content: '{mail}', priority: 10 },
    { name: '@', type: 'TXT', content: 'v=spf1 a mx ip4:{ip} ~all' },
    { name: '_dmarc', type: 'TXT', content: 'v=DMARC1; p=none; rua=mailto:postmaster@{domain}' },
    { name: '@', type: 'CAA', content: '0 issue "letsencrypt.org"' },
  ];
}

export function currentTemplate(): { records: TemplateRecord[]; is_default: boolean } {
  const t = dnsSettings().template;
  return t?.length ? { records: t, is_default: false } : { records: builtinTemplate(), is_default: true };
}

export interface TemplateVars {
  domain: string;
  ip: string;
  ipv6: string;
  ns1: string;
  ns2: string;
  hostname: string;
  mail: string;
}

export function templateVars(domain: string, ip: string): TemplateVars {
  const s = getSetting<ServerSettings>('server');
  const isV6 = isIP(ip) === 6;
  return {
    domain,
    ip,
    // when the account itself is IPv6-only the "extra IPv6" slot is that address
    ipv6: isV6 ? ip : s.ipv6_address || '',
    ns1: s.ns1,
    ns2: s.ns2,
    hostname: s.hostname,
    mail: `mail.${domain}`,
  };
}

const PLACEHOLDER_RE = /\{([a-z0-9_]+)\}/gi;

/** Unknown `{placeholders}` used by a template string. */
export function unknownPlaceholders(text: string): string[] {
  const bad: string[] = [];
  for (const m of text.matchAll(PLACEHOLDER_RE)) {
    if (!(PLACEHOLDERS as readonly string[]).includes(m[1].toLowerCase())) bad.push(m[0]);
  }
  return bad;
}

function substitute(text: string, vars: TemplateVars): { value: string; missing: boolean } {
  let missing = false;
  // SPF written for the usual IPv4 case adapts itself when the account IP is IPv6
  let src = text;
  if (isIP(vars.ip) === 6) src = src.replace(/ip4:\{ip\}/gi, 'ip6:{ip}');
  const value = src.replace(PLACEHOLDER_RE, (_m, key: string) => {
    const v = vars[key.toLowerCase() as keyof TemplateVars] ?? '';
    if (v === '') missing = true;
    return v;
  });
  return { value, missing };
}

/** Expand template records for a zone. Records that reference an empty placeholder (e.g. {ipv6}) are skipped. */
export function expandTemplate(records: TemplateRecord[], domain: string, ip: string): RecordInput[] {
  const s = getSetting<ServerSettings>('server');
  const vars = templateVars(domain, ip);
  const out: RecordInput[] = [];
  for (const r of records) {
    const name = substitute(r.name, vars);
    const content = substitute(r.content, vars);
    if (name.missing || content.missing) continue;
    let type: string = r.type;
    if (type === 'A' && isIP(content.value) === 6) type = 'AAAA';
    else if (type === 'AAAA' && isIP(content.value) === 4) continue;
    out.push({
      name: name.value,
      type,
      content: content.value,
      ttl: r.ttl ?? s.default_ttl ?? 14400,
      priority: r.priority ?? null,
      managed_by: r.locked === false ? null : 'system',
    });
  }
  return out;
}

/** Contract name from FEATURES.md: the template currently used for new zones (admin template or built-in default). */
export function getDnsTemplate(): { records: TemplateRecord[]; is_default: boolean } {
  return currentTemplate();
}

/** Provider registered with core/dns.ts: null = "no custom template, use the built-in records". */
export function templateProvider(zone: string, ip: string): RecordInput[] | null {
  const t = dnsSettings().template;
  if (!t?.length) return null;
  return expandTemplate(t, zone, ip);
}

/**
 * Validate a template before saving: placeholders, record syntax (against a sample domain) and that the
 * zone keeps at least one apex NS record. Throws a 400 whose message names the offending line.
 */
export function validateTemplate(records: TemplateRecord[]): TemplateRecord[] {
  if (!records.length) throw badRequest({ id: 'Template tidak boleh kosong.', en: 'The template cannot be empty.' });
  if (records.length > 100) throw badRequest({ id: 'Template maksimal 100 record.', en: 'A template can hold at most 100 records.' });
  const sample = expandTemplateStrict(records);
  if (!sample.some((r) => r.name === '@' && r.type === 'NS')) {
    throw badRequest({
      id: 'Template wajib memiliki minimal satu record NS di root domain (@), misalnya {ns1}.',
      en: 'The template must contain at least one NS record at the zone root (@), for example {ns1}.',
    });
  }
  return records.map((r) => ({
    name: r.name.trim(),
    type: r.type,
    content: r.content.trim(),
    ttl: r.ttl ?? null,
    priority: r.priority ?? null,
    locked: r.locked !== false,
  }));
}

function expandTemplateStrict(records: TemplateRecord[]): RecordInput[] {
  const sampleDomain = 'example.com';
  const out: RecordInput[] = [];
  const seen = new Set<string>();
  records.forEach((r, i) => {
    const line = i + 1;
    const bad = [...unknownPlaceholders(r.name), ...unknownPlaceholders(r.content)];
    if (bad.length) {
      throw badRequest({
        id: `Baris ${line}: placeholder ${bad.join(', ')} tidak dikenal. Yang tersedia: ${PLACEHOLDERS.map((p) => `{${p}}`).join(' ')}.`,
        en: `Line ${line}: unknown placeholder ${bad.join(', ')}. Available: ${PLACEHOLDERS.map((p) => `{${p}}`).join(' ')}.`,
      });
    }
    // check with fully populated sample values so that {ipv6} lines are validated too
    const vars: TemplateVars = { ...templateVars(sampleDomain, '192.0.2.10'), ipv6: '2001:db8::10' };
    const name = substitute(r.name, vars).value;
    const content = substitute(r.content, vars).value;
    try {
      const v = safeValidateRecord(sampleDomain, { name, type: r.type, content, ttl: r.ttl ?? undefined, priority: r.priority ?? null });
      const key = `${v.name}|${v.type}|${v.content}|${v.priority ?? ''}`;
      if (seen.has(key)) {
        throw badRequest({ id: 'Record ini sama persis dengan baris sebelumnya.', en: 'This record duplicates an earlier line.' }); // wrapped with the line number below
      }
      seen.add(key);
      out.push(v);
    } catch (err) {
      if (err instanceof HttpError) {
        const m = typeof err.msg === 'string' ? { id: err.msg, en: err.msg } : err.msg;
        throw badRequest({ id: `Baris ${line} (${r.type} ${r.name}): ${m.id}`, en: `Line ${line} (${r.type} ${r.name}): ${m.en}` });
      }
      throw err;
    }
  });
  // CNAME may not share its name with other records
  for (const c of out.filter((r) => r.type === 'CNAME')) {
    if (out.some((r) => r.name === c.name && r.type !== 'CNAME')) {
      throw badRequest({ id: `Nama "${c.name}" dipakai CNAME sekaligus record lain.`, en: `"${c.name}" is used by a CNAME and by another record type.` });
    }
  }
  return out;
}

export interface SecondaryLists {
  allow_transfer: string[];
  also_notify: string[];
}

/** Effective transfer / notify lists written to named.conf.krevia. */
export function effectiveSecondary(): SecondaryLists {
  const d = dnsSettings();
  const s = getSetting<ServerSettings>('server');
  const base = d.include_nameserver_ips ? [s.ns1_ip, s.ns2_ip].filter((ip) => ip && ip !== s.ip_address) : [];
  const dedupe = (a: string[]) => [...new Set(a.filter(Boolean))];
  const allow_transfer = dedupe([...base, ...d.allow_transfer]);
  const also_notify = dedupe([...base, ...d.also_notify.length ? d.also_notify : d.allow_transfer.filter((x) => isIP(x) !== 0)]);
  // also-notify takes plain IPs only (no CIDR)
  return { allow_transfer, also_notify: also_notify.filter((x) => isIP(x) !== 0) };
}
