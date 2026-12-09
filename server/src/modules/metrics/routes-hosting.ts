/** Hosting-area routes: /api/accounts/:accountId/metrics/* (customers + staff in scope). */
import { createReadStream } from 'node:fs';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { audit } from '../../core/audit.ts';
import { isStaff, loadAccount, requireUser } from '../../core/auth.ts';
import { all, get, paginate } from '../../core/db.ts';
import { accountHasFeature, accountLimits } from '../../core/features.ts';
import { httpError, likeTerm, listQuery, parse } from '../../core/http.ts';
import { sys } from '../../core/system.ts';
import type { AccountRow, DomainRow } from '../../core/types.ts';
import { zDomain, zIp } from '../../core/validators.ts';
import { LOG_DIR, accessLogPath, errorLogPath } from '../../core/webserver.ts';
import { RESOURCE_RANGES, accountSeries, limitHits } from './accountres.ts';
import { listProcesses } from './host.ts';
import { ingestAll, listSites } from './ingest.ts';
import { describeAccessLine, describeErrorLine } from './logparse.ts';
import { refreshBandwidth, storedBreakdown } from './usage.ts';
import { MB, activeJob, addDays, addMonths, isMonth, listDays, listHours, monthBounds, monthOf, msg, newJob, resolveRange, tailLines, today } from './util.ts';

const idOf = (req: FastifyRequest) => (req.params as Record<string, string>).accountId;
const FEATURES = ['visitors', 'bandwidth', 'logs', 'resource_usage'] as const;

const lastRun = new Map<string, number>();
function throttle(key: string, ms = 3000) {
  const now = Date.now();
  if (now - (lastRun.get(key) ?? 0) < ms) throw httpError.tooMany(msg('Terlalu cepat. Tunggu beberapa detik lalu coba lagi.', 'Too fast. Wait a few seconds and try again.'));
  lastRun.set(key, now);
}

interface Site {
  id: number;
  name: string;
}

/** Sites (domains that own an access log) selected by the optional ?domain= filter; aliases resolve to their parent site. */
function sitesOf(account: AccountRow, domain?: string): Site[] {
  if (!domain) return listSites({ accountId: account.id }).map((s) => ({ id: s.id, name: s.name }));
  let d = get<DomainRow>('SELECT * FROM domains WHERE name = ? AND account_id = ?', domain, account.id);
  if (d?.type === 'alias' && d.parent_id) d = get<DomainRow>('SELECT * FROM domains WHERE id = ? AND account_id = ?', d.parent_id, account.id);
  if (!d) throw httpError.notFound(msg('Domain tidak ditemukan di akun ini.', 'Domain not found on this account.'));
  return [{ id: d.id, name: d.name }];
}

function inList(ids: number[]) {
  return ids.length ? ids.map(() => '?').join(',') : 'NULL';
}

const baseQuery = z.object({
  domain: zDomain.optional(),
  range: z.string().max(20).optional(),
  from: z.string().max(10).optional(),
  to: z.string().max(10).optional(),
});

const TOPS = ['page', 'referrer', 'browser', 'os', 'device', 'status', 'bot', '404', 'ip'] as const;

function totalsFor(ids: number[], from: string, to: string) {
  const t = get<Record<string, number | null>>(
    `SELECT SUM(hits) hits, SUM(pages) pages, SUM(bytes) bytes, SUM(bots) bots, SUM(s2xx) s2xx, SUM(s3xx) s3xx, SUM(s4xx) s4xx, SUM(s5xx) s5xx
     FROM metrics_daily WHERE domain_id IN (${inList(ids)}) AND day BETWEEN ? AND ?`,
    ...ids, from, to,
  )!;
  const u = get<{ c: number }>(
    `SELECT COUNT(DISTINCT ip) c FROM metrics_ips WHERE domain_id IN (${inList(ids)}) AND day BETWEEN ? AND ? AND bot = 0`,
    ...ids, from, to,
  );
  const n = (v: number | null | undefined) => Number(v ?? 0);
  return {
    hits: n(t.hits),
    pages: n(t.pages),
    uniques: n(u?.c),
    bandwidth_bytes: n(t.bytes),
    bots: n(t.bots),
    status: { s2xx: n(t.s2xx), s3xx: n(t.s3xx), s4xx: n(t.s4xx), s5xx: n(t.s5xx) },
  };
}

