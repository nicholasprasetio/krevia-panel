/** Email deliverability: SPF / DMARC builders, DKIM lifecycle, DNS publishing, status checks and "repair". */
import { isIP } from 'node:net';
import { Resolver } from 'node:dns/promises';
import { z } from 'zod';
import { all, get, json, run } from '../../core/db.ts';
import { deleteRecord, getZoneByName, relativeName, removeManagedRecords, upsertManagedRecord, zoneForHost } from '../../core/dns.ts';
import { httpError, type Msg } from '../../core/http.ts';
import { getSetting } from '../../core/settings.ts';
import type { ServerSettings } from '../../core/settings.ts';
import { sys } from '../../core/system.ts';
import type { AccountRow, DomainRow } from '../../core/types.ts';
import { addDays, sqlDate } from '../../core/util.ts';
import { normalizeDomain, zEmail } from '../../core/validators.ts';
import { MANAGED_BY, mailopsSettings } from './common.ts';
import { activeKey, createKey, deleteKey, dkimHost, keysOf, setStatus, SELECTOR_RE, type DkimRow } from './dkim.ts';
import { rebuildRspamd } from './rspamd.ts';

export type Level = 'error' | 'warning' | 'info';
export interface Issue { level: Level; message: Msg }
export type CheckStatus = 'ok' | 'warning' | 'error' | 'missing' | 'external';

const issue = (level: Level, id: string, en: string): Issue => ({ level, message: { id, en } });
const statusOf = (issues: Issue[]): CheckStatus => (issues.some((i) => i.level === 'error') ? 'error' : issues.some((i) => i.level === 'warning') ? 'warning' : 'ok');
const RANK: Record<CheckStatus, number> = { ok: 0, external: 0, warning: 1, missing: 2, error: 3 };

// ---------------------------------------------------------------------------------------------
// Builders
// ---------------------------------------------------------------------------------------------

const isV4 = (v: string) => {
  const [ip, cidr] = v.split('/');
  return isIP(ip) === 4 && (cidr === undefined || (/^\d+$/.test(cidr) && Number(cidr) <= 32));
};
const isV6 = (v: string) => {
  const [ip, cidr] = v.split('/');
  return isIP(ip) === 6 && (cidr === undefined || (/^\d+$/.test(cidr) && Number(cidr) <= 128));
};

