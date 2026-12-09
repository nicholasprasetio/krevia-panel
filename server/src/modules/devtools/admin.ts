/** devtools — admin (WHM-like) routes: overview, runtimes, settings, all apps, terminal sessions. */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit } from '../../core/audit.ts';
import { accountScope, loadAccount, requirePerm, requireRole } from '../../core/auth.ts';
import { all, get, paginate, scalar } from '../../core/db.ts';
import { httpError, likeTerm, listQuery, parse } from '../../core/http.ts';
import { patchSetting } from '../../core/settings.ts';
import { sys } from '../../core/system.ts';
import type { AccountRow } from '../../core/types.ts';
import { detectRuntimes, presentApp, resetRuntimeCache, startApp, stopApp, type AppRow } from './apps.ts';
import { settings, DEFAULT_SETTINGS } from './common.ts';
import { activeSessions, authorizeRootTerminal, checkOrigin, liveCount, sessionHistory, terminalWsHandler } from './terminal.ts';
import { pid } from './routes-util.ts';

const settingsSchema = z
  .object({
    port_min: z.number().int().min(1024).max(65000),
    port_max: z.number().int().min(1024).max(65535),
    terminal_idle_minutes: z.number().int().min(0).max(1440),
    terminal_max_per_account: z.number().int().min(1).max(20),
    redis_max_mb: z.number().int().min(16).max(65536),
    hook_public_url: z.string().trim().max(300).refine((v) => v === '' || /^https?:\/\/[^\s/]+[^\s]*$/.test(v), 'URL tidak valid').transform((v) => v.replace(/\/+$/, '')),
    hook_local_url: z.string().trim().max(300).refine((v) => v === '' || /^https?:\/\/[^\s/]+[^\s]*$/.test(v), 'URL tidak valid').transform((v) => v.replace(/\/+$/, '')),
    git_timeout_minutes: z.number().int().min(1).max(120),
    deploy_timeout_minutes: z.number().int().min(1).max(240),
    extra_runtimes: z
      .array(
        z.object({
          runtime: z.enum(['node', 'python', 'ruby']),
          version: z.string().regex(/^\d{1,3}(\.\d{1,3}){0,2}$/, 'Versi tidak valid'),
          binary: z.string().regex(/^\/[A-Za-z0-9_./+-]{1,200}$/, 'Jalur biner harus absolut').refine((v) => !v.includes('..'), 'Jalur tidak valid'),
        }),
      )
      .max(20),
  })
  .partial()
  .strict();

