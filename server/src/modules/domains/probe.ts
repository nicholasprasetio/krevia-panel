/** "Served" check: does DNS point here and does the local web server answer for this domain? */
import dnsp from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { json } from '../../core/db.ts';
import type { Msg } from '../../core/http.ts';
import { getSetting, type ServerSettings } from '../../core/settings.ts';
import { sys } from '../../core/system.ts';
import type { AccountRow, DomainRow } from '../../core/types.ts';
import { siteOf } from '../../core/webserver.ts';
import { readMaintenance } from './maintenance.ts';
import { matchRedirect, type RedirectRow } from './redirects.ts';

export interface HttpProbe {
  status: number | null;
  location: string | null;
  server: string | null;
  time_ms: number | null;
  error: string | null;
  cert?: { valid_to: string | null; issuer: string | null; trusted: boolean; error: string | null } | null;
}

export interface ProbeIssue {
  level: 'info' | 'warning' | 'error';
  code: string;
  message: Msg;
}

export interface ProbeResult {
  domain: string;
  checked_at: string;
  simulated: boolean;
  state: 'ok' | 'redirect' | 'maintenance' | 'suspended' | 'error';
  served: boolean;
  dns: { ips: string[]; expected: string[]; points_here: boolean | null; error: string | null };
  http: HttpProbe;
  https: HttpProbe | null;
  issues: ProbeIssue[];
}

function request(kind: 'http' | 'https', host: string): Promise<HttpProbe> {
  const started = Date.now();
  return new Promise((resolve) => {
    const base = { host: '127.0.0.1', port: kind === 'http' ? 80 : 443, method: 'GET', path: '/', timeout: 5000, headers: { host, 'user-agent': 'KreviaPanel-Probe/1.0', connection: 'close' } };
    const done = (r: Partial<HttpProbe>) => resolve({ status: null, location: null, server: null, time_ms: Date.now() - started, error: null, ...r });
    const onResponse = (res: http.IncomingMessage) => {
      let cert: HttpProbe['cert'] = null;
      if (kind === 'https') {
        const sock = res.socket as import('node:tls').TLSSocket;
        const c = sock.getPeerCertificate?.();
        cert = {
          valid_to: c?.valid_to ? new Date(c.valid_to).toISOString().slice(0, 19).replace('T', ' ') : null,
          issuer: (c?.issuer as any)?.O ?? (c?.issuer as any)?.CN ?? null,
          trusted: sock.authorized === true,
          error: sock.authorizationError ? String(sock.authorizationError) : null,
        };
      }
      done({ status: res.statusCode ?? null, location: (res.headers.location as string) ?? null, server: (res.headers.server as string) ?? null, cert });
      res.destroy();
    };
    const req =
      kind === 'http'
        ? http.request(base, onResponse)
        : https.request({ ...base, servername: host, rejectUnauthorized: false }, onResponse);
    req.on('timeout', () => {
      done({ error: 'timeout' });
      req.destroy();
    });
    req.on('error', (e) => done({ error: (e as NodeJS.ErrnoException).code ?? e.message }));
    req.end();
  });
}

async function resolveIps(name: string): Promise<{ ips: string[]; error: string | null }> {
  const ips: string[] = [];
  let error: string | null = null;
  const guard = <T>(p: Promise<T>) => Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(Object.assign(new Error('timeout'), { code: 'ETIMEOUT' })), 4000))]);
  for (const fn of [(n: string) => dnsp.resolve4(n), (n: string) => dnsp.resolve6(n)]) {
    try {
      ips.push(...((await guard(fn(name))) as string[]));
    } catch (e: any) {
      if (e?.code && !['ENODATA', 'ENOTFOUND'].includes(e.code)) error = e.code;
    }
  }
  return { ips, error: ips.length ? null : (error ?? 'ENOTFOUND') };
}

