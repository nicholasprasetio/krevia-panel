/** nginx "combined" access log parsing + the aggregator shared by the log reader and the traffic simulator. */
import { all, run, tx } from '../../core/db.ts';
import { isIP } from 'node:net';
import { dayOf, hourKey } from './util.ts';
import { parseUa } from './ua.ts';

export interface Hit {
  /** epoch ms */
  ts: number;
  ip: string;
  method: string;
  /** path without query string */
  path: string;
  status: number;
  bytes: number;
  referrer: string;
  ua: string;
}

const COMBINED = /^(\S+) \S+ \S+ \[([^\]]+)\] "([^"]*)" (\d{3}) (\d+|-) "([^"]*)" "([^"]*)"/;
const TIME = /^(\d{1,2})\/([A-Za-z]{3})\/(\d{4}):(\d{2}):(\d{2}):(\d{2}) ([+-])(\d{2})(\d{2})$/;
const MONTHS: Record<string, number> = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
const CTRL = /[\u0000-\u001f\u007f]/g;

export function parseNginxTime(s: string): number | null {
  const m = TIME.exec(s);
  if (!m || !(m[2] in MONTHS)) return null;
  const utc = Date.UTC(Number(m[3]), MONTHS[m[2]], Number(m[1]), Number(m[4]), Number(m[5]), Number(m[6]));
  const off = (Number(m[8]) * 60 + Number(m[9])) * 60_000 * (m[7] === '-' ? -1 : 1);
  return utc - off;
}

export function parseAccessLine(line: string): Hit | null {
  const m = COMBINED.exec(line);
  if (!m) return null;
  const ts = parseNginxTime(m[2]);
  if (ts === null || isIP(m[1]) === 0) return null;
  const req = m[3].split(' ');
  const method = req.length >= 2 ? req[0].slice(0, 12).toUpperCase() : '-';
  const target = req.length >= 2 ? req[1] : req[0] || '-';
  const q = target.indexOf('?');
  const path = (q >= 0 ? target.slice(0, q) : target).replace(CTRL, '').slice(0, 200) || '/';
  return {
    ts,
    ip: m[1],
    method,
    path,
    status: Number(m[4]),
    bytes: m[5] === '-' ? 0 : Number(m[5]),
    referrer: m[6].replace(CTRL, '').slice(0, 300),
    ua: m[7].replace(CTRL, '').slice(0, 400),
  };
}

export function formatAccessLine(h: Hit & { query?: string }): string {
  const d = new Date(h.ts);
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()];
  const p = (n: number) => String(n).padStart(2, '0');
  const time = `${p(d.getUTCDate())}/${mon}/${d.getUTCFullYear()}:${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} +0000`;
  return `${h.ip} - - [${time}] "${h.method} ${h.path}${h.query ? `?${h.query}` : ''} HTTP/1.1" ${h.status} ${h.bytes} "${h.referrer || '-'}" "${h.ua || '-'}"`;
}

/** Fields of one access-log line for the raw log viewer (never throws). */
export function describeAccessLine(line: string) {
  const m = COMBINED.exec(line);
  if (!m) return { raw: line };
  const ts = parseNginxTime(m[2]);
  const req = m[3].split(' ');
  return {
    raw: line,
    ip: m[1],
    time: ts === null ? null : new Date(ts).toISOString().slice(0, 19).replace('T', ' '),
    method: req.length >= 2 ? req[0] : null,
    target: req.length >= 2 ? req[1] : m[3],
    status: Number(m[4]),
    bytes: m[5] === '-' ? 0 : Number(m[5]),
    referrer: m[6] === '-' ? null : m[6],
    user_agent: m[7] === '-' ? null : m[7],
  };
}

