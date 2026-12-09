/**
 * DNS lookups (tool + health checks). Linux mode asks public resolvers through node:dns.
 * Sim mode answers names of locally hosted zones straight from the panel database (so the demo is
 * consistent and works offline) and only touches the network for foreign names, falling back to a
 * clearly marked simulated answer when the network is unavailable.
 */
import dns from 'node:dns';
import { domainToASCII } from 'node:url';
import { isIP } from 'node:net';
import { all } from '../../core/db.ts';
import { relativeName, zoneForHost } from '../../core/dns.ts';
import { badRequest, pickMsg, type Locale, type Msg } from '../../core/http.ts';
import { getSetting, type ServerSettings } from '../../core/settings.ts';
import { sys } from '../../core/system.ts';
import type { RecordRow, ZoneRow } from '../../core/types.ts';
import { parentDsTags, publishedKeys } from './dnssec.ts';

export const LOOKUP_TYPES = ['A', 'AAAA', 'MX', 'TXT', 'NS', 'CNAME', 'SOA', 'CAA', 'SRV', 'PTR'] as const;
export type LookupType = (typeof LOOKUP_TYPES)[number];

export const RESOLVERS: Record<string, { label: string; servers: string[]; staffOnly?: boolean }> = {
  google: { label: 'Google (8.8.8.8)', servers: ['8.8.8.8', '8.8.4.4'] },
  cloudflare: { label: 'Cloudflare (1.1.1.1)', servers: ['1.1.1.1', '1.0.0.1'] },
  quad9: { label: 'Quad9 (9.9.9.9)', servers: ['9.9.9.9'] },
  local: { label: 'Server ini / BIND lokal (127.0.0.1)', servers: ['127.0.0.1'], staffOnly: true },
};

export interface LookupAnswer {
  /** human readable value */
  value: string;
  ttl: number | null;
  [field: string]: unknown;
}
export interface LookupResult {
  name: string;
  type: LookupType;
  resolver: string;
  status: 'ok' | 'nodata' | 'nxdomain' | 'error';
  answers: LookupAnswer[];
  /** true when the answer was computed from the panel database / is a stand-in because the network is unreachable */
  simulated: boolean;
  source: 'network' | 'local' | 'unavailable';
  took_ms: number;
  message: string | null;
}