const SPF_HOST_RE = /^(?:[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?\.)+[a-z][a-z0-9-]{1,62}$/;
export const zSpfConfig = z.object({
  a: z.boolean().default(true),
  mx: z.boolean().default(true),
  include_server_ip: z.boolean().default(true),
  includes: z.array(z.string().trim().toLowerCase().transform((v, ctx) => {
    // SPF include targets are DNS names, many of which start with "_" (e.g. _spf.google.com)
    const d = /^[\x00-\x7f]*$/.test(v) ? (SPF_HOST_RE.test(v) && v.length <= 253 ? v : null) : normalizeDomain(v);
    if (!d) { ctx.addIssue({ code: 'custom', message: 'Nama domain include tidak valid. / Invalid include domain.' }); return z.NEVER; }
    return d;
  })).max(10).default([]),
  ip4: z.array(z.string().trim().refine(isV4, { message: 'Alamat IPv4 tidak valid. / Invalid IPv4 address.' })).max(20).default([]),
  ip6: z.array(z.string().trim().toLowerCase().refine(isV6, { message: 'Alamat IPv6 tidak valid. / Invalid IPv6 address.' })).max(20).default([]),
  policy: z.enum(['fail', 'softfail', 'neutral']).default('softfail'),
});
export type SpfConfig = z.infer<typeof zSpfConfig>;

const zRua = z.array(zEmail).max(5);
export const zDmarcConfig = z.object({
  policy: z.enum(['none', 'quarantine', 'reject']).default('none'),
  subdomain_policy: z.enum(['none', 'quarantine', 'reject']).nullable().default(null),
  pct: z.coerce.number().int().min(1).max(100).default(100),
  rua: zRua.default([]),
  ruf: zRua.default([]),
  adkim: z.enum(['r', 's']).default('r'),
  aspf: z.enum(['r', 's']).default('r'),
});
export type DmarcConfig = z.infer<typeof zDmarcConfig>;

export const serverIps = () => {
  const s = getSetting<ServerSettings>('server');
  return { hostname: s.hostname, ip4: isIP(s.ip_address) === 4 ? s.ip_address : '', ip6: isIP(s.ipv6_address) === 6 ? s.ipv6_address : '' };
};

export function buildSpf(cfg: SpfConfig): string {
  const ips = serverIps();
  const terms = ['v=spf1'];
  let lookups = 0;
  if (cfg.a) { terms.push('a'); lookups++; }
  if (cfg.mx) { terms.push('mx'); lookups++; }
  const v4 = [...new Set([...(cfg.include_server_ip && ips.ip4 ? [ips.ip4] : []), ...cfg.ip4])];
  const v6 = [...new Set([...(cfg.include_server_ip && ips.ip6 ? [ips.ip6] : []), ...cfg.ip6])];
  for (const i of v4) terms.push(`ip4:${i}`);
  for (const i of v6) terms.push(`ip6:${i}`);
  for (const d of [...new Set(cfg.includes)]) { terms.push(`include:${d}`); lookups++; }
  if (lookups > 10) {
    throw httpError.badRequest({ id: 'SPF terlalu banyak pencarian DNS (maksimal 10). Kurangi jumlah include.', en: 'SPF would need more than 10 DNS lookups. Remove some includes.' });
  }
  terms.push(cfg.policy === 'fail' ? '-all' : cfg.policy === 'neutral' ? '?all' : '~all');
  const value = terms.join(' ');
  if (value.length > 450) throw httpError.badRequest({ id: 'Rekaman SPF terlalu panjang. Kurangi daftar IP atau include.', en: 'The SPF record is too long. Reduce the IP list or includes.' });
  return value;
}

export const defaultSpf = (): SpfConfig => zSpfConfig.parse({});
export const defaultDmarc = (domain: string): DmarcConfig => zDmarcConfig.parse({ rua: [`postmaster@${domain}`] });

export function buildDmarc(cfg: DmarcConfig): string {
  const parts = ['v=DMARC1', `p=${cfg.policy}`];
  if (cfg.subdomain_policy) parts.push(`sp=${cfg.subdomain_policy}`);
  if (cfg.pct !== 100) parts.push(`pct=${cfg.pct}`);
  if (cfg.rua.length) parts.push(`rua=${cfg.rua.map((r) => `mailto:${r}`).join(',')}`);
  if (cfg.ruf.length) parts.push(`ruf=${cfg.ruf.map((r) => `mailto:${r}`).join(',')}`);
  if (cfg.adkim === 's') parts.push('adkim=s');
  if (cfg.aspf === 's') parts.push('aspf=s');
  return parts.join('; ');
}

// ---------------------------------------------------------------------------------------------
// DNS access (the panel's own zone first; real DNS lookups only in linux mode)
// ---------------------------------------------------------------------------------------------

export interface ZoneRef { name: string; local: boolean }
export function zoneRef(host: string): ZoneRef | null {
  const z = zoneForHost(host);
  return z ? { name: z.name, local: true } : null;
}

/** TXT values served by the panel's zone for `host`; null when the domain has no zone in this panel. */
export function localTxt(host: string): string[] | null {
  const z = zoneForHost(host);
  if (!z) return null;
  const rel = relativeName(host, z.name);
  return all<{ content: string }>("SELECT content FROM dns_records WHERE zone_id = ? AND name = ? AND type = 'TXT' ORDER BY id", z.id, rel).map((r) => r.content);
}

/** Live TXT lookup through the system resolver (linux mode only). null = lookup not possible. */
export async function liveTxt(host: string): Promise<string[] | null> {
  if (sys.isSim) return null;
  const r = new Resolver({ timeout: 3000, tries: 1 });
  try {
    return (await r.resolveTxt(host)).map((chunks) => chunks.join(''));
  } catch (e) {
    const code = (e as { code?: string }).code;
    return code === 'ENOTFOUND' || code === 'ENODATA' ? [] : null;
  }
}

async function txtFor(host: string, live: boolean): Promise<{ values: string[] | null; source: 'panel' | 'dns' | 'none' }> {
  if (live && !sys.isSim) {
    const v = await liveTxt(host);
    if (v) return { values: v, source: 'dns' };
  }
  const v = localTxt(host);
  return { values: v, source: v === null ? 'none' : 'panel' };
}

// ---------------------------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------------------------

export interface SpfAnalysis { lookups: number; all: string | null; mechanisms: string[] }
export function analyzeSpf(value: string): SpfAnalysis {
  const terms = value.trim().split(/\s+/).slice(1);
  let all_: string | null = null;
  const mechanisms: string[] = [];
  let lookups = 0;
  for (const t of terms) {
    const bare = t.replace(/^[+\-~?]/, '').toLowerCase();
    if (bare === 'all') { all_ = t; continue; }
    mechanisms.push(t.toLowerCase());
    if (/^(a|mx|ptr)(:|\/|$)/.test(bare) || /^(include|exists|redirect)[:=]/.test(bare)) lookups++;
  }
  return { lookups, all: all_, mechanisms };
}

export function checkSpf(values: string[] | null): { status: CheckStatus; issues: Issue[]; current: string[] } {
  if (values === null) return { status: 'external', issues: [issue('info', 'DNS domain ini tidak dikelola panel ini; periksa di penyedia DNS Anda.', 'This domain’s DNS is not hosted in this panel; check it at your DNS provider.')], current: [] };
  const spf = values.filter((v) => /^v=spf1(\s|$)/i.test(v.trim()));
  if (!spf.length) return { status: 'missing', issues: [issue('error', 'Rekaman SPF belum ada. Email Anda lebih mudah masuk spam.', 'No SPF record found. Your mail is more likely to land in spam.')], current: [] };
  const issues: Issue[] = [];
  if (spf.length > 1) issues.push(issue('error', 'Ada lebih dari satu rekaman SPF. Hanya satu yang diperbolehkan; gabungkan atau gunakan tombol Perbaiki.', 'More than one SPF record exists. Only one is allowed; merge them or use Repair.'));
  const a = analyzeSpf(spf[0]);
  const ips = serverIps();
  if (a.all === '+all' || a.all === 'all') issues.push(issue('error', 'SPF berakhir dengan +all sehingga siapa pun boleh mengirim atas nama domain Anda.', 'SPF ends with +all, which lets anyone send as your domain.'));
  else if (a.all === null) issues.push(issue('warning', 'SPF tidak diakhiri mekanisme "all" sehingga tidak tegas.', 'SPF has no terminating "all" mechanism.'));
  else if (a.all === '?all') issues.push(issue('warning', 'SPF berakhir dengan ?all (netral) yang tidak memberi perlindungan. Gunakan ~all atau -all.', 'SPF ends with ?all (neutral), which gives no protection. Use ~all or -all.'));
  if (a.lookups > 10) issues.push(issue('error', `SPF memerlukan ${a.lookups} pencarian DNS (maksimal 10).`, `SPF needs ${a.lookups} DNS lookups (max 10).`));
  const covers = a.mechanisms.some((m) => m === 'a' || m === 'mx' || m.startsWith('include:') || m.startsWith('redirect=') || (ips.ip4 && m.replace(/^[+]/, '').startsWith(`ip4:${ips.ip4}`)) || (ips.ip6 && m.includes(`ip6:${ips.ip6}`)));
  if (!covers) issues.push(issue('warning', `Alamat IP server (${ips.ip4 || ips.ip6}) belum diizinkan di SPF.`, `The server IP (${ips.ip4 || ips.ip6}) is not authorised in SPF.`));
  return { status: statusOf(issues), issues, current: spf };
}

export function parseTags(value: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of value.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim().toLowerCase()] = part.slice(i + 1).trim();
  }
  return out;
}