const ERROR_LINE = /^(\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2}) \[(\w+)\] (\d+)#\d+: (.*)$/;
export function describeErrorLine(line: string) {
  const m = ERROR_LINE.exec(line);
  if (!m) return { raw: line, time: null, level: null, message: line };
  return { raw: line, time: m[1].replace(/\//g, '-'), level: m[2], message: m[4] };
}

const ASSET = /\.(css|js|mjs|map|png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|eot|otf|mp4|webm|mp3|pdf|zip|txt|xml|json|webmanifest)$/i;
export const isAsset = (path: string) => ASSET.test(path);

const CAPS: Record<string, number> = { page: 3000, referrer: 1000, '404': 1000, bot: 100, browser: 60, os: 40, device: 5, status: 60 };
const OTHER = '(lainnya)';

interface Agg {
  hits: number;
  pages: number;
  bytes: number;
  bots: number;
  s2: number;
  s3: number;
  s4: number;
  s5: number;
}
const blank = (): Agg => ({ hits: 0, pages: 0, bytes: 0, bots: 0, s2: 0, s3: 0, s4: 0, s5: 0 });

function referrerHost(ref: string, siteHost: string): string | null {
  if (!ref || ref === '-') return null;
  try {
    const host = new URL(ref).hostname.toLowerCase().replace(/^www\./, '');
    if (!host || host === siteHost.replace(/^www\./, '')) return null;
    return host.slice(0, 120);
  } catch {
    return null;
  }
}

/** Fold parsed hits into the aggregate tables of one site (single transaction). */
export function applyHits(site: { id: number; account_id: number; name: string }, hits: Hit[]): { hits: number; bytes: number } {
  if (!hits.length) return { hits: 0, bytes: 0 };
  const hourly = new Map<string, Agg>();
  const daily = new Map<string, Agg>();
  const dims = new Map<string, { day: string; kind: string; key: string; hits: number; bytes: number; last: string }>();
  const ips = new Map<string, { day: string; ip: string; hits: number; bytes: number; bot: number }>();
  let totalBytes = 0;

  const addDim = (day: string, kind: string, key: string, bytes: number, last: string) => {
    const k = `${day}\u0000${kind}\u0000${key}`;
    const cur = dims.get(k);
    if (cur) {
      cur.hits++;
      cur.bytes += bytes;
      if (last > cur.last) cur.last = last;
    } else dims.set(k, { day, kind, key, hits: 1, bytes, last });
  };

  for (const h of hits) {
    const hour = hourKey(h.ts);
    const day = dayOf(hour);
    const ua = parseUa(h.ua);
    const bot = ua.bot !== null;
    const stamp = new Date(h.ts).toISOString().slice(0, 19).replace('T', ' ');
    const page = !bot && h.status < 400 && (h.method === 'GET' || h.method === 'POST') && !isAsset(h.path);
    for (const [map, key] of [[hourly, hour], [daily, day]] as const) {
      const a = map.get(key) ?? blank();
      a.hits++;
      a.bytes += h.bytes;
      if (page) a.pages++;
      if (bot) a.bots++;
      if (h.status >= 500) a.s5++;
      else if (h.status >= 400) a.s4++;
      else if (h.status >= 300) a.s3++;
      else a.s2++;
      map.set(key, a);
    }
    totalBytes += h.bytes;
    addDim(day, 'status', String(h.status), h.bytes, stamp);
    if (h.status === 404) addDim(day, '404', h.path, h.bytes, stamp);
    if (bot) addDim(day, 'bot', ua.bot!, h.bytes, stamp);
    else {
      addDim(day, 'browser', ua.browser, h.bytes, stamp);
      addDim(day, 'os', ua.os, h.bytes, stamp);
      addDim(day, 'device', ua.device, h.bytes, stamp);
      if (page) addDim(day, 'page', h.path, h.bytes, stamp);
      const rh = referrerHost(h.referrer, site.name);
      if (rh) addDim(day, 'referrer', rh, 0, stamp);
    }
    const ik = `${day}|${h.ip}`;
    const ip = ips.get(ik);
    if (ip) {
      ip.hits++;
      ip.bytes += h.bytes;
      if (!bot) ip.bot = 0;
    } else ips.set(ik, { day, ip: h.ip, hits: 1, bytes: h.bytes, bot: bot ? 1 : 0 });
  }

  tx(() => {
    for (const [hour, a] of hourly) {
      run(
        `INSERT INTO metrics_hourly (domain_id, account_id, hour, hits, pages, bytes, bots, s2xx, s3xx, s4xx, s5xx) VALUES (?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(domain_id, hour) DO UPDATE SET hits = hits + excluded.hits, pages = pages + excluded.pages, bytes = bytes + excluded.bytes,
           bots = bots + excluded.bots, s2xx = s2xx + excluded.s2xx, s3xx = s3xx + excluded.s3xx, s4xx = s4xx + excluded.s4xx, s5xx = s5xx + excluded.s5xx`,
        site.id, site.account_id, hour, a.hits, a.pages, a.bytes, a.bots, a.s2, a.s3, a.s4, a.s5,
      );
    }
    for (const [day, a] of daily) {
      run(
        `INSERT INTO metrics_daily (domain_id, account_id, day, hits, pages, bytes, bots, s2xx, s3xx, s4xx, s5xx) VALUES (?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(domain_id, day) DO UPDATE SET hits = hits + excluded.hits, pages = pages + excluded.pages, bytes = bytes + excluded.bytes,
           bots = bots + excluded.bots, s2xx = s2xx + excluded.s2xx, s3xx = s3xx + excluded.s3xx, s4xx = s4xx + excluded.s4xx, s5xx = s5xx + excluded.s5xx`,
        site.id, site.account_id, day, a.hits, a.pages, a.bytes, a.bots, a.s2, a.s3, a.s4, a.s5,
      );
    }
    // stored keys per (day, kind), loaded once per batch (one query instead of one per key)
    const known = new Map<string, Set<string>>();
    const keysOf = (day: string, kind: string) => {
      const ck = `${day}|${kind}`;
      let s = known.get(ck);
      if (!s) {
        s = new Set(all<{ key: string }>('SELECT key FROM metrics_dims WHERE domain_id = ? AND day = ? AND kind = ?', site.id, day, kind).map((r) => r.key));
        known.set(ck, s);
      }
      return s;
    };
    for (const d of dims.values()) {
      let key = d.key;
      const keys = keysOf(d.day, d.kind);
      if (!keys.has(key)) {
        if (keys.size >= (CAPS[d.kind] ?? 500)) key = OTHER;
        keys.add(key);
      }
      run(
        `INSERT INTO metrics_dims (domain_id, account_id, day, kind, key, hits, bytes, last_seen) VALUES (?,?,?,?,?,?,?,?)
         ON CONFLICT(domain_id, day, kind, key) DO UPDATE SET hits = hits + excluded.hits, bytes = bytes + excluded.bytes,
           last_seen = MAX(COALESCE(last_seen, ''), excluded.last_seen)`,
        site.id, site.account_id, d.day, d.kind, key, d.hits, d.bytes, d.last,
      );
    }
    for (const i of ips.values()) {
      run(
        `INSERT INTO metrics_ips (domain_id, day, ip, hits, bytes, bot) VALUES (?,?,?,?,?,?)
         ON CONFLICT(domain_id, day, ip) DO UPDATE SET hits = hits + excluded.hits, bytes = bytes + excluded.bytes, bot = MIN(bot, excluded.bot)`,
        site.id, i.day, i.ip, i.hits, i.bytes, i.bot,
      );
    }
    for (const day of daily.keys()) {
      run(
        'UPDATE metrics_daily SET uniques = (SELECT COUNT(*) FROM metrics_ips WHERE domain_id = ? AND day = ? AND bot = 0) WHERE domain_id = ? AND day = ?',
        site.id, day, site.id, day,
      );
    }
  });
  return { hits: hits.length, bytes: totalBytes };
}

/** Delete every aggregate of a domain (domain removed). */
export function purgeDomain(domainId: number) {
  for (const t of ['metrics_hourly', 'metrics_daily', 'metrics_dims', 'metrics_ips', 'metrics_log_state']) run(`DELETE FROM ${t} WHERE domain_id = ?`, domainId);
}

export { all };
