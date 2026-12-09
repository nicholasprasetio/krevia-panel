/** Sim mode: deterministic synthetic website traffic (real combined-format log lines written into the sandbox). */
import { get, run } from '../../core/db.ts';
import { sys } from '../../core/system.ts';
import { seededRandom } from '../../core/util.ts';
import { LOG_DIR, accessLogPath, errorLogPath } from '../../core/webserver.ts';
import { applyHits, formatAccessLine, type Hit } from './logparse.ts';
import { hash32, hourKey, MB, nowSql } from './util.ts';

const PAGES = ['/', '/', '/', '/produk', '/produk/kopi-arabika-gayo', '/produk/batik-tulis-solo', '/blog', '/blog/cara-memilih-hosting-murah', '/blog/tips-jualan-online', '/tentang-kami', '/kontak', '/katalog', '/keranjang', '/checkout', '/promo-gajian', '/faq'];
const ASSETS = ['/assets/app.css', '/assets/app.js', '/assets/logo.png', '/images/banner-1.jpg', '/images/produk-1.webp', '/favicon.ico', '/wp-content/themes/krevia/style.css', '/fonts/inter.woff2'];
const MISSING = ['/wp-login.php', '/xmlrpc.php', '/.env', '/produk/lama', '/admin.php', '/apple-touch-icon.png', '/blog/artikel-dihapus', '/wp-admin/setup-config.php'];
const REFERRERS: [string, number][] = [['-', 0.42], ['https://www.google.com/', 0.28], ['https://l.instagram.com/', 0.08], ['https://m.facebook.com/', 0.07], ['https://www.tokopedia.com/', 0.04], ['https://t.co/', 0.03], ['https://www.bing.com/', 0.03], ['https://duckduckgo.com/', 0.02], ['https://wa.me/', 0.03]];
const UAS: [string, number][] = [
  ['Mozilla/5.0 (Linux; Android 14; SM-A546E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36', 0.3],
  ['Mozilla/5.0 (Linux; Android 13; Redmi Note 12) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36', 0.14],
  ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', 0.17],
  ['Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1', 0.1],
  ['Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:132.0) Gecko/20100101 Firefox/132.0', 0.03],
  ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0', 0.04],
  ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15', 0.03],
  ['Mozilla/5.0 (Linux; Android 12; SAMSUNG SM-G991B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/24.0 Chrome/117.0.0.0 Mobile Safari/537.36', 0.02],
  ['Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)', 0.06],
  ['Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)', 0.02],
  ['Mozilla/5.0 (compatible; AhrefsBot/7.0; +http://ahrefs.com/robot/)', 0.02],
  ['curl/8.5.0', 0.01],
  ['Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36', 0.06],
];
const PREFIXES = ['36.68', '36.79', '114.122', '114.125', '182.253', '182.1', '103.47', '103.140', '125.160', '180.244', '139.195', '110.136', '112.215', '120.188', '140.213', '202.67'];
const BOT_IPS: Record<string, string> = { Googlebot: '66.249.66.', Bingbot: '40.77.167.', AhrefsBot: '54.36.148.' };
// relative traffic per local hour (WIB-like curve: dip at night, peak in the evening)
export const DIURNAL = [0.25, 0.18, 0.14, 0.12, 0.14, 0.25, 0.45, 0.7, 0.9, 1.0, 1.05, 1.1, 1.15, 1.05, 1.0, 1.0, 1.05, 1.15, 1.3, 1.5, 1.6, 1.45, 1.0, 0.55];
const WEEKDAY = [0.8, 1.05, 1.1, 1.1, 1.1, 1.0, 0.85]; // Sun..Sat

function pickWeighted<T>(list: [T, number][], r: number): T {
  let acc = 0;
  for (const [v, w] of list) {
    acc += w;
    if (r < acc) return v;
  }
  return list[list.length - 1][0];
}

export function popularity(domain: string): number {
  return 0.5 + ((hash32(domain) % 1000) / 1000) * 3;
}

export interface SimOutput {
  hits: Hit[];
  /** error log lines with their epoch ms */
  errors: { ts: number; line: string }[];
}