/** Normalise a hostname typed by a user (underscore labels such as _dmarc allowed, no scheme/path). */
export function normalizeLookupName(input: string, type: LookupType): string {
  let v = input.trim().toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/[/?#].*$/, '').replace(/\.$/, '');
  if (type === 'PTR' && isIP(v)) v = reverseName(v);
  if (!v) throw badRequest({ id: 'Nama domain wajib diisi.', en: 'A domain name is required.' });
  const ascii = domainToASCII(v);
  if (!ascii || ascii.length > 253) throw badRequest({ id: 'Nama domain tidak valid.', en: 'Invalid domain name.' });
  if (!ascii.split('.').every((l) => /^(\*|[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?)$/.test(l))) {
    throw badRequest({ id: 'Nama domain tidak valid. Gunakan huruf, angka, minus dan titik.', en: 'Invalid domain name. Use letters, digits, dashes and dots.' });
  }
  return ascii;
}

function reverseName(ip: string): string {
  if (isIP(ip) === 4) return `${ip.split('.').reverse().join('.')}.in-addr.arpa`;
  const full = expandV6(ip).replace(/:/g, '');
  return `${full.split('').reverse().join('.')}.ip6.arpa`;
}

function expandV6(ip: string): string {
  const [head, tail = ''] = ip.split('::');
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const fill = ip.includes('::') ? Array(8 - h.length - t.length).fill('0') : [];
  return [...h, ...fill, ...t].map((x) => x.padStart(4, '0')).join(':');
}

// ---------------------------------------------------------------------------------------------
// Local (sim) answers from the panel database
// ---------------------------------------------------------------------------------------------

function localLookup(host: string, type: LookupType): Pick<LookupResult, 'status' | 'answers'> | null {
  const zone = zoneForHost(host);
  if (!zone) return null;
  const rel = relativeName(host, zone.name);
  const rows = all<RecordRow>('SELECT * FROM dns_records WHERE zone_id = ? ORDER BY id', zone.id);
  const exact = rows.filter((r) => r.name === rel);
  // wildcard: only when no record exists for the exact name
  let candidates = exact;
  if (!exact.length && rel !== '@') {
    const labels = rel.split('.');
    for (let i = 1; i <= labels.length; i++) {
      const wild = ['*', ...labels.slice(i)].join('.');
      const hit = rows.filter((r) => r.name === wild);
      if (hit.length) {
        candidates = hit;
        break;
      }
    }
  }
  const out: LookupAnswer[] = [];
  const fq = (c: string) => c.replace(/\.$/, '');
  const cname = candidates.find((r) => r.type === 'CNAME');
  if (type === 'SOA') {
    if (rel !== '@') return { status: exact.length ? 'nodata' : 'nxdomain', answers: [] };
    const s = getSetting<ServerSettings>('server');
    const rname = (zone.soa_email ?? `hostmaster.${zone.name}`).replace('@', '.');
    return {
      status: 'ok',
      answers: [{
        value: `${fq(s.ns1)} ${fq(rname)} ${zone.serial} ${zone.refresh} ${zone.retry} ${zone.expire} ${zone.minimum}`,
        ttl: zone.ttl, nsname: fq(s.ns1), hostmaster: fq(rname), serial: zone.serial, refresh: zone.refresh, retry: zone.retry, expire: zone.expire, minttl: zone.minimum,
      }],
    };
  }
  if (cname && type !== 'CNAME') {
    out.push({ value: `${fq(cname.content)} (CNAME)`, ttl: cname.ttl, cname: fq(cname.content) });
    const target = fq(cname.content);
    const next = localLookup(target, type);
    if (next) out.push(...next.answers);
    return { status: 'ok', answers: out };
  }
  for (const r of candidates.filter((x) => x.type === type)) out.push(answerFromRecord(r));
  if (out.length) return { status: 'ok', answers: out };
  return { status: candidates.length || rel === '@' ? 'nodata' : 'nxdomain', answers: [] };
}

function answerFromRecord(r: RecordRow): LookupAnswer {
  switch (r.type) {
    case 'MX':
      return { value: `${r.priority ?? 0} ${r.content.replace(/\.$/, '')}`, ttl: r.ttl, priority: r.priority ?? 0, exchange: r.content.replace(/\.$/, '') };
    case 'SRV': {
      const [weight, port, target] = r.content.split(/\s+/);
      return { value: `${r.priority ?? 0} ${weight} ${port} ${target.replace(/\.$/, '')}`, ttl: r.ttl, priority: r.priority ?? 0, weight: Number(weight), port: Number(port), target: target.replace(/\.$/, '') };
    }
    case 'CAA': {
      const m = /^(\d+)\s+(\S+)\s+"?(.*?)"?$/.exec(r.content);
      return { value: r.content, ttl: r.ttl, flags: Number(m?.[1] ?? 0), tag: m?.[2] ?? '', caa_value: m?.[3] ?? '' };
    }
    case 'CNAME':
    case 'NS':
    case 'PTR':
      return { value: r.content.replace(/\.$/, ''), ttl: r.ttl };
    default:
      return { value: r.content, ttl: r.ttl };
  }
}

// ---------------------------------------------------------------------------------------------
// Network lookups
// ---------------------------------------------------------------------------------------------

async function networkLookup(host: string, type: LookupType, servers: string[]): Promise<Pick<LookupResult, 'status' | 'answers'>> {
  const resolver = new dns.promises.Resolver({ timeout: 2500, tries: 1 });
  resolver.setServers(servers);
  try {
    let answers: LookupAnswer[] = [];
    switch (type) {
      case 'A':
        answers = (await resolver.resolve4(host, { ttl: true })).map((r) => ({ value: r.address, ttl: r.ttl }));
        break;
      case 'AAAA':
        answers = (await resolver.resolve6(host, { ttl: true })).map((r) => ({ value: r.address, ttl: r.ttl }));
        break;
      case 'MX':
        answers = (await resolver.resolveMx(host))
          .sort((a, b) => a.priority - b.priority)
          .map((r) => ({ value: `${r.priority} ${r.exchange}`, ttl: null, priority: r.priority, exchange: r.exchange }));
        break;
      case 'TXT':
        answers = (await resolver.resolveTxt(host)).map((chunks) => ({ value: chunks.join(''), ttl: null }));
        break;
      case 'NS':
        answers = (await resolver.resolveNs(host)).map((v) => ({ value: v, ttl: null }));
        break;
      case 'CNAME':
        answers = (await resolver.resolveCname(host)).map((v) => ({ value: v, ttl: null }));
        break;
      case 'PTR':
        answers = (await resolver.resolvePtr(host)).map((v) => ({ value: v, ttl: null }));
        break;
      case 'SOA': {
        const s = await resolver.resolveSoa(host);
        answers = [{ value: `${s.nsname} ${s.hostmaster} ${s.serial} ${s.refresh} ${s.retry} ${s.expire} ${s.minttl}`, ttl: s.minttl, ...s }];
        break;
      }
      case 'CAA':
        answers = (await resolver.resolveCaa(host)).map((r) => {
          const tag = (['issue', 'issuewild', 'iodef'] as const).find((t) => (r as any)[t] !== undefined) ?? 'issue';
          return { value: `${r.critical} ${tag} "${(r as any)[tag]}"`, ttl: null, flags: r.critical, tag, caa_value: (r as any)[tag] };
        });
        break;
      case 'SRV':
        answers = (await resolver.resolveSrv(host))
          .sort((a, b) => a.priority - b.priority)
          .map((r) => ({ value: `${r.priority} ${r.weight} ${r.port} ${r.name}`, ttl: null, priority: r.priority, weight: r.weight, port: r.port, target: r.name }));
        break;
    }
    return { status: answers.length ? 'ok' : 'nodata', answers };
  } finally {
    resolver.cancel();
  }
}

export function resolverServers(key: string, staff: boolean): { key: string; servers: string[] } {
  const r = RESOLVERS[key];
  if (!r) throw badRequest({ id: `Resolver tidak dikenal. Pilihan: ${Object.keys(RESOLVERS).filter((k) => staff || !RESOLVERS[k].staffOnly).join(', ')}.`, en: `Unknown resolver. Options: ${Object.keys(RESOLVERS).filter((k) => staff || !RESOLVERS[k].staffOnly).join(', ')}.` });
  if (r.staffOnly && !staff) throw badRequest({ id: 'Resolver ini hanya untuk staf.', en: 'This resolver is for staff only.' });
  return { key, servers: r.servers };
}

const NETWORK_ERRORS = new Set(['ETIMEOUT', 'ECONNREFUSED', 'ESERVFAIL', 'EREFUSED', 'EBADRESP', 'ECONNRESET', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'ETIMEDOUT', 'ENOTIMP', 'ECANCELLED']);

export async function lookup(rawName: string, type: LookupType, opts: { resolver?: string; staff?: boolean; locale?: Locale } = {}): Promise<LookupResult> {
  const locale = opts.locale ?? 'id';
  const { key, servers } = resolverServers(opts.resolver ?? 'google', !!opts.staff);
  const name = normalizeLookupName(rawName, type);
  const started = Date.now();
  const base = { name, type, resolver: key };
  const done = (r: Omit<LookupResult, 'name' | 'type' | 'resolver' | 'took_ms'>): LookupResult => ({ ...base, ...r, took_ms: Date.now() - started });

  if (sys.isSim) {
    const local = localLookup(name, type);
    if (local) {
      return done({
        ...local,
        simulated: true,
        source: 'local',
        message: pickMsg({ id: 'Mode simulasi: jawaban diambil dari data zona di panel ini.', en: 'Simulation mode: answer taken from the zone data in this panel.' }, locale),
      });
    }
  }
  try {
    const net = await networkLookup(name, type, servers);
    return done({ ...net, simulated: false, source: 'network', message: null });
  } catch (err: any) {
    const code = String(err?.code ?? '');
    if (code === 'ENODATA') return done({ status: 'nodata', answers: [], simulated: false, source: 'network', message: null });
    if (code === 'ENOTFOUND') return done({ status: 'nxdomain', answers: [], simulated: false, source: 'network', message: null });
    const sim = sys.isSim;
    return done({
      status: 'error',
      answers: [],
      simulated: sim,
      source: 'unavailable',
      message: pickMsg(
        sim
          ? { id: 'Jaringan tidak tersedia di mode simulasi, jadi domain di luar panel ini tidak bisa dicek. Di server sungguhan hasilnya diambil dari DNS publik.', en: 'The network is unavailable in simulation mode, so domains outside this panel cannot be checked. On a real server the result comes from public DNS.' }
          : { id: `Pemeriksaan DNS gagal (${NETWORK_ERRORS.has(code) ? 'resolver tidak merespons' : code || 'kesalahan tidak diketahui'}). Coba lagi sebentar lagi.`, en: `The DNS query failed (${NETWORK_ERRORS.has(code) ? 'resolver did not respond' : code || 'unknown error'}). Please try again shortly.` },
        locale,
      ),
    });
  }
}

// ---------------------------------------------------------------------------------------------
// Health
// ---------------------------------------------------------------------------------------------

/** Offline stand-in for health checks in sim mode: hosted zones answer from the database, foreign hosts get a documentation IP. */
function simQuery(name: string, type: LookupType): LookupResult {
  const s = getSetting<ServerSettings>('server');
  const local = localLookup(name, type);
  let res: Pick<LookupResult, 'status' | 'answers'> = local ?? { status: 'nodata', answers: [] };
  if (!local && type === 'A') {
    const host = name.toLowerCase();
    const ip = host === s.ns1?.toLowerCase() ? s.ns1_ip || s.ip_address : host === s.ns2?.toLowerCase() ? s.ns2_ip || s.ip_address : `192.0.2.${(Array.from(host).reduce((a, c) => a + c.charCodeAt(0), 0) % 250) + 1}`;
    res = { status: 'ok', answers: [{ value: ip, ttl: 300 }] };
  }
  return { name, type, resolver: 'local', ...res, simulated: true, source: 'local', took_ms: 0, message: null };
}

export type CheckStatus = 'ok' | 'warn' | 'fail' | 'skip';
export interface HealthCheck {
  key: string;
  status: CheckStatus;
  title: string;
  message: string;
  details: Record<string, unknown>;
  /** Both languages, persisted so a cached report can be shown in the viewer's language. */
  i18n?: { title: Msg; message: Msg };
}
export interface HealthReport {
  zone: string;
  status: 'ok' | 'warn' | 'fail';
  simulated: boolean;
  checked_at: string;
  checks: HealthCheck[];
}

const ipOf = (a: LookupAnswer) => String(a.value);

/** Re-localize stored checks for the viewer and drop the internal `i18n` field from the response. */
export function localizeChecks(checks: HealthCheck[], locale: Locale): Omit<HealthCheck, 'i18n'>[] {
  return checks.map(({ i18n, ...c }) => (i18n ? { ...c, title: pickMsg(i18n.title, locale), message: pickMsg(i18n.message, locale) } : c));
}

export async function healthCheck(zone: ZoneRow, serverIp: string, locale: Locale): Promise<HealthReport> {
  const t = (m: Msg) => pickMsg(m, locale);
  const s = getSetting<ServerSettings>('server');
  const checks: HealthCheck[] = [];
  let simulated = false;
  const q = async (name: string, type: LookupType) => {
    const r = sys.isSim ? simQuery(name, type) : await lookup(name, type, { resolver: 'cloudflare', staff: true, locale });
    if (r.simulated) simulated = true;
    return r;
  };
  const add = (key: string, status: CheckStatus, title: Msg, message: Msg, details: Record<string, unknown> = {}) =>
    checks.push({ key, status, title: t(title), message: t(message), details, i18n: { title, message } });
  const failed = (r: LookupResult) => r.status === 'error';
  const cannot = (key: string, title: Msg, r: LookupResult) =>
    add(key, 'warn', title, { id: 'Pemeriksaan tidak dapat diselesaikan (resolver tidak merespons).', en: 'The check could not be completed (resolver did not respond).' }, { error: r.message });

  // 1. delegation -------------------------------------------------------------------------------
  const expected = [s.ns1, s.ns2].filter(Boolean).map((n) => n.toLowerCase().replace(/\.$/, ''));
  const ns = await q(zone.name, 'NS');
  const T_DELEG: Msg = { id: 'Delegasi nameserver', en: 'Nameserver delegation' };
  if (failed(ns)) cannot('delegation', T_DELEG, ns);
  else {
    const found = ns.answers.map((a) => ipOf(a).toLowerCase().replace(/\.$/, ''));
    const matched = expected.filter((e) => found.includes(e));
    const details = { expected, found };
    if (!found.length) {
      add('delegation', 'fail', T_DELEG, { id: `Domain belum diarahkan ke nameserver kami. Di registrar domain, ubah nameserver menjadi ${expected.join(' dan ')}.`, en: `The domain is not delegated to our nameservers yet. At your registrar, set the nameservers to ${expected.join(' and ')}.` }, details);
    } else if (matched.length === expected.length) {
      add('delegation', 'ok', T_DELEG, { id: `Nameserver sudah benar (${found.join(', ')}).`, en: `Nameservers are correct (${found.join(', ')}).` }, details);
    } else if (matched.length > 0) {
      add('delegation', 'warn', T_DELEG, { id: `Sebagian nameserver belum sesuai. Ditemukan: ${found.join(', ')}. Seharusnya: ${expected.join(', ')}.`, en: `Some nameservers differ. Found: ${found.join(', ')}. Expected: ${expected.join(', ')}.` }, details);
    } else {
      add('delegation', 'fail', T_DELEG, { id: `Domain memakai nameserver lain (${found.join(', ')}). Perubahan di panel ini tidak akan berlaku sampai nameserver diganti menjadi ${expected.join(' dan ')}.`, en: `The domain uses other nameservers (${found.join(', ')}). Changes in this panel will not take effect until the nameservers are set to ${expected.join(' and ')}.` }, details);
    }
  }

  // 2. nameserver IPs ---------------------------------------------------------------------------
  const T_NSIP: Msg = { id: 'Alamat nameserver', en: 'Nameserver addresses' };
  const nsIps: Record<string, string[]> = {};
  for (const n of expected) {
    const a = await q(n, 'A');
    nsIps[n] = a.answers.map(ipOf);
  }
  const unresolved = expected.filter((n) => !nsIps[n].length);
  if (!expected.length) add('nameserver_ips', 'skip', T_NSIP, { id: 'Nameserver belum diatur di pengaturan server.', en: 'No nameservers are configured in the server settings.' });
  else if (unresolved.length) add('nameserver_ips', 'warn', T_NSIP, { id: `Nameserver ${unresolved.join(', ')} belum memiliki alamat IP (A record/glue).`, en: `Nameserver ${unresolved.join(', ')} has no IP address yet (A record / glue).` }, { addresses: nsIps });
  else add('nameserver_ips', 'ok', T_NSIP, { id: 'Semua nameserver memiliki alamat IP.', en: 'All nameservers resolve to an IP address.' }, { addresses: nsIps });

  // 3. SOA serial -------------------------------------------------------------------------------
  const T_SOA: Msg = { id: 'Sinkronisasi zona (SOA)', en: 'Zone synchronisation (SOA)' };
  const soa = await q(zone.name, 'SOA');
  if (failed(soa)) cannot('soa', T_SOA, soa);
  else if (!soa.answers.length) add('soa', 'warn', T_SOA, { id: 'Zona belum terjawab oleh DNS publik.', en: 'The zone is not answered by public DNS yet.' });
  else {
    const serial = Number(soa.answers[0].serial);
    if (serial === zone.serial) add('soa', 'ok', T_SOA, { id: `Serial zona ${serial} sudah tersebar.`, en: `Zone serial ${serial} is published.` }, { public: serial, local: zone.serial });
    else add('soa', 'warn', T_SOA, { id: `DNS publik masih memakai serial ${serial}, sedangkan panel ${zone.serial}. Perubahan terbaru sedang menyebar (bisa sampai beberapa jam).`, en: `Public DNS still serves serial ${serial}, the panel has ${zone.serial}. Your latest changes are still propagating (can take a few hours).` }, { public: serial, local: zone.serial });
  }

  // 4. A record -----------------------------------------------------------------------------------
  const T_A: Msg = { id: 'Domain mengarah ke server', en: 'Domain points to this server' };
  const a = await q(zone.name, 'A');
  const aaaa = await q(zone.name, 'AAAA');
  if (failed(a)) cannot('a_record', T_A, a);
  else {
    const ips = a.answers.map(ipOf);
    const ips6 = aaaa.answers.map(ipOf);
    const details = { found: ips, found_ipv6: ips6, server_ip: serverIp };
    if (!ips.length && !ips6.length) add('a_record', 'fail', T_A, { id: 'Root domain belum memiliki record A. Situs web tidak dapat dibuka.', en: 'The root domain has no A record. The website cannot be reached.' }, details);
    else if (ips.includes(serverIp) || ips6.includes(serverIp)) add('a_record', 'ok', T_A, { id: `Domain mengarah ke ${serverIp}, server ini.`, en: `The domain points to ${serverIp}, this server.` }, details);
    else add('a_record', 'warn', T_A, { id: `Domain mengarah ke ${[...ips, ...ips6].join(', ')}, bukan ke server ini (${serverIp}). Jika Anda memakai CDN atau layanan lain, abaikan peringatan ini.`, en: `The domain points to ${[...ips, ...ips6].join(', ')}, not to this server (${serverIp}). If you use a CDN or another service you can ignore this.` }, details);
  }

  // 5. www ----------------------------------------------------------------------------------------
  const T_WWW: Msg = { id: 'Alamat www', en: 'www address' };
  const www = await q(`www.${zone.name}`, 'A');
  if (failed(www)) cannot('www', T_WWW, www);
  else if (www.answers.length) add('www', 'ok', T_WWW, { id: `www.${zone.name} dapat ditemukan.`, en: `www.${zone.name} resolves.` }, { found: www.answers.map(ipOf) });
  else add('www', 'warn', T_WWW, { id: `www.${zone.name} belum ada. Pengunjung yang mengetik www tidak akan menemukan situs Anda.`, en: `www.${zone.name} does not exist. Visitors typing www will not find your site.` });

  // 6. MX -----------------------------------------------------------------------------------------
  const T_MX: Msg = { id: 'Penerima email (MX)', en: 'Email delivery (MX)' };
  const mx = await q(zone.name, 'MX');
  if (failed(mx)) cannot('mx', T_MX, mx);
  else if (!mx.answers.length) add('mx', 'warn', T_MX, { id: 'Belum ada record MX, sehingga email ke domain ini tidak dapat diterima.', en: 'There is no MX record, so email for this domain cannot be received.' });
  else {
    const hosts = mx.answers.map((r) => String(r.exchange));
    const broken: string[] = [];
    for (const h of hosts) {
      const r4 = await q(h, 'A');
      const r6 = await q(h, 'AAAA');
      if (!r4.answers.length && !r6.answers.length) broken.push(h);
    }
    if (broken.length) add('mx', 'warn', T_MX, { id: `Server email ${broken.join(', ')} tidak memiliki alamat IP, email bisa tertunda atau ditolak.`, en: `Mail server ${broken.join(', ')} has no IP address; mail may be delayed or bounced.` }, { found: mx.answers.map((r) => r.value), unresolved: broken });
    else add('mx', 'ok', T_MX, { id: `Email diterima oleh ${hosts.join(', ')}.`, en: `Email is received by ${hosts.join(', ')}.` }, { found: mx.answers.map((r) => r.value) });
  }

  // 7. SPF / DMARC -------------------------------------------------------------------------------
  const T_SPF: Msg = { id: 'SPF (anti pemalsuan email)', en: 'SPF (anti-spoofing)' };
  const txt = await q(zone.name, 'TXT');
  if (failed(txt)) cannot('spf', T_SPF, txt);
  else {
    const spf = txt.answers.filter((r) => /^v=spf1(\s|$)/i.test(String(r.value)));
    if (spf.length === 0) add('spf', 'warn', T_SPF, { id: 'Belum ada record SPF. Email dari domain Anda lebih mudah masuk spam.', en: 'There is no SPF record. Email from your domain is more likely to land in spam.' });
    else if (spf.length > 1) add('spf', 'fail', T_SPF, { id: 'Ada lebih dari satu record SPF. Hanya boleh satu; gabungkan menjadi satu record.', en: 'There is more than one SPF record. Only one is allowed; merge them into one.' }, { found: spf.map((r) => r.value) });
    else add('spf', 'ok', T_SPF, { id: 'Record SPF ditemukan.', en: 'An SPF record is present.' }, { found: [spf[0].value] });
  }
  const T_DMARC: Msg = { id: 'DMARC', en: 'DMARC' };
  const dmarc = await q(`_dmarc.${zone.name}`, 'TXT');
  if (failed(dmarc)) cannot('dmarc', T_DMARC, dmarc);
  else if (dmarc.answers.some((r) => /^v=DMARC1/i.test(String(r.value)))) add('dmarc', 'ok', T_DMARC, { id: 'Kebijakan DMARC ditemukan.', en: 'A DMARC policy is present.' }, { found: dmarc.answers.map((r) => r.value) });
  else add('dmarc', 'warn', T_DMARC, { id: 'Belum ada kebijakan DMARC. Disarankan agar penerima email tahu cara menangani pemalsuan.', en: 'There is no DMARC policy. It is recommended so receivers know how to handle spoofed mail.' });

  // 8. local lint ---------------------------------------------------------------------------------
  const T_LINT: Msg = { id: 'Konsistensi record', en: 'Record consistency' };
  const rows = all<RecordRow>('SELECT * FROM dns_records WHERE zone_id = ?', zone.id);
  const cnames = new Set(rows.filter((r) => r.type === 'CNAME').map((r) => (r.name === '@' ? zone.name : `${r.name}.${zone.name}`)));
  const problems: string[] = [];
  for (const r of rows.filter((x) => x.type === 'MX' || x.type === 'NS')) {
    if (cnames.has(r.content.replace(/\.$/, ''))) problems.push(`${r.type} ${r.name} -> ${r.content} (CNAME)`);
  }
  if (problems.length) add('lint', 'fail', T_LINT, { id: `Record MX/NS tidak boleh menunjuk ke CNAME: ${problems.join('; ')}.`, en: `MX/NS records must not point to a CNAME: ${problems.join('; ')}.` }, { problems });
  else add('lint', 'ok', T_LINT, { id: 'Tidak ada konflik antar record.', en: 'No conflicts between records.' });

  // 9. DNSSEC -------------------------------------------------------------------------------------
  if (zone.dnssec) {
    const T_SEC: Msg = { id: 'DNSSEC', en: 'DNSSEC' };
    const keys = await publishedKeys(zone);
    if (!keys.length) add('dnssec', 'warn', T_SEC, { id: 'Kunci DNSSEC masih dibuat oleh server. Tunggu beberapa menit.', en: 'The server is still generating the DNSSEC keys. Wait a few minutes.' });
    else {
      const tags = await parentDsTags(zone);
      const mine = keys.filter((k) => k.flags & 1).map((k) => k.key_tag);
      if (mine.some((tag) => tags.includes(tag))) add('dnssec', 'ok', T_SEC, { id: 'DNSSEC aktif dan DS sudah terpasang di registrar.', en: 'DNSSEC is active and the DS record is published at the registry.' }, { key_tags: mine, parent: tags });
      else add('dnssec', 'warn', T_SEC, { id: 'Zona sudah ditandatangani, tetapi record DS belum terpasang di registrar. Salin DS dari menu DNSSEC ke registrar domain; tanpa itu DNSSEC belum melindungi domain.', en: 'The zone is signed but the DS record is not published at the registrar. Copy the DS from the DNSSEC page to your registrar; until then DNSSEC does not protect the domain.' }, { key_tags: mine, parent: tags });
    }
  }

  const status = checks.some((c) => c.status === 'fail') ? 'fail' : checks.some((c) => c.status === 'warn') ? 'warn' : 'ok';
  return { zone: zone.name, status, simulated, checked_at: new Date().toISOString().replace('T', ' ').slice(0, 19), checks };
}