export function checkDmarc(values: string[] | null): { status: CheckStatus; issues: Issue[]; current: string[] } {
  if (values === null) return { status: 'external', issues: [issue('info', 'DNS domain ini tidak dikelola panel ini; periksa di penyedia DNS Anda.', 'This domain’s DNS is not hosted in this panel; check it at your DNS provider.')], current: [] };
  const rec = values.filter((v) => /^v=DMARC1\s*;?/i.test(v.trim()));
  if (!rec.length) return { status: 'missing', issues: [issue('error', 'Rekaman DMARC belum ada.', 'No DMARC record found.')], current: [] };
  const issues: Issue[] = [];
  if (rec.length > 1) issues.push(issue('error', 'Ada lebih dari satu rekaman DMARC.', 'More than one DMARC record exists.'));
  const tags = parseTags(rec[0]);
  if (!['none', 'quarantine', 'reject'].includes((tags.p ?? '').toLowerCase())) issues.push(issue('error', 'Kebijakan DMARC (p=) tidak valid.', 'The DMARC policy (p=) is invalid.'));
  else if (tags.p.toLowerCase() === 'none') issues.push(issue('warning', 'Kebijakan DMARC masih "none" (hanya memantau). Setelah laporan aman, naikkan ke quarantine atau reject.', 'DMARC policy is still "none" (monitor only). Move to quarantine or reject once reports look clean.'));
  if (!tags.rua) issues.push(issue('info', 'Belum ada alamat laporan (rua) sehingga Anda tidak menerima laporan DMARC.', 'No report address (rua) is set, so you will not receive DMARC reports.'));
  return { status: statusOf(issues), issues, current: rec };
}