export async function probeDomain(account: AccountRow, domain: DomainRow, redirects: RedirectRow[], siblings: Pick<DomainRow, 'id' | 'name' | 'type'>[]): Promise<ProbeResult> {
  const server = getSetting<ServerSettings>('server');
  const site = siteOf(domain);
  const siteMaintenance = readMaintenance(json(site.settings, {}));
  const expected = [account.ip_address || server.ip_address, server.ipv6_address].filter((v): v is string => !!v);
  const suspended = account.status === 'suspended';
  const hasSsl = !!domain.ssl_enabled || !!site.ssl_enabled;
  const issues: ProbeIssue[] = [];
  let dns: ProbeResult['dns'];
  let httpRes: HttpProbe;
  let httpsRes: HttpProbe | null = null;

  if (sys.isSim) {
    dns = { ips: [account.ip_address || server.ip_address], expected, points_here: true, error: null };
    const simulate = (scheme: 'http' | 'https'): HttpProbe => {
      const base: HttpProbe = { status: 200, location: null, server: 'nginx (simulasi)', time_ms: 12, error: null };
      if (scheme === 'https') base.cert = { valid_to: null, issuer: "Let's Encrypt (simulasi)", trusted: true, error: null };
      if (suspended || siteMaintenance.enabled) return { ...base, status: 503 };
      const hit = matchRedirect(redirects, siblings, domain.name, '/', scheme);
      if (hit) return { ...base, status: hit.rule.status_code, location: hit.location };
      if (scheme === 'http' && hasSsl && site.force_https) return { ...base, status: 301, location: `https://${domain.name}/` };
      if (domain.type !== 'subdomain' && site.www_mode === 'www' && !domain.name.startsWith('www.')) return { ...base, status: 301, location: `${scheme}://www.${domain.name}/` };
      return base;
    };
    httpRes = simulate('http');
    httpsRes = hasSsl ? simulate('https') : null;
  } else {
    const r = await resolveIps(domain.name);
    dns = { ips: r.ips, expected, points_here: r.ips.length ? r.ips.some((ip) => expected.includes(ip)) : null, error: r.error };
    httpRes = await request('http', domain.name);
    httpsRes = hasSsl ? await request('https', domain.name) : null;
  }

  if (dns.error) {
    issues.push({ level: 'error', code: 'dns_unresolved', message: { id: `Domain ${domain.name} belum mengarah ke mana pun (DNS tidak ditemukan). Arahkan nameserver ke ${server.ns1} dan ${server.ns2}, atau buat A record ke ${expected[0] ?? 'IP server'}.`, en: `${domain.name} does not resolve yet. Point the nameservers to ${server.ns1} and ${server.ns2}, or add an A record to ${expected[0] ?? 'the server IP'}.` } });
  } else if (dns.points_here === false) {
    issues.push({ level: 'warning', code: 'dns_elsewhere', message: { id: `DNS domain masih mengarah ke ${dns.ips.join(', ')}, bukan ke server ini (${expected.join(', ')}). Website belum bisa dibuka dari server ini.`, en: `DNS still points to ${dns.ips.join(', ')} instead of this server (${expected.join(', ')}).` } });
  }
  if (suspended) issues.push({ level: 'error', code: 'suspended', message: { id: 'Akun hosting ditangguhkan sehingga pengunjung melihat halaman 503.', en: 'The hosting account is suspended, so visitors see a 503 page.' } });
  else if (siteMaintenance.enabled) issues.push({ level: 'info', code: 'maintenance', message: { id: 'Mode pemeliharaan sedang aktif; pengunjung (di luar daftar IP yang diizinkan) melihat halaman 503.', en: 'Maintenance mode is on; visitors outside the IP allowlist see a 503 page.' } });
  if (site.force_https && !hasSsl) issues.push({ level: 'warning', code: 'https_without_ssl', message: { id: 'Paksa HTTPS aktif, tetapi belum ada sertifikat SSL — pengalihan baru berlaku setelah SSL terpasang.', en: 'Force HTTPS is on but no SSL certificate is installed yet — it takes effect once SSL is installed.' } });
  if (hasSsl && httpsRes?.cert && !httpsRes.cert.trusted && !sys.isSim) issues.push({ level: 'warning', code: 'cert_untrusted', message: { id: 'Sertifikat SSL tidak dipercaya browser atau tidak cocok dengan domain ini.', en: 'The SSL certificate is not trusted by browsers or does not match this domain.' } });
  const main = httpsRes && httpsRes.status ? httpsRes : httpRes;
  if (main.error) issues.push({ level: 'error', code: 'http_error', message: { id: `Web server tidak menjawab (${main.error}).`, en: `The web server did not answer (${main.error}).` } });
  else if (main.status && main.status >= 500 && main.status !== 503) issues.push({ level: 'error', code: 'http_5xx', message: { id: `Web server membalas error ${main.status}. Periksa log error domain.`, en: `The web server answered ${main.status}. Check the domain error log.` } });
  else if (main.status === 404) issues.push({ level: 'warning', code: 'http_404', message: { id: 'Halaman utama tidak ditemukan (404). Pastikan ada file index di folder dokumen.', en: 'The home page returned 404. Make sure an index file exists in the document root.' } });

  const status = main.status ?? 0;
  const state: ProbeResult['state'] = suspended ? 'suspended' : siteMaintenance.enabled ? 'maintenance' : main.error || status >= 500 ? 'error' : status >= 300 && status < 400 ? 'redirect' : 'ok';
  return {
    domain: domain.name,
    checked_at: new Date().toISOString().slice(0, 19).replace('T', ' '),
    simulated: sys.isSim,
    state,
    served: !main.error && status > 0 && status < 500,
    dns,
    http: httpRes,
    https: httpsRes,
    issues,
  };
}
