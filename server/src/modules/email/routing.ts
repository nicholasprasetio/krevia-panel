/**
 * Email routing auto-detection: looks at the MX records of a domain (the panel's own DNS zone first,
 * real DNS lookups only in linux mode) and decides whether mail is handled by this server (local),
 * by another provider (remote) or whether this server is only a secondary MX (backup).
 */
import { resolve4, resolve6, resolveMx } from 'node:dns/promises';
import { getZoneByName, listRecords } from '../../core/dns.ts';
import { getSetting } from '../../core/settings.ts';
import type { ServerSettings } from '../../core/settings.ts';
import { sys } from '../../core/system.ts';
import type { AccountRow, DomainRow } from '../../core/types.ts';
import type { EffectiveRouting } from './common.ts';

export interface MxInfo {
  host: string;
  priority: number;
  ip: string | null;
  local: boolean;
}
export interface Detection {
  routing: EffectiveRouting;
  mx: MxInfo[];
  source: 'zone' | 'dns' | 'default';
}

const strip = (h: string) => h.trim().toLowerCase().replace(/\.$/, '');

function serverIps(account: Pick<AccountRow, 'ip_address'>): Set<string> {
  const s = getSetting<ServerSettings>('server');
  return new Set([s.ip_address, s.ipv6_address, account.ip_address].filter((x): x is string => !!x).map((x) => x.toLowerCase()));
}

async function lookupIps(host: string): Promise<string[]> {
  if (!sys.isLinux) return [];
  const out: string[] = [];
  const t = <T>(p: Promise<T>) => Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error('timeout')), 4000))]);
  try {
    out.push(...(await t(resolve4(host))));
  } catch { /* none */ }
  try {
    out.push(...(await t(resolve6(host))));
  } catch { /* none */ }
  return out.map((x) => x.toLowerCase());
}

export function classify(mx: MxInfo[]): EffectiveRouting {
  if (!mx.length) return 'remote';
  const sorted = [...mx].sort((a, b) => a.priority - b.priority);
  if (!sorted.some((m) => m.local)) return 'remote';
  return sorted[0]!.local ? 'local' : 'backup';
}

export async function detectRouting(domain: Pick<DomainRow, 'name'>, account: Pick<AccountRow, 'ip_address'>): Promise<Detection> {
  const settings = getSetting<ServerSettings>('server');
  const myHost = strip(settings.hostname || '');
  const ips = serverIps(account);
  const zone = getZoneByName(domain.name);
  const apex = domain.name.toLowerCase();

  const resolveHost = async (host: string, records: ReturnType<typeof listRecords>): Promise<{ ip: string | null; local: boolean }> => {
    if (host === myHost) return { ip: settings.ip_address || null, local: true };
    if (zone && (host === apex || host.endsWith(`.${apex}`))) {
      let rel = host === apex ? '@' : host.slice(0, -(apex.length + 1));
      for (let hop = 0; hop < 3; hop++) {
        const cname = records.find((r) => r.type === 'CNAME' && r.name.toLowerCase() === rel);
        if (!cname) break;
        const target = strip(cname.content);
        if (target === apex) rel = '@';
        else if (target.endsWith(`.${apex}`)) rel = target.slice(0, -(apex.length + 1));
        else return { ip: null, local: false };
      }
      const addrs = records.filter((r) => (r.type === 'A' || r.type === 'AAAA') && r.name.toLowerCase() === rel).map((r) => r.content.toLowerCase());
      return { ip: addrs[0] ?? null, local: addrs.some((a) => ips.has(a)) };
    }
    const found = await lookupIps(host);
    return { ip: found[0] ?? null, local: found.some((a) => ips.has(a)) };
  };

  if (zone) {
    const records = listRecords(zone.id);
    const mxRecords = records.filter((r) => r.type === 'MX' && (r.name === '@' || r.name.toLowerCase() === apex));
    if (!mxRecords.length) {
      // RFC 5321: without MX the A record of the domain is used
      const a = records.filter((r) => (r.type === 'A' || r.type === 'AAAA') && r.name === '@').map((r) => r.content.toLowerCase());
      const local = a.some((x) => ips.has(x));
      return { routing: local ? 'local' : 'remote', mx: [], source: 'zone' };
    }
    const mx: MxInfo[] = [];
    for (const r of mxRecords) {
      const host = strip(r.content);
      mx.push({ host, priority: r.priority ?? 0, ...(await resolveHost(host, records)) });
    }
    return { routing: classify(mx), mx, source: 'zone' };
  }

  if (sys.isLinux) {
    try {
      const rows = await resolveMx(domain.name);
      const mx: MxInfo[] = [];
      for (const r of rows) {
        const host = strip(r.exchange);
        mx.push({ host, priority: r.priority, ...(await resolveHost(host, [])) });
      }
      return { routing: classify(mx), mx, source: 'dns' };
    } catch {
      /* fall through to the default */
    }
  }
  return { routing: 'local', mx: [], source: 'default' };
}