export function checkDkim(domain: string, key: DkimRow | undefined, values: string[] | null): { status: CheckStatus; issues: Issue[]; current: string[] } {
  if (!key) return { status: 'missing', issues: [issue('error', 'DKIM belum diaktifkan untuk domain ini.', 'DKIM is not enabled for this domain.')], current: [] };
  if (values === null) return { status: 'external', issues: [issue('info', 'DNS domain ini tidak dikelola panel ini; tambahkan rekaman DKIM di penyedia DNS Anda.', 'This domain’s DNS is not hosted in this panel; add the DKIM record at your DNS provider.')], current: [] };
  const recs = values.filter((v) => /^v=DKIM1/i.test(v.trim()));
  if (!recs.length) return { status: 'missing', issues: [issue('error', `Rekaman DKIM ${key.selector}._domainkey belum dipublikasikan di DNS.`, `The DKIM record ${key.selector}._domainkey is not published in DNS.`)], current: [] };
  const p = (v: string) => (parseTags(v).p ?? '').replace(/\s+/g, '');
  if (!recs.some((r) => p(r) === key.public_key)) return { status: 'error', issues: [issue('error', 'Kunci DKIM di DNS tidak sama dengan kunci di server. Gunakan tombol Perbaiki.', 'The DKIM key in DNS does not match the key on the server. Use Repair.')], current: recs };
  return { status: 'ok', issues: [], current: recs };
}

export interface DomainReport {
  domain_id: number;
  domain: string;
  account_id: number;
  zone: { name: string | null; local: boolean };
  live: boolean;
  mail_server: { hostname: string; ip: string };
  dkim: ReturnType<typeof checkDkim> & { selector: string | null; bits: number | null; published: boolean; host: string | null; value: string | null; keys: Pick<DkimRow, 'selector' | 'status' | 'bits' | 'created_at' | 'retire_after'>[] };
  spf: ReturnType<typeof checkSpf> & { config: SpfConfig; expected: string };
  dmarc: ReturnType<typeof checkDmarc> & { config: DmarcConfig; expected: string };
  overall: CheckStatus;
  records: { purpose: 'dkim' | 'spf' | 'dmarc'; host: string; type: 'TXT'; value: string }[];
}