function topList(req: FastifyRequest, ids: number[], kind: string, from: string, to: string) {
  const q = listQuery(req);
  const search = q.search.slice(0, 120);
  let base: string;
  let params: (string | number)[];
  if (kind === 'ip') {
    base = `SELECT ip AS key, SUM(hits) hits, SUM(bytes) bytes, MIN(bot) is_bot FROM metrics_ips WHERE domain_id IN (${inList(ids)}) AND day BETWEEN ? AND ?${search ? " AND ip LIKE ? ESCAPE '\\'" : ''} GROUP BY ip`;
  } else {
    base = `SELECT key, SUM(hits) hits, SUM(bytes) bytes, MAX(last_seen) last_seen FROM metrics_dims WHERE domain_id IN (${inList(ids)}) AND kind = ? AND day BETWEEN ? AND ?${search ? " AND key LIKE ? ESCAPE '\\'" : ''} GROUP BY key`;
  }
  params = kind === 'ip' ? [...ids, from, to] : [...ids, kind, from, to];
  if (search) params.push(likeTerm(search));
  const totalHits = Number(
    kind === 'ip'
      ? get<{ s: number | null }>(`SELECT SUM(hits) s FROM metrics_ips WHERE domain_id IN (${inList(ids)}) AND day BETWEEN ? AND ?`, ...ids, from, to)?.s ?? 0
      : get<{ s: number | null }>(`SELECT SUM(hits) s FROM metrics_dims WHERE domain_id IN (${inList(ids)}) AND kind = ? AND day BETWEEN ? AND ?`, ...ids, kind, from, to)?.s ?? 0,
  );
  const order = q.sort === 'bytes' ? 'bytes' : q.sort === 'key' ? 'key' : 'hits';
  const page = paginate<Record<string, any>>(base, params, { page: q.page, perPage: q.perPage, orderBy: `${order} ${q.sort ? q.order : 'DESC'}, key ASC` });
  return {
    kind,
    total_hits: totalHits,
    ...page,
    items: page.items.map((r) => ({
      key: r.key,
      hits: Number(r.hits),
      bytes: Number(r.bytes),
      percent: totalHits ? Math.round((Number(r.hits) / totalHits) * 1000) / 10 : 0,
      ...(kind === 'ip' ? { bot: !!r.is_bot } : { last_seen: r.last_seen ?? null }),
    })),
  };
}

interface LogFile {
  domain: string;
  type: 'access' | 'error';
  file: string;
  size: number;
  modified: string | null;
  rotated: boolean;
  compressed: boolean;
}