export function registerAdminRoutes(app: FastifyInstance) {
  // ------------------------------------------------------------ overview / settings / runtimes
  app.get('/admin/devtools/overview', async (req) => {
    const user = requirePerm(req, 'devtools.manage');
    const scope = accountScope(user, 'a');
    const count = (table: string, extra = '') =>
      Number(scalar(`SELECT COUNT(*) FROM ${table} t JOIN accounts a ON a.id = t.account_id WHERE ${scope.where}${extra}`, ...scope.params));
    return {
      apps: { total: count('devtools_apps'), running: count('devtools_apps', " AND t.status = 'running'"), failed: count('devtools_apps', " AND t.status = 'failed'") },
      repos: { total: count('devtools_repos'), auto_deploy: count('devtools_repos', ' AND t.auto_deploy = 1') },
      cron: { total: count('devtools_cron'), enabled: count('devtools_cron', ' AND t.enabled = 1') },
      redis: { total: count('devtools_redis'), running: count('devtools_redis', " AND t.status = 'running'") },
      terminals: { active: user.role === 'super_admin' ? liveCount() : activeSessions().filter((s) => get('SELECT 1 FROM accounts a WHERE a.id = ? AND ' + scope.where, s.accountId, ...scope.params)).length },
      runtimes: (await detectRuntimes()).length,
    };
  });

  app.get('/admin/devtools/runtimes', async (req) => {
    const user = requirePerm(req, 'devtools.manage');
    const scope = accountScope(user, 'a');
    const q = req.query as Record<string, string>;
    if (q.refresh === '1') resetRuntimeCache();
    const items = await detectRuntimes(q.refresh === '1');
    const usage = all<{ runtime: string; runtime_version: string; n: number }>(
      `SELECT t.runtime, t.runtime_version, COUNT(*) n FROM devtools_apps t JOIN accounts a ON a.id = t.account_id WHERE ${scope.where} GROUP BY t.runtime, t.runtime_version`,
      ...scope.params,
    );
    return {
      items: items.map((r) => ({ ...r, apps: usage.find((u) => u.runtime === r.runtime && u.runtime_version === r.version)?.n ?? 0 })),
      missing: usage.filter((u) => !items.some((r) => r.runtime === u.runtime && r.version === u.runtime_version)).map((u) => ({ runtime: u.runtime, version: u.runtime_version, apps: u.n })),
    };
  });

  app.get('/admin/devtools/settings', async (req) => {
    requireRole(req, 'super_admin');
    return { settings: settings(), defaults: DEFAULT_SETTINGS };
  });

  app.put('/admin/devtools/settings', async (req) => {
    requireRole(req, 'super_admin');
    const body = parse(settingsSchema, req.body, req);
    const next = { ...settings(), ...body };
    if (next.port_min >= next.port_max) {
      throw httpError.badRequest({ id: 'Port awal harus lebih kecil dari port akhir.', en: 'The first port must be lower than the last port.' });
    }
    if (next.port_max - next.port_min < 99) {
      throw httpError.badRequest({ id: 'Rentang port minimal 100 port.', en: 'The port range must contain at least 100 ports.' });
    }
    patchSetting('devtools', body);
    if (body.extra_runtimes) resetRuntimeCache();
    audit(req, 'devtools.settings.update', { target: 'devtools', details: { fields: Object.keys(body) } });
    return { settings: settings() };
  });

  // ------------------------------------------------------------ all apps
  app.get('/admin/devtools/apps', async (req) => {
    const user = requirePerm(req, 'devtools.manage');
    const scope = accountScope(user, 'a');
    const q = listQuery(req);
    const qs = req.query as Record<string, string>;
    const where = [scope.where];
    const params: (string | number)[] = [...scope.params];
    if (q.search) {
      where.push(`(t.name LIKE ? ESCAPE '\\' OR a.username LIKE ? ESCAPE '\\' OR d.name LIKE ? ESCAPE '\\')`);
      params.push(likeTerm(q.search), likeTerm(q.search), likeTerm(q.search));
    }
    if (q.status && ['running', 'stopped', 'failed'].includes(q.status)) {
      where.push('t.status = ?');
      params.push(q.status);
    }
    if (qs.runtime && ['node', 'python', 'ruby'].includes(qs.runtime)) {
      where.push('t.runtime = ?');
      params.push(qs.runtime);
    }
    if (qs.accountId && Number.isInteger(Number(qs.accountId))) {
      where.push('t.account_id = ?');
      params.push(Number(qs.accountId));
    }
    const sorts: Record<string, string> = { name: 't.name COLLATE NOCASE', account: 'a.username', status: 't.status', runtime: 't.runtime', created: 't.created_at' };
    const page = paginate<AppRow & { username: string; d_name: string | null; d_ssl: number | null }>(
      `SELECT t.*, a.username, d.name AS d_name, d.ssl_enabled AS d_ssl FROM devtools_apps t JOIN accounts a ON a.id = t.account_id LEFT JOIN domains d ON d.id = t.domain_id WHERE ${where.join(' AND ')}`,
      params,
      { page: q.page, perPage: q.perPage, orderBy: `${sorts[q.sort] ?? 't.id'} ${q.sort ? q.order : 'DESC'}` },
    );
    return {
      ...page,
      items: page.items.map((a) => ({ ...presentApp(a), account: { id: a.account_id, username: a.username } })),
    };
  });

  for (const action of ['start', 'stop', 'restart'] as const) {
    app.post(`/admin/devtools/apps/:id/${action}`, async (req) => {
      // same gate as POST /accounts/:id/apps/:id/<action> (CODE_EXEC_FEATURES): the app's start command runs as the customer's system user
      requirePerm(req, 'devtools.terminal');
      const row = get<AppRow>('SELECT * FROM devtools_apps WHERE id = ?', pid(req));
      if (!row) throw httpError.notFound();
      const account = loadAccount(req, row.account_id, { write: true }) as AccountRow;
      if (action !== 'stop') {
        if (account.status === 'suspended') throw httpError.suspended();
        if (!row.domain_id) throw httpError.badRequest({ id: 'Domain aplikasi ini sudah dihapus.', en: 'The domain of this application was deleted.' });
      }
      try {
        if (action === 'stop') await stopApp(account, row);
        else await startApp(account, row, action === 'restart' && row.status === 'running' ? 'restart' : 'start');
      } finally {
        audit(req, `devtools.app.${action}`, { accountId: account.id, target: row.name, details: { by: 'admin' } });
      }
      return { ...presentApp(get<AppRow>('SELECT * FROM devtools_apps WHERE id = ?', row.id)!, { account }), account: { id: account.id, username: account.username } };
    });
  }

  // ------------------------------------------------------------ root terminal (super admin) + history
  app.route({
    method: 'GET',
    url: '/admin/terminal',
    preHandler: async (req) => {
      authorizeRootTerminal(req);
      if (req.headers.upgrade?.toLowerCase() === 'websocket') checkOrigin(req);
    },
    handler: async () => ({
      path: '/api/admin/terminal',
      mode: sys.isLinux ? 'linux' : 'sim',
      active: activeSessions(null).length,
      idle_minutes: settings().terminal_idle_minutes,
    }),
    wsHandler: (socket, req) => terminalWsHandler(socket, req),
  });

  app.get('/admin/terminal/sessions', async (req) => {
    requireRole(req, 'super_admin');
    const q = req.query as Record<string, string>;
    if (q.scope === 'all') {
      const lq = listQuery(req);
      const page = paginate<any>('SELECT * FROM devtools_terminal_sessions', [], { page: lq.page, perPage: lq.perPage, orderBy: 'started_at DESC, id DESC' });
      return { ...page, items: page.items.map((s) => ({ ...s, active: activeSessions().some((l) => l.id === s.id) })) };
    }
    return sessionHistory(req, {});
  });

  app.delete('/admin/terminal/sessions/:sessionId', async (req) => {
    requireRole(req, 'super_admin');
    const id = String((req.params as any).sessionId ?? '');
    const s = activeSessions().find((l) => l.id === id);
    if (!s) throw httpError.notFound({ id: 'Sesi terminal tidak aktif.', en: 'The terminal session is not active.' });
    s.close('admin');
    audit(req, 'devtools.terminal.kill', { accountId: s.accountId, target: s.username, details: { session: id } });
    return { ok: true };
  });
}