interface SettingsRow { domain_id: number; spf: string; dmarc: string; spf_value: string | null; dmarc_value: string | null }
const settingsRow = (domainId: number) => get<SettingsRow>('SELECT * FROM mailops_domain_settings WHERE domain_id = ?', domainId);

export function spfConfigOf(domainId: number): SpfConfig {
  return zSpfConfig.parse({ ...defaultSpf(), ...json<object>(settingsRow(domainId)?.spf, {}) });
}
export function dmarcConfigOf(domain: Pick<DomainRow, 'id' | 'name'>): DmarcConfig {
  const saved = json<object | null>(settingsRow(domain.id)?.dmarc, null);
  return zDmarcConfig.parse({ ...defaultDmarc(domain.name), ...(saved ?? {}) });
}

export async function reportFor(domain: DomainRow, opts: { live?: boolean } = {}): Promise<DomainReport> {
  const live = !!opts.live && !sys.isSim;
  const key = activeKey(domain.name);
  const zone = zoneRef(domain.name);
  const dkimName = key ? dkimHost(key.selector, domain.name) : null;
  const [dkimTxt, spfTxt, dmarcTxt] = await Promise.all([
    dkimName ? txtFor(dkimName, live) : Promise.resolve({ values: zone ? [] : null }),
    txtFor(domain.name, live),
    txtFor(`_dmarc.${domain.name}`, live),
  ]);
  const spfCfg = spfConfigOf(domain.id);
  const dmarcCfg = dmarcConfigOf(domain);
  const dkim = checkDkim(domain.name, key, dkimTxt.values);
  const spf = checkSpf(spfTxt.values);
  const dmarc = checkDmarc(dmarcTxt.values);
  const expectedSpf = buildSpf(spfCfg);
  const expectedDmarc = buildDmarc(dmarcCfg);
  const ips = serverIps();
  const records: DomainReport['records'] = [];
  if (key) records.push({ purpose: 'dkim', host: dkimHost(key.selector, domain.name), type: 'TXT', value: key.dns_value });
  records.push({ purpose: 'spf', host: domain.name, type: 'TXT', value: settingsRow(domain.id)?.spf_value ?? expectedSpf });
  records.push({ purpose: 'dmarc', host: `_dmarc.${domain.name}`, type: 'TXT', value: settingsRow(domain.id)?.dmarc_value ?? expectedDmarc });
  const overall = ([dkim.status, spf.status, dmarc.status] as CheckStatus[]).reduce((w, s) => (RANK[s] > RANK[w] ? s : w), 'ok' as CheckStatus);
  return {
    domain_id: domain.id,
    domain: domain.name,
    account_id: domain.account_id,
    zone: { name: zone?.name ?? null, local: !!zone },
    live,
    mail_server: { hostname: ips.hostname, ip: ips.ip4 || ips.ip6 },
    dkim: {
      ...dkim,
      selector: key?.selector ?? null,
      bits: key?.bits ?? null,
      published: dkim.status === 'ok',
      host: dkimName,
      value: key?.dns_value ?? null,
      keys: keysOf(domain.name).map((k) => ({ selector: k.selector, status: k.status, bits: k.bits, created_at: k.created_at, retire_after: k.retire_after })),
    },
    spf: { ...spf, config: spfCfg, expected: expectedSpf },
    dmarc: { ...dmarc, config: dmarcCfg, expected: expectedDmarc },
    overall,
    records,
  };
}

// ---------------------------------------------------------------------------------------------
// Publishing
// ---------------------------------------------------------------------------------------------

const TTL = 3600;

/** Remove TXT records at `host` whose content matches `re` and that mailops does not manage (e.g. the default SPF of a new zone). */
function removeForeign(host: string, re: RegExp) {
  const z = zoneForHost(host);
  if (!z) return;
  const rel = relativeName(host, z.name);
  const rows = all<{ id: number; content: string; managed_by: string | null }>("SELECT id, content, managed_by FROM dns_records WHERE zone_id = ? AND name = ? AND type = 'TXT'", z.id, rel);
  return Promise.all(rows.filter((r) => re.test(r.content.trim()) && r.managed_by !== MANAGED_BY).map((r) => deleteRecord(r.id, { apply: false })));
}