async function logFiles(site: Site): Promise<LogFile[]> {
  const names = await sys.readDir(LOG_DIR).catch(() => [] as string[]);
  const esc = site.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^${esc}\\.(access|error)\\.log(\\.\\d+)?(\\.gz)?$`);
  const out: LogFile[] = [];
  for (const f of names) {
    const m = re.exec(f);
    if (!m) continue;
    const st = await sys.stat(`${LOG_DIR}/${f}`);
    if (!st || !st.isFile()) continue;
    out.push({ domain: site.name, type: m[1] as 'access' | 'error', file: f, size: st.size, modified: st.mtime.toISOString().slice(0, 19).replace('T', ' '), rotated: !!m[2], compressed: !!m[3] });
  }
  return out.sort((a, b) => Number(a.rotated) - Number(b.rotated) || a.file.localeCompare(b.file));
}

const linesSchema = z.coerce.number().int().min(1).max(1000).default(100);

export function registerHostingRoutes(app: FastifyInstance) {
  const base = '/accounts/:accountId/metrics';

  // ------------------------------------------------------------ overview
  app.get(`${base}/overview`, async (req) => {
    const account = loadAccount(req, idOf(req));
    const staff = isStaff(requireUser(req));
    const enabled = Object.fromEntries(FEATURES.map((f) => [f, staff || accountHasFeature(account, f)])) as Record<(typeof FEATURES)[number], boolean>;
    const limits = accountLimits(account);
    const t = today();
    const ids = listSites({ accountId: account.id }).map((s) => s.id);
    const pct = (used: number, limit: number) => (limit > 0 ? Math.round((used / limit) * 1000) / 10 : null);
    let visitors = null;
    if (enabled.visitors) {
      const from7 = listDays(addDays(t, -6), t);
      const rows = all<{ day: string; hits: number; bytes: number; uniques: number }>(
        `SELECT day, SUM(hits) hits, SUM(bytes) bytes, SUM(uniques) uniques FROM metrics_daily WHERE domain_id IN (${inList(ids)}) AND day BETWEEN ? AND ? GROUP BY day`,
        ...ids, from7[0], t,
      );
      const byDay = new Map(rows.map((r) => [r.day, r]));
      const today_ = totalsFor(ids, t, t);
      visitors = {
        today: { hits: today_.hits, pages: today_.pages, uniques: today_.uniques, bandwidth_bytes: today_.bandwidth_bytes, errors_4xx: today_.status.s4xx, errors_5xx: today_.status.s5xx },
        last_7_days: from7.map((d) => ({ day: d, hits: Number(byDay.get(d)?.hits ?? 0), bandwidth_bytes: Number(byDay.get(d)?.bytes ?? 0), uniques: Number(byDay.get(d)?.uniques ?? 0) })),
      };
    }
    let resources = null;
    if (enabled.resource_usage) {
      const cur = get('SELECT ts, cpu_percent, mem_mb, procs FROM metrics_account_samples WHERE account_id = ? ORDER BY ts DESC LIMIT 1', account.id) ?? null;
      resources = { current: cur, limits: { cpu_percent: limits.cpu_percent, memory_mb: limits.memory_mb, max_processes: limits.max_processes } };
    }
    return {
      features: enabled,
      usage_updated_at: account.usage_updated_at,
      disk: { used_mb: account.disk_used_mb, limit_mb: limits.disk_mb, percent: pct(account.disk_used_mb, limits.disk_mb), inodes_used: account.inodes_used, inodes_limit: limits.inodes },
      bandwidth: { used_mb: account.bandwidth_used_mb, limit_mb: limits.bandwidth_mb, percent: pct(account.bandwidth_used_mb, limits.bandwidth_mb), month: monthOf(t) },
      visitors,
      resources,
    };
  });

  // ------------------------------------------------------------ visitors
  app.get(`${base}/visitors`, async (req) => {
    const account = loadAccount(req, idOf(req), { feature: 'visitors' });
    const q = parse(baseQuery.extend({ interval: z.enum(['hour', 'day']).optional() }), req.query, req);
    const range = resolveRange(q);
    const sites = sitesOf(account, q.domain);
    const ids = sites.map((s) => s.id);
    const interval = q.interval ?? (range.days <= 2 ? 'hour' : 'day');
    if (interval === 'hour' && range.days > 14) {
      throw httpError.badRequest(msg('Grafik per jam hanya untuk rentang maksimal 14 hari.', 'The hourly chart is only available for ranges up to 14 days.'));
    }
    let series: Record<string, unknown>[];
    if (interval === 'hour') {
      const rows = all<Record<string, number>>(
        `SELECT hour, SUM(hits) hits, SUM(pages) pages, SUM(bytes) bytes, SUM(bots) bots, SUM(s4xx) s4xx, SUM(s5xx) s5xx FROM metrics_hourly
         WHERE domain_id IN (${inList(ids)}) AND hour >= ? AND hour <= ? GROUP BY hour`,
        ...ids, `${range.from} 00`, `${range.to} 23`,
      );
      const by = new Map(rows.map((r) => [String(r.hour), r]));
      series = listHours(range.from, range.to).map((h) => {
        const r = by.get(h);
        return { t: h, hits: Number(r?.hits ?? 0), pages: Number(r?.pages ?? 0), bandwidth_bytes: Number(r?.bytes ?? 0), bots: Number(r?.bots ?? 0), errors_4xx: Number(r?.s4xx ?? 0), errors_5xx: Number(r?.s5xx ?? 0) };
      });
    } else {
      const rows = all<Record<string, number>>(
        `SELECT day, SUM(hits) hits, SUM(pages) pages, SUM(bytes) bytes, SUM(bots) bots, SUM(uniques) uniques, SUM(s4xx) s4xx, SUM(s5xx) s5xx FROM metrics_daily
         WHERE domain_id IN (${inList(ids)}) AND day BETWEEN ? AND ? GROUP BY day`,
        ...ids, range.from, range.to,
      );
      const by = new Map(rows.map((r) => [String(r.day), r]));
      series = listDays(range.from, range.to).map((d) => {
        const r = by.get(d);
        return { t: d, hits: Number(r?.hits ?? 0), pages: Number(r?.pages ?? 0), bandwidth_bytes: Number(r?.bytes ?? 0), bots: Number(r?.bots ?? 0), uniques: Number(r?.uniques ?? 0), errors_4xx: Number(r?.s4xx ?? 0), errors_5xx: Number(r?.s5xx ?? 0) };
      });
    }
    return {
      range: { key: range.key, from: range.from, to: range.to, days: range.days },
      domain: q.domain ?? null,
      interval,
      totals: totalsFor(ids, range.from, range.to),
      previous: totalsFor(ids, range.prevFrom, range.prevTo),
      series,
    };
  });

  app.get(`${base}/visitors/top`, async (req) => {
    const account = loadAccount(req, idOf(req), { feature: 'visitors' });
    const q = parse(baseQuery.extend({ kind: z.enum(TOPS) }), req.query, req);
    const range = resolveRange(q);
    const ids = sitesOf(account, q.domain).map((s) => s.id);
    return { range: { key: range.key, from: range.from, to: range.to, days: range.days }, ...topList(req, ids, q.kind, range.from, range.to) };
  });

  app.get(`${base}/visitors/not-found`, async (req) => {
    const account = loadAccount(req, idOf(req), { feature: 'visitors' });
    const q = parse(baseQuery, req.query, req);
    const range = resolveRange(q, '30d');
    const ids = sitesOf(account, q.domain).map((s) => s.id);
    return { range: { key: range.key, from: range.from, to: range.to, days: range.days }, ...topList(req, ids, '404', range.from, range.to) };
  });

  // ------------------------------------------------------------ bandwidth
  app.get(`${base}/bandwidth`, async (req) => {
    const account = loadAccount(req, idOf(req), { feature: 'bandwidth' });
    const q = parse(z.object({ domain: zDomain.optional(), month: z.string().max(7).optional() }), req.query, req);
    if (q.month !== undefined && !isMonth(q.month)) throw httpError.badRequest(msg('Bulan tidak valid. Gunakan format TTTT-BB.', 'Invalid month. Use the format YYYY-MM.'));
    const month = q.month ?? monthOf(today());
    const sites = sitesOf(account, q.domain);
    const ids = sites.map((s) => s.id);
    const b = monthBounds(month);
    const rows = all<{ day: string; bytes: number; hits: number }>(
      `SELECT day, SUM(bytes) bytes, SUM(hits) hits FROM metrics_daily WHERE domain_id IN (${inList(ids)}) AND day BETWEEN ? AND ? GROUP BY day`,
      ...ids, b.from, b.to,
    );
    const by = new Map(rows.map((r) => [r.day, r]));
    const days = listDays(b.from, b.to).map((d) => ({ day: d, bytes: Number(by.get(d)?.bytes ?? 0), hits: Number(by.get(d)?.hits ?? 0) }));
    const perDomain = all<{ id: number; bytes: number; hits: number }>(
      `SELECT domain_id id, SUM(bytes) bytes, SUM(hits) hits FROM metrics_daily WHERE domain_id IN (${inList(ids)}) AND day BETWEEN ? AND ? GROUP BY domain_id`,
      ...ids, b.from, b.to,
    );
    const nameOf = new Map(sites.map((s) => [s.id, s.name]));
    const total = days.reduce((a, d) => a + d.bytes, 0);
    const limit = accountLimits(account).bandwidth_mb;
    const current = month === monthOf(today());
    const elapsed = current ? Number(today().slice(8, 10)) : days.length;
    return {
      month,
      domain: q.domain ?? null,
      total_bytes: total,
      total_mb: Math.round(total / MB),
      limit_mb: limit,
      percent: limit > 0 ? Math.round((total / MB / limit) * 1000) / 10 : null,
      remaining_mb: limit > 0 ? Math.max(0, limit - Math.round(total / MB)) : null,
      projected_mb: current && elapsed > 0 ? Math.round((total / MB / elapsed) * days.length) : null,
      days,
      domains: perDomain.map((r) => ({ domain: nameOf.get(r.id)!, bytes: Number(r.bytes), hits: Number(r.hits) })).sort((a, b2) => b2.bytes - a.bytes),
    };
  });

  app.get(`${base}/bandwidth/history`, async (req) => {
    const account = loadAccount(req, idOf(req), { feature: 'bandwidth' });
    const q = parse(z.object({ months: z.coerce.number().int().min(1).max(13).default(12) }), req.query, req);
    const end = monthOf(today());
    const start = addMonths(end, -(q.months - 1));
    const rows = all<{ month: string; bytes: number; hits: number }>(
      `SELECT substr(day, 1, 7) month, SUM(bytes) bytes, SUM(hits) hits FROM metrics_daily WHERE account_id = ? AND day >= ? AND day <= ? GROUP BY substr(day, 1, 7)`,
      account.id, `${start}-01`, monthBounds(end).to,
    );
    const by = new Map(rows.map((r) => [r.month, r]));
    const items = [];
    for (let m = start; m <= end; m = addMonths(m, 1)) items.push({ month: m, bytes: Number(by.get(m)?.bytes ?? 0), hits: Number(by.get(m)?.hits ?? 0) });
    return { limit_mb: accountLimits(account).bandwidth_mb, items };
  });

  // ------------------------------------------------------------ raw logs
  app.get(`${base}/logs/files`, async (req) => {
    const account = loadAccount(req, idOf(req), { feature: 'logs' });
    const q = parse(z.object({ domain: zDomain.optional() }), req.query, req);
    const items: LogFile[] = [];
    for (const s of sitesOf(account, q.domain)) items.push(...(await logFiles(s)));
    return { items };
  });

  app.get(`${base}/logs/access`, async (req) => {
    const account = loadAccount(req, idOf(req), { feature: 'logs' });
    const q = parse(
      z.object({
        domain: zDomain,
        lines: linesSchema,
        search: z.string().trim().max(200).optional(),
        status: z.string().regex(/^[1-5]\d\d$/).optional(),
        ip: zIp.optional(),
      }),
      req.query,
      req,
    );
    const [site] = sitesOf(account, q.domain);
    const needle = q.search?.toLowerCase();
    const res = await tailLines(accessLogPath(site.name), {
      limit: q.lines,
      match: (line) => (!needle || line.toLowerCase().includes(needle)) && (!q.status || line.includes(`" ${q.status} `)) && (!q.ip || line.startsWith(`${q.ip} `)),
    });
    return { domain: site.name, exists: res.exists, size: res.size, truncated: res.truncated, items: res.lines.map(describeAccessLine) };
  });

  app.get(`${base}/logs/error`, async (req) => {
    const account = loadAccount(req, idOf(req), { feature: 'logs' });
    const q = parse(
      z.object({
        domain: zDomain,
        lines: linesSchema,
        search: z.string().trim().max(200).optional(),
        level: z.enum(['debug', 'info', 'notice', 'warn', 'error', 'crit', 'alert', 'emerg']).optional(),
      }),
      req.query,
      req,
    );
    const [site] = sitesOf(account, q.domain);
    const needle = q.search?.toLowerCase();
    const res = await tailLines(errorLogPath(site.name), {
      limit: q.lines,
      match: (line) => (!needle || line.toLowerCase().includes(needle)) && (!q.level || line.includes(`[${q.level}]`)),
    });
    return { domain: site.name, exists: res.exists, size: res.size, truncated: res.truncated, items: res.lines.map(describeErrorLine) };
  });

  app.get(`${base}/logs/download`, async (req, reply) => {
    const account = loadAccount(req, idOf(req), { feature: 'logs' });
    const q = parse(z.object({ domain: zDomain, file: z.string().max(300).optional() }), req.query, req);
    const [site] = sitesOf(account, q.domain);
    const files = await logFiles(site);
    const wanted = q.file ?? `${site.name}.access.log`;
    const f = files.find((x) => x.file === wanted);
    if (!f) throw httpError.notFound(msg('Berkas log tidak ditemukan.', 'Log file not found.'));
    audit(req, 'metrics.log_download', { accountId: account.id, target: f.file });
    reply.header('content-type', f.compressed ? 'application/gzip' : 'text/plain; charset=utf-8');
    reply.header('content-disposition', `attachment; filename="${f.file}"`);
    reply.header('content-length', String(f.size));
    // the live log keeps growing: never send more bytes than the announced content-length
    if (f.size === 0) return reply.send('');
    return reply.send(createReadStream(sys.path(`${LOG_DIR}/${f.file}`), { start: 0, end: f.size - 1 }));
  });

  // ------------------------------------------------------------ resource usage
  app.get(`${base}/resources`, async (req) => {
    const account = loadAccount(req, idOf(req), { feature: 'resource_usage' });
    const q = parse(z.object({ range: z.enum(Object.keys(RESOURCE_RANGES) as [string, ...string[]]).default('24h') }), req.query, req);
    const limits = accountLimits(account);
    const lim = { cpu_percent: limits.cpu_percent, memory_mb: limits.memory_mb, max_processes: limits.max_processes };
    const current = get('SELECT ts, cpu_percent, mem_mb, procs, io_read_bps, io_write_bps FROM metrics_account_samples WHERE account_id = ? ORDER BY ts DESC LIMIT 1', account.id) ?? null;
    return { limits: { ...lim, io_weight: limits.io_weight }, sample_interval_seconds: 300, current, ...accountSeries(account.id, q.range), limit_hits: limitHits(account.id, q.range, lim) };
  });

  app.get(`${base}/resources/processes`, async (req) => {
    const account = loadAccount(req, idOf(req), { feature: 'resource_usage' });
    const procs = account.uid === null ? [] : (await listProcesses()).filter((p) => p.uid === account.uid);
    return {
      items: procs
        .sort((a, b) => b.cpu - a.cpu || b.rss_mb - a.rss_mb)
        .map((p) => ({ pid: p.pid, cpu_percent: p.cpu, mem_mb: p.rss_mb, threads: p.threads, uptime_seconds: p.etimes, command: p.args.slice(0, 200) })),
    };
  });

  // ------------------------------------------------------------ disk usage
  app.get(`${base}/disk`, async (req) => {
    const account = loadAccount(req, idOf(req));
    const limits = accountLimits(account);
    const stored = storedBreakdown(account.id);
    const pct = (u: number, l: number) => (l > 0 ? Math.round((u / l) * 1000) / 10 : null);
    return {
      used_mb: account.disk_used_mb,
      limit_mb: limits.disk_mb,
      percent: pct(account.disk_used_mb, limits.disk_mb),
      inodes_used: account.inodes_used,
      inodes_limit: limits.inodes,
      inodes_percent: pct(account.inodes_used, limits.inodes),
      updated_at: account.usage_updated_at,
      breakdown: stored.breakdown,
      breakdown_scanned_at: stored.scanned_at,
    };
  });

  // deep scan of the home (du / quota) runs as a job: on a large home du takes minutes
  app.post(`${base}/disk/refresh`, async (req, reply) => {
    const account = loadAccount(req, idOf(req), { write: true });
    const user = requireUser(req);
    reply.code(202);
    const running = activeJob('metrics.disk_scan', account.id);
    if (running) return { job: running };
    throttle(`disk:${account.id}`);
    const job = newJob('metrics.disk_scan', { accountId: account.id }, { title: `Hitung penggunaan disk ${account.username}`, accountId: account.id, userId: user.id });
    audit(req, 'metrics.disk_refresh', { accountId: account.id, details: { job: job.id } });
    return { job };
  });

  // process the newest log lines of this account now ("update statistics"); bounded by ingest_max_mb per site
  app.post(`${base}/refresh`, async (req) => {
    const account = loadAccount(req, idOf(req), { write: true });
    throttle(`ingest:${account.id}`);
    const summary = await ingestAll({ accountId: account.id });
    const bandwidth_used_mb = refreshBandwidth(get<AccountRow>('SELECT * FROM accounts WHERE id = ?', account.id) ?? account);
    audit(req, 'metrics.refresh', { accountId: account.id, details: { hits: summary.hits, domains: summary.domains } });
    return { ...summary, bandwidth_used_mb };
  });
}