/** All hits of one hour (hourEpoch = floor(ms / 3 600 000)) of a site. Fully deterministic. */
export function genHour(domain: string, hourEpoch: number, username = '', boost = 1): SimOutput {
  const rand = seededRandom((hash32(domain) ^ Math.imul(hourEpoch, 2654435761)) >>> 0);
  const start = hourEpoch * 3_600_000;
  const key = hourKey(start);
  const localHour = Number(key.slice(11, 13));
  const dow = new Date(`${key.slice(0, 10)}T00:00:00Z`).getUTCDay();
  const expected = 22 * popularity(domain) * boost * (username === 'kreviademo' ? 3 : 1) * DIURNAL[localHour] * WEEKDAY[dow] * (0.8 + rand() * 0.4);
  const n = Math.round(expected);
  const poolSize = Math.max(25, Math.round(popularity(domain) * 140));
  const hits: Hit[] = [];
  const errors: { ts: number; line: string }[] = [];
  const stamps: number[] = [];
  for (let i = 0; i < n; i++) stamps.push(start + Math.floor(rand() * 3_600_000));
  stamps.sort((a, b) => a - b);
  let errId = 1000 + (hourEpoch % 5000);
  for (const ts of stamps) {
    const ua = pickWeighted(UAS, rand());
    const botName = /Googlebot/.test(ua) ? 'Googlebot' : /bingbot/.test(ua) ? 'Bingbot' : /AhrefsBot/.test(ua) ? 'AhrefsBot' : null;
    let ip: string;
    if (botName) ip = `${BOT_IPS[botName]}${1 + Math.floor(rand() * 40)}`;
    else if (/^curl/.test(ua)) ip = `45.${10 + Math.floor(rand() * 30)}.${Math.floor(rand() * 250)}.${1 + Math.floor(rand() * 250)}`;
    else {
      const h = hash32(`${domain}#${Math.floor(rand() * rand() * poolSize)}`);
      ip = `${PREFIXES[h % PREFIXES.length]}.${(h >> 8) % 256}.${((h >> 16) % 253) + 1}`;
    }
    const r = rand();
    let status = 200;
    let path: string;
    let bytes: number;
    if (r < 0.035) {
      status = 404;
      path = MISSING[Math.floor(rand() * MISSING.length)];
      bytes = 146 + Math.floor(rand() * 40);
    } else if (r < 0.04) {
      status = 403;
      path = '/wp-admin/admin-ajax.php';
      bytes = 162;
    } else if (r < 0.0425) {
      status = 500;
      path = '/checkout';
      bytes = 580;
    } else if (r < 0.07) {
      status = 301;
      path = PAGES[Math.floor(rand() * PAGES.length)];
      bytes = 169;
    } else if (r < 0.37) {
      path = ASSETS[Math.floor(rand() * ASSETS.length)];
      status = rand() < 0.2 ? 304 : 200;
      bytes = status === 304 ? 0 : 2_000 + Math.floor(rand() * 110_000);
    } else {
      path = PAGES[Math.floor(rand() * PAGES.length)];
      bytes = 8_000 + Math.floor(rand() * 70_000);
    }
    const referrer = path.includes('.') || botName ? '-' : pickWeighted(REFERRERS, rand());
    hits.push({ ts, ip, method: status === 500 && rand() < 0.5 ? 'POST' : 'GET', path, status, bytes, referrer, ua });
    const stamp = new Date(ts).toISOString().slice(0, 19).replace('T', ' ').replace(/-/g, '/');
    errId++;
    if (status === 404) {
      errors.push({ ts, line: `${stamp} [error] 1234#1234: *${errId} open() "/home/${username}/public_html${path}" failed (2: No such file or directory), client: ${ip}, server: ${domain}, request: "GET ${path} HTTP/1.1", host: "${domain}"` });
    } else if (status === 500) {
      errors.push({ ts, line: `${stamp} [error] 1234#1234: *${errId} FastCGI sent in stderr: "PHP message: PHP Warning:  Undefined array key \\"total\\" in /home/${username}/public_html/checkout.php on line 87" while reading response header from upstream, client: ${ip}, server: ${domain}, request: "POST ${path} HTTP/1.1", upstream: "fastcgi://unix:/run/php/${username}.sock:", host: "${domain}"` });
    } else if (status === 403) {
      errors.push({ ts, line: `${stamp} [warn] 1234#1234: *${errId} access forbidden by rule, client: ${ip}, server: ${domain}, request: "GET ${path} HTTP/1.1", host: "${domain}"` });
    }
  }
  return { hits, errors };
}