async function publishTxt(host: string, value: string, replace?: RegExp): Promise<boolean> {
  const z = zoneForHost(host);
  if (!z) return false;
  if (replace) await removeForeign(host, replace);
  await upsertManagedRecord(z.name, MANAGED_BY, { name: relativeName(host, z.name), type: 'TXT', content: value, ttl: TTL });
  return true;
}

async function unpublishTxt(host: string): Promise<void> {
  const z = zoneForHost(host);
  if (z) await removeManagedRecords(z.name, MANAGED_BY, { name: relativeName(host, z.name), type: 'TXT' });
}

export function saveSettings(domain: Pick<DomainRow, 'id' | 'name' | 'account_id'>, patch: { spf?: SpfConfig; spf_value?: string; dmarc?: DmarcConfig; dmarc_value?: string }) {
  const cur = settingsRow(domain.id);
  if (!cur) {
    run('INSERT INTO mailops_domain_settings (domain_id, account_id, domain) VALUES (?, ?, ?)', domain.id, domain.account_id, domain.name);
  }
  if (patch.spf) run('UPDATE mailops_domain_settings SET spf = ?, spf_value = ?, updated_at = ? WHERE domain_id = ?', JSON.stringify(patch.spf), patch.spf_value ?? null, sqlDate(), domain.id);
  if (patch.dmarc) run('UPDATE mailops_domain_settings SET dmarc = ?, dmarc_value = ?, updated_at = ? WHERE domain_id = ?', JSON.stringify(patch.dmarc), patch.dmarc_value ?? null, sqlDate(), domain.id);
}

export async function publishSpf(domain: DomainRow, cfg: SpfConfig): Promise<{ value: string; published: boolean }> {
  const value = buildSpf(cfg);
  saveSettings(domain, { spf: cfg, spf_value: value });
  return { value, published: await publishTxt(domain.name, value, /^v=spf1(\s|$)/i) };
}

export async function publishDmarc(domain: DomainRow, cfg: DmarcConfig): Promise<{ value: string; published: boolean }> {
  const value = buildDmarc(cfg);
  saveSettings(domain, { dmarc: cfg, dmarc_value: value });
  return { value, published: await publishTxt(`_dmarc.${domain.name}`, value, /^v=DMARC1/i) };
}

export async function publishDkim(key: DkimRow): Promise<boolean> {
  const ok = await publishTxt(dkimHost(key.selector, key.domain), key.dns_value);
  setStatus(key, key.status, { published: ok });
  return ok;
}

export async function unpublishDkim(key: DkimRow): Promise<void> {
  await unpublishTxt(dkimHost(key.selector, key.domain));
}

/** Create a DKIM key and make it the signing key. The previous key stays in DNS for the grace period. */
export async function enableDkim(
  account: Pick<AccountRow, 'id'>,
  domain: Pick<DomainRow, 'id' | 'name'>,
  opts: { selector?: string; bits?: number; rotate?: boolean } = {},
): Promise<{ key: DkimRow; published: boolean; previous: DkimRow | null }> {
  const previous = activeKey(domain.name) ?? null;
  if (previous && !opts.rotate) {
    throw httpError.conflict({ id: 'DKIM sudah aktif untuk domain ini. Gunakan rotasi kunci untuk menggantinya.', en: 'DKIM is already enabled for this domain. Use key rotation to replace it.' });
  }
  if (opts.selector && !SELECTOR_RE.test(opts.selector)) throw httpError.badRequest({ id: 'Selector hanya boleh huruf kecil, angka, dan tanda hubung.', en: 'The selector may only contain lowercase letters, digits and hyphens.' });
  const bits = opts.bits ?? mailopsSettings().dkim_bits;
  const key = await createKey(account.id, domain, { selector: opts.selector, bits, status: 'pending' });
  try {
    if (previous) setStatus(previous, 'retired', { retire_after: sqlDate(addDays(new Date(), mailopsSettings().dkim_grace_days)) });
    setStatus(key, 'active');
    await rebuildRspamd();
    const published = await publishDkim({ ...key, status: 'active' });
    return { key: get<DkimRow>('SELECT * FROM mailops_dkim_keys WHERE id = ?', key.id)!, published, previous };
  } catch (e) {
    if (previous) setStatus(previous, 'active', { retire_after: null });
    await unpublishDkim(key).catch(() => undefined);
    await deleteKey(key);
    await rebuildRspamd().catch(() => undefined);
    throw e;
  }
}

