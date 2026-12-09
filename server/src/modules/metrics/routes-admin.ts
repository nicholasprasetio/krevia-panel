/** Admin-area routes: /api/admin/metrics/* (server monitoring, process manager, top accounts, bandwidth, settings). */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit } from '../../core/audit.ts';
import { accountScope, loadAccount, requirePerm, requireRole } from '../../core/auth.ts';
import { all, get, paginate } from '../../core/db.ts';
import { accountLimits } from '../../core/features.ts';
import { httpError, likeTerm, listQuery, parse } from '../../core/http.ts';
import { patchSetting } from '../../core/settings.ts';
import { sys } from '../../core/system.ts';
import type { AccountRow } from '../../core/types.ts';
import { zBool } from '../../core/validators.ts';
import { SIGNALS, collectHost, hostHistory, killProcess, killUserProcesses, listProcesses, RANGE_SECONDS, sampleHost, serviceUsage } from './host.ts';
import { metricsSettings, type MetricsSettings } from './ingest.ts';
import { MB, activeJob, addDays, isDay, isMonth, monthBounds, monthOf, msg, newJob, today } from './util.ts';

const pct = (u: number, l: number) => (l > 0 ? Math.round((u / l) * 1000) / 10 : null);

export function registerAdminRoutes(app: FastifyInstance) {
  const base = '/admin/metrics';

  // ------------------------------------------------------------ live server stats
  app.get(`${base}/server`, async (req) => {
    requireRole(req, 'super_admin');
    const snap = await collectHost();
    const procs = await listProcesses();
    snap.processes.total = procs.length;
    return { mode: sys.mode, ...snap };
  });

  app.get(`${base}/server/history`, async (req) => {
    requireRole(req, 'super_admin');
    const q = parse(z.object({ range: z.enum(Object.keys(RANGE_SECONDS) as [string, ...string[]]).default('24h') }), req.query, req);
    return hostHistory(q.range);
  });

  app.post(`${base}/server/sample`, async (req) => {
    requireRole(req, 'super_admin');
    const s = await sampleHost();
    return { ok: true, ts: s.ts };
  });

  app.get(`${base}/services`, async (req) => {
    requireRole(req, 'super_admin');
    const snap = await collectHost();
    return { items: serviceUsage(await listProcesses(), snap.mem.total_mb) };
  });

  // ------------------------------------------------------------ process manager
  app.get(`${base}/processes`, async (req) => {
    requireRole(req, 'super_admin');
    const q = listQuery(req);
    const filter = parse(z.object({ user: z.string().max(40).optional() }), req.query, req);
    let procs = await listProcesses();
    const owners = new Map(all<{ id: number; uid: number | null; username: string }>('SELECT id, uid, username FROM accounts WHERE uid IS NOT NULL').map((a) => [a.uid!, a]));
    if (filter.user) procs = procs.filter((p) => p.user === filter.user);
    if (q.search) {
      const s = q.search.toLowerCase();
      procs = procs.filter((p) => p.args.toLowerCase().includes(s) || p.user.toLowerCase().includes(s) || String(p.pid) === s);
    }
    const keyOf: Record<string, (p: (typeof procs)[number]) => number | string> = {
      cpu: (p) => p.cpu, mem: (p) => p.rss_mb, pid: (p) => p.pid, user: (p) => p.user, time: (p) => p.etimes, command: (p) => p.name,
    };
    const key = keyOf[q.sort] ?? keyOf.cpu;
    const dir = q.sort ? (q.order === 'DESC' ? -1 : 1) : -1;
    procs.sort((a, b) => {
      const x = key(a), y = key(b);
      return (x < y ? -1 : x > y ? 1 : a.pid - b.pid) * dir;
    });
    const total = procs.length;
    const pages = Math.max(1, Math.ceil(total / q.perPage));
    const slice = procs.slice((q.page - 1) * q.perPage, q.page * q.perPage);
    return {
      items: slice.map((p) => ({
        pid: p.pid, ppid: p.ppid, user: p.user, uid: p.uid, account_id: owners.get(p.uid)?.id ?? null, state: p.stat,
        cpu_percent: p.cpu, mem_mb: p.rss_mb, vsz_mb: p.vsz_mb, threads: p.threads, uptime_seconds: p.etimes, cpu_seconds: p.cputimes, name: p.name, command: p.args,
        protected: p.pid <= 1 || p.args.startsWith('[') || p.pid === process.pid || p.pid === process.ppid,
      })),
      total, page: q.page, perPage: q.perPage, pages,
    };
  });

  app.post(`${base}/processes/:pid/kill`, async (req) => {
    requireRole(req, 'super_admin');
    const { pid } = parse(z.object({ pid: z.coerce.number().int().min(1).max(4_194_304) }), req.params, req);
    const body = parse(z.object({ signal: z.enum(SIGNALS).default('TERM'), command: z.string().max(500).optional() }), req.body, req);
    const p = await killProcess(pid, body.signal, body.command);
    audit(req, 'metrics.process_kill', { target: String(pid), details: { signal: body.signal, user: p.user, command: p.args.slice(0, 120) } });
    return { ok: true, pid, signal: body.signal };
  });

  // all processes of one hosting user (reseller may do this for own customers when granted metrics.processes)
  app.post(`${base}/accounts/:accountId/kill-processes`, async (req) => {
    requirePerm(req, 'metrics.processes');
    const account = loadAccount(req, (req.params as any).accountId, { write: true });
    const uid = account.uid;
    if (uid === null) throw httpError.conflict(msg('Akun ini belum memiliki UID sistem.', 'This account has no system UID yet.'));
    const killed = await killUserProcesses(uid, account.id);
    audit(req, 'metrics.account_kill_processes', { accountId: account.id, target: account.username, details: { killed } });
    return { ok: true, killed };
  });

  // ------------------------------------------------------------ top accounts / bandwidth / process log
  app.get(`${base}/top-accounts`, async (req) => {
    const user = requirePerm(req, 'metrics.view');
    const q = parse(z.object({ by: z.enum(['disk', 'bandwidth', 'cpu', 'memory', 'visitors']).default('disk'), limit: z.coerce.number().int().min(1).max(100).default(10) }), req.query, req);
    const scope = accountScope(user, 'a');
    const since = Math.floor(Date.now() / 1000) - 3600;
    const order = { disk: 'a.disk_used_mb', bandwidth: 'a.bandwidth_used_mb', cpu: 'cpu_avg', memory: 'mem_avg', visitors: 'hits_30d' }[q.by];
    const rows = all<AccountRow & { cpu_avg: number | null; mem_avg: number | null; hits_30d: number | null }>(
      `SELECT a.*,
        (SELECT AVG(cpu_percent) FROM metrics_account_samples s WHERE s.account_id = a.id AND s.ts >= ?) cpu_avg,
        (SELECT AVG(mem_mb) FROM metrics_account_samples s WHERE s.account_id = a.id AND s.ts >= ?) mem_avg,
        (SELECT SUM(hits) FROM metrics_daily d WHERE d.account_id = a.id AND d.day >= ?) hits_30d
       FROM accounts a WHERE ${scope.where} ORDER BY COALESCE(${order}, 0) DESC, a.username LIMIT ?`,
      since, since, addDays(today(), -29), ...scope.params, q.limit,
    );
    return {
      by: q.by,
      items: rows.map((a) => {
        const l = accountLimits(a);
        return {
          account_id: a.id, username: a.username, primary_domain: a.primary_domain, status: a.status,
          disk_mb: a.disk_used_mb, disk_limit_mb: l.disk_mb, disk_percent: pct(a.disk_used_mb, l.disk_mb),
          bandwidth_mb: a.bandwidth_used_mb, bandwidth_limit_mb: l.bandwidth_mb, bandwidth_percent: pct(a.bandwidth_used_mb, l.bandwidth_mb),
          cpu_percent_1h: Math.round((a.cpu_avg ?? 0) * 10) / 10, mem_mb_1h: Math.round((a.mem_avg ?? 0) * 10) / 10, hits_30d: Number(a.hits_30d ?? 0),
        };
      }),
    };
  });

  app.get(`${base}/bandwidth`, async (req) => {
    const user = requirePerm(req, 'metrics.view');
    const q = listQuery(req);
    const f = parse(z.object({ month: z.string().max(7).optional() }), req.query, req);
    if (f.month !== undefined && !isMonth(f.month)) throw httpError.badRequest(msg('Bulan tidak valid. Gunakan format TTTT-BB.', 'Invalid month. Use the format YYYY-MM.'));
    const month = f.month ?? monthOf(today());
    const b = monthBounds(month);
    const scope = accountScope(user, 'a');
    const where = [scope.where];
    const params: (string | number)[] = [b.from, b.to, b.from, b.to, ...(scope.params as (string | number)[])];
    if (q.search) {
      where.push("(a.username LIKE ? ESCAPE '\\' OR a.primary_domain LIKE ? ESCAPE '\\')");
      params.push(likeTerm(q.search), likeTerm(q.search));
    }
    const sortCol = { bytes: 'bytes', hits: 'hits', username: 'a.username' }[q.sort] ?? 'bytes';
    const page = paginate<AccountRow & { bytes: number; hits: number }>(
      `SELECT a.*,
         COALESCE((SELECT SUM(bytes) FROM metrics_daily d WHERE d.account_id = a.id AND d.day BETWEEN ? AND ?), 0) bytes,
         COALESCE((SELECT SUM(hits) FROM metrics_daily d WHERE d.account_id = a.id AND d.day BETWEEN ? AND ?), 0) hits
       FROM accounts a WHERE ${where.join(' AND ')}`,
      params, { page: q.page, perPage: q.perPage, orderBy: `${sortCol} ${q.sort ? q.order : 'DESC'}, a.username` },
    );
    const sums = get<{ b: number | null; h: number | null }>(
      `SELECT SUM(d.bytes) b, SUM(d.hits) h FROM metrics_daily d WHERE d.day BETWEEN ? AND ? AND d.account_id IN (SELECT a.id FROM accounts a WHERE ${scope.where})`,
      b.from, b.to, ...scope.params,
    );
    return {
      month,
      total_bytes: Number(sums?.b ?? 0),
      total_hits: Number(sums?.h ?? 0),
      ...page,
      items: page.items.map((r) => {
        const limit = accountLimits(r).bandwidth_mb;
        return { account_id: r.id, username: r.username, primary_domain: r.primary_domain, status: r.status, bytes: Number(r.bytes), hits: Number(r.hits), mb: Math.round(Number(r.bytes) / MB), limit_mb: limit, percent: pct(Number(r.bytes) / MB, limit) };
      }),
    };
  });

  app.get(`${base}/process-log`, async (req) => {
    const user = requirePerm(req, 'metrics.view');
    const q = listQuery(req);
    const f = parse(z.object({ date: z.string().max(10).optional(), username: z.string().max(40).optional() }), req.query, req);
    if (f.date !== undefined && !isDay(f.date)) throw httpError.badRequest(msg('Tanggal tidak valid. Gunakan format TTTT-BB-HH.', 'Invalid date. Use the format YYYY-MM-DD.'));
    const date = f.date ?? today();
    const scope = accountScope(user, 'a');
    const where = [`l.day = ?`, `l.account_id IN (SELECT a.id FROM accounts a WHERE ${scope.where})`];
    const params: (string | number)[] = [date, ...(scope.params as (string | number)[])];
    if (f.username) {
      where.push('l.username = ?');
      params.push(f.username);
    }
    if (q.search) {
      where.push("l.command LIKE ? ESCAPE '\\'");
      params.push(likeTerm(q.search));
    }
    const sortCol = { cpu: 'cpu_avg', max: 'cpu_max', mem: 'mem_max', samples: 'samples' }[q.sort] ?? 'cpu_avg';
    const page = paginate(
      `SELECT l.username, l.account_id, l.command, COUNT(*) samples, ROUND(AVG(l.cpu), 1) cpu_avg, ROUND(MAX(l.cpu), 1) cpu_max, ROUND(MAX(l.mem_mb), 1) mem_max, MAX(l.ts) last_ts
       FROM metrics_proc_log l WHERE ${where.join(' AND ')} GROUP BY l.username, l.account_id, l.command`,
      params, { page: q.page, perPage: q.perPage, orderBy: `${sortCol} ${q.sort ? q.order : 'DESC'}, l.username` },
    );
    return { date, ...page };
  });

  // ------------------------------------------------------------ maintenance + settings
  // both run as jobs (202 + job); a second call while one is queued/running returns that job
  app.post(`${base}/ingest`, async (req, reply) => {
    const user = requireRole(req, 'super_admin');
    reply.code(202);
    const running = activeJob('metrics.ingest', null);
    if (running) return { job: running };
    const job = newJob('metrics.ingest', {}, { title: 'Baca log akses semua situs', accountId: null, userId: user.id });
    audit(req, 'metrics.ingest', { details: { job: job.id } });
    return { job };
  });

  app.post(`${base}/usage/refresh`, async (req, reply) => {
    const user = requireRole(req, 'super_admin');
    reply.code(202);
    const running = activeJob('metrics.usage_refresh', null);
    if (running) return { job: running };
    const job = newJob('metrics.usage_refresh', {}, { title: 'Perbarui penggunaan disk & bandwidth semua akun', accountId: null, userId: user.id });
    audit(req, 'metrics.usage_refresh', { details: { job: job.id } });
    return { job };
  });

  app.get(`${base}/settings`, async (req) => {
    requireRole(req, 'super_admin');
    return metricsSettings();
  });

  app.put(`${base}/settings`, async (req) => {
    requireRole(req, 'super_admin');
    const body = parse(
      z.object({
        sim_traffic: zBool.optional(),
        sample_days: z.coerce.number().int().min(7).max(90).optional(),
        notify_limits: zBool.optional(),
        ingest_max_mb: z.coerce.number().int().min(1).max(512).optional(),
      }).strict(),
      req.body,
      req,
    );
    const t = (v: unknown) => v === true || v === 1 || v === '1' || v === 'true';
    const patch: Partial<MetricsSettings> = {};
    if (body.sim_traffic !== undefined) patch.sim_traffic = t(body.sim_traffic);
    if (body.notify_limits !== undefined) patch.notify_limits = t(body.notify_limits);
    if (body.sample_days !== undefined) patch.sample_days = body.sample_days;
    if (body.ingest_max_mb !== undefined) patch.ingest_max_mb = body.ingest_max_mb;
    patchSetting<MetricsSettings>('metrics', patch);
    audit(req, 'metrics.settings', { details: patch });
    return metricsSettings();
  });
}