interface SimSite {
  id: number;
  account_id: number;
  name: string;
  username?: string;
}

function stateOf(domainId: number) {
  return get<{ domain_id: number; sim_until: number | null; offset: number; inode: string | null }>('SELECT * FROM metrics_log_state WHERE domain_id = ?', domainId);
}

export function setSimUntil(domainId: number, ms: number) {
  run(
    `INSERT INTO metrics_log_state (domain_id, sim_until, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(domain_id) DO UPDATE SET sim_until = excluded.sim_until, updated_at = excluded.updated_at`,
    domainId, ms, nowSql(),
  );
}

/** Keep sandbox logs small: when a log is fully ingested and > 3 MB keep only its last 1 MB. */
async function trimSimLog(site: SimSite) {
  const p = accessLogPath(site.name);
  const st = await sys.stat(p);
  if (!st || st.size <= 3 * MB) return;
  const s = stateOf(site.id);
  if (!s || s.offset < st.size) return;
  const content = (await sys.readFile(p)) ?? '';
  const tail = content.slice(-MB);
  const nl = tail.indexOf('\n');
  const kept = nl >= 0 ? tail.slice(nl + 1) : '';
  await sys.writeFile(p, kept, { mode: 0o640 });
  const st2 = await sys.stat(p);
  run('UPDATE metrics_log_state SET offset = ?, inode = ? WHERE domain_id = ?', st2?.size ?? 0, st2 ? `${st2.dev}:${st2.ino}` : null, site.id);
}

/**
 * Generate the traffic that "happened" since the last run. Recent hours are appended to the site's real (sandbox) access
 * log so the normal log reader ingests them; hours older than 48h are aggregated directly (keeps the sandbox small).
 */
export async function simulateTraffic(site: SimSite, nowMs = Date.now(), maxDays = 14): Promise<{ lines: number; direct: number }> {
  const state = stateOf(site.id);
  const floor = nowMs - maxDays * 86_400_000;
  const since = Math.max(state?.sim_until ?? nowMs - 2 * 3_600_000, floor);
  if (since >= nowMs) return { lines: 0, direct: 0 };
  const lines: { ts: number; line: string }[] = [];
  const errors: { ts: number; line: string }[] = [];
  let direct: Hit[] = [];
  let directCount = 0;
  const flush = () => {
    if (direct.length) {
      applyHits({ id: site.id, account_id: site.account_id, name: site.name }, direct);
      directCount += direct.length;
      direct = [];
    }
  };
  for (let h = Math.floor(since / 3_600_000); h <= Math.floor(nowMs / 3_600_000); h++) {
    const out = genHour(site.name, h, site.username);
    const old = (h + 1) * 3_600_000 < nowMs - 48 * 3_600_000;
    for (const hit of out.hits) {
      if (hit.ts <= since || hit.ts > nowMs) continue;
      if (old) {
        direct.push(hit);
        if (direct.length >= 20_000) flush();
      } else lines.push({ ts: hit.ts, line: formatAccessLine(hit) });
    }
    if (!old) for (const e of out.errors) if (e.ts > since && e.ts <= nowMs) errors.push(e);
  }
  flush();
  if (lines.length) {
    await sys.mkdir(LOG_DIR, { mode: 0o755 });
    await trimSimLog(site);
    await sys.appendFile(accessLogPath(site.name), lines.map((l) => l.line).join('\n') + '\n');
  }
  if (errors.length) {
    await sys.mkdir(LOG_DIR, { mode: 0o755 });
    await sys.appendFile(errorLogPath(site.name), errors.map((l) => l.line).join('\n') + '\n');
  }
  setSimUntil(site.id, nowMs);
  return { lines: lines.length, direct: directCount };
}