/** Remove DKIM completely for a domain (files, DNS, signing config). */
export async function disableDkim(domainName: string, opts: { dns?: boolean } = {}): Promise<number> {
  const keys = keysOf(domainName);
  for (const k of keys) {
    if (opts.dns !== false) await unpublishDkim(k).catch(() => undefined);
    await deleteKey(k);
  }
  if (keys.length) await rebuildRspamd();
  return keys.length;
}

/** Drop retired keys whose grace period has ended. */
export async function purgeRetiredKeys(): Promise<number> {
  const due = all<DkimRow>("SELECT * FROM mailops_dkim_keys WHERE status = 'retired' AND retire_after IS NOT NULL AND retire_after <= ?", sqlDate());
  for (const k of due) {
    await unpublishDkim(k).catch(() => undefined);
    await deleteKey(k);
  }
  if (due.length) await rebuildRspamd();
  return due.length;
}

export interface RepairResult { fixed: { item: 'dkim' | 'spf' | 'dmarc'; action: Msg }[]; report: DomainReport }

/** Fix everything that is missing or wrong (idempotent): DKIM key + record, one valid SPF, a DMARC record. */
export async function repairDomain(account: Pick<AccountRow, 'id'>, domain: DomainRow): Promise<RepairResult> {
  const fixed: RepairResult['fixed'] = [];
  const before = await reportFor(domain);
  let key = activeKey(domain.name);
  if (!key) {
    await enableDkim(account, domain);
    fixed.push({ item: 'dkim', action: { id: 'Kunci DKIM dibuat dan dipublikasikan.', en: 'DKIM key generated and published.' } });
  } else if (before.zone.local && before.dkim.status !== 'ok') {
    await publishDkim(key);
    fixed.push({ item: 'dkim', action: { id: 'Rekaman DKIM dipublikasikan ulang.', en: 'DKIM record republished.' } });
  }
  if (before.zone.local && (before.spf.status === 'missing' || before.spf.status === 'error' || before.spf.current.length > 1)) {
    await publishSpf(domain, spfConfigOf(domain.id));
    fixed.push({ item: 'spf', action: { id: 'Rekaman SPF diperbaiki (satu rekaman yang valid).', en: 'SPF record repaired (a single valid record).' } });
  }
  if (before.zone.local && (before.dmarc.status === 'missing' || before.dmarc.status === 'error')) {
    await publishDmarc(domain, dmarcConfigOf(domain));
    fixed.push({ item: 'dmarc', action: { id: 'Rekaman DMARC dipasang (mode pemantauan).', en: 'DMARC record installed (monitoring mode).' } });
  }
  return { fixed, report: await reportFor(domain) };
}

/** Called when a domain is added: DKIM key + SPF + DMARC (best effort, never blocks domain creation). */
export async function provisionDomain(account: Pick<AccountRow, 'id'>, domain: DomainRow): Promise<void> {
  if (!mailopsSettings().auto_dkim) return;
  if (!activeKey(domain.name)) await enableDkim(account, domain);
  if (getZoneByName(domain.name)) {
    const r = await reportFor(domain);
    if (r.spf.status === 'missing' || r.spf.status === 'error') await publishSpf(domain, spfConfigOf(domain.id));
    if (r.dmarc.status === 'missing') await publishDmarc(domain, dmarcConfigOf(domain));
  }
}
