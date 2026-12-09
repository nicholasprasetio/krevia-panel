/**
 * Audit log and command log.
 *   GET    /api/admin/audit                 staff (permission settings.logs; resellers see their own scope)
 *   GET    /api/admin/audit/export          CSV, same filters
 *   GET    /api/admin/audit/actions         distinct actions for the filter dropdown
 *   GET    /api/admin/audit/:id
 *   GET    /api/admin/command-log           super admin
 *   GET    /api/admin/command-log/export    CSV
 *   GET    /api/admin/command-log/stats
 *   GET    /api/admin/command-log/:id
 *   DELETE /api/admin/command-log           prune (?olderThanDays=)
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { audit } from '../../core/audit.ts';
import { isStaff, requirePerm, requireRole, requireUser } from '../../core/auth.ts';
import { all, get, json, run, scalar } from '../../core/db.ts';
import { httpError, likeTerm, parse } from '../../core/http.ts';
import type { SessionUser } from '../../core/types.ts';
import { sqlDate } from '../../core/util.ts';
import { bool, idParam, commandLine, dayEnd, dayStart, m, pageMeta, redact, redactArgs, toCsv, tr, truncate, zDay, zPage } from './common.ts';

const EXPORT_LIMIT = 100_000;

// ---------------------------------------------------------------- audit
/** Super admin sees everything; a reseller sees own actions, own customers' actions and everything on own accounts. */
export function auditScope(user: SessionUser): { where: string; params: number[] } {
  if (user.role === 'super_admin') return { where: '1=1', params: [] };
  return {
    where: '(l.user_id = ? OR l.account_id IN (SELECT id FROM accounts WHERE reseller_id = ?) OR l.user_id IN (SELECT id FROM users WHERE parent_id = ?))',
    params: [user.id, user.id, user.id],
  };
}

const auditQuery = z.object({
  ...zPage,
  search: z.string().trim().max(120).optional(),
  q: z.string().trim().max(120).optional(),
  user: z.string().trim().max(64).optional(),
  userId: z.coerce.number().int().positive().optional(),
  action: z.string().trim().max(80).optional(),
  accountId: z.coerce.number().int().positive().optional(),
  target: z.string().trim().max(200).optional(),
  ip: z.string().trim().max(64).optional(),
  from: zDay.optional(),
  to: zDay.optional(),
  sort: z.enum(['id', 'created_at', 'action', 'username']).default('id'),
  order: z.enum(['asc', 'desc', 'ASC', 'DESC']).default('desc'),
});

function auditFilter(user: SessionUser, q: z.infer<typeof auditQuery>) {
  const scope = auditScope(user);
  const where = [scope.where];
  const params: (string | number)[] = [...scope.params];
  const term = q.search || q.q;
  if (term) {
    const t = likeTerm(term);
    where.push("(l.action LIKE ? ESCAPE '\\' OR l.target LIKE ? ESCAPE '\\' OR l.username LIKE ? ESCAPE '\\' OR l.ip LIKE ? ESCAPE '\\' OR l.details LIKE ? ESCAPE '\\')");
    params.push(t, t, t, t, t);
  }
  if (q.user) {
    where.push("l.username LIKE ? ESCAPE '\\'");
    params.push(likeTerm(q.user));
  }
  if (q.userId) {
    where.push('l.user_id = ?');
    params.push(q.userId);
  }
  if (q.action) {
    where.push("(l.action = ? OR l.action LIKE ? ESCAPE '\\')");
    params.push(q.action.replace(/\.?\*?$/, ''), `${likeTerm(q.action.replace(/\.?\*?$/, '')).slice(1, -1)}.%`);
  }
  if (q.accountId) {
    where.push('l.account_id = ?');
    params.push(q.accountId);
  }
  if (q.target) {
    where.push("l.target LIKE ? ESCAPE '\\'");
    params.push(likeTerm(q.target));
  }
  if (q.ip) {
    where.push("l.ip LIKE ? ESCAPE '\\'");
    params.push(likeTerm(q.ip));
  }
  if (q.from) {
    where.push('l.created_at >= ?');
    params.push(dayStart(q.from));
  }
  if (q.to) {
    where.push('l.created_at <= ?');
    params.push(dayEnd(q.to));
  }
  return { where: where.join(' AND '), params };
}

const AUDIT_SELECT = `SELECT l.id, l.user_id, l.username, l.impersonator_id, l.account_id, a.username AS account_username, l.action, l.target, l.details, l.ip, l.created_at
  FROM audit_log l LEFT JOIN accounts a ON a.id = l.account_id`;
const AUDIT_SORT: Record<string, string> = { id: 'l.id', created_at: 'l.created_at', action: 'l.action', username: 'l.username' };

function auditItem(r: Record<string, any>) {
  return { ...r, details: redact(json(r.details, {})) }; // defence in depth: rows written by other paths are scrubbed on read too
}

function staffLogs(req: FastifyRequest): SessionUser {
  const user = requireUser(req);
  if (!isStaff(user)) throw httpError.forbidden();
  return requirePerm(req, 'settings.logs');
}

// ---------------------------------------------------------------- command log
const commandQuery = z.object({
  ...zPage,
  search: z.string().trim().max(120).optional(),
  q: z.string().trim().max(120).optional(),
  command: z.string().trim().max(64).optional(),
  accountId: z.coerce.number().int().positive().optional(),
  simulated: z.enum(['0', '1', 'true', 'false']).optional(),
  failed: z.enum(['0', '1', 'true', 'false']).optional(),
  from: zDay.optional(),
  to: zDay.optional(),
  sort: z.enum(['id', 'created_at', 'command', 'duration_ms']).default('id'),
  order: z.enum(['asc', 'desc', 'ASC', 'DESC']).default('desc'),
});

function commandFilter(q: z.infer<typeof commandQuery>) {
  const where: string[] = ['1=1'];
  const params: (string | number)[] = [];
  const term = q.search || q.q;
  if (term) {
    const t = likeTerm(term);
    where.push("(c.command LIKE ? ESCAPE '\\' OR c.args LIKE ? ESCAPE '\\' OR c.output LIKE ? ESCAPE '\\')");
    params.push(t, t, t);
  }
  if (q.command) {
    where.push('c.command = ?');
    params.push(q.command);
  }
  if (q.accountId) {
    where.push('c.account_id = ?');
    params.push(q.accountId);
  }
  if (q.simulated !== undefined) {
    where.push('c.simulated = ?');
    params.push(bool(q.simulated) ? 1 : 0);
  }
  if (q.failed !== undefined) where.push(bool(q.failed) ? 'c.exit_code != 0' : 'c.exit_code = 0');
  if (q.from) {
    where.push('c.created_at >= ?');
    params.push(dayStart(q.from));
  }
  if (q.to) {
    where.push('c.created_at <= ?');
    params.push(dayEnd(q.to));
  }
  return { where: where.join(' AND '), params };
}

const CMD_SELECT = 'SELECT c.*, a.username AS account_username FROM system_commands c LEFT JOIN accounts a ON a.id = c.account_id';

function commandItem(r: Record<string, any>, full: boolean) {
  const args = redactArgs(json<string[]>(r.args, []));
  return {
    id: r.id,
    account_id: r.account_id,
    account_username: r.account_username ?? null,
    command: r.command,
    args,
    line: commandLine(r.command, args),
    exit_code: r.exit_code,
    ok: r.exit_code === 0,
    output: full ? (r.output ?? '') : truncate(r.output, 300),
    simulated: bool(r.simulated),
    duration_ms: r.duration_ms,
    created_at: r.created_at,
  };
}

export function registerLogs(app: FastifyInstance) {
  // ------------------------------------------------------------ audit
  app.get('/admin/audit', async (req) => {
    const user = staffLogs(req);
    const q = parse(auditQuery, req.query, req);
    const f = auditFilter(user, q);
    const total = Number(scalar(`SELECT COUNT(*) FROM audit_log l WHERE ${f.where}`, ...f.params));
    const dir = q.order.toUpperCase() === 'ASC' ? 'ASC' : 'DESC';
    const rows = all(`${AUDIT_SELECT} WHERE ${f.where} ORDER BY ${AUDIT_SORT[q.sort]} ${dir}, l.id ${dir} LIMIT ? OFFSET ?`, ...f.params, q.perPage, (q.page - 1) * q.perPage);
    return { items: rows.map(auditItem), ...pageMeta(total, q.page, q.perPage) };
  });

  app.get('/admin/audit/actions', async (req) => {
    const user = staffLogs(req);
    const scope = auditScope(user);
    const rows = all<{ action: string; n: number }>(`SELECT l.action, COUNT(*) n FROM audit_log l WHERE ${scope.where} GROUP BY l.action ORDER BY l.action LIMIT 1000`, ...scope.params);
    const groups = new Map<string, number>();
    for (const r of rows) groups.set(r.action.split('.')[0], (groups.get(r.action.split('.')[0]) ?? 0) + r.n);
    return { items: rows, groups: [...groups].map(([group, count]) => ({ group, count })) };
  });

  app.get('/admin/audit/export', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const user = staffLogs(req);
    const q = parse(auditQuery, req.query, req);
    const f = auditFilter(user, q);
    const total = Number(scalar(`SELECT COUNT(*) FROM audit_log l WHERE ${f.where}`, ...f.params));
    const rows = all<Record<string, any>>(`${AUDIT_SELECT} WHERE ${f.where} ORDER BY l.id DESC LIMIT ${EXPORT_LIMIT}`, ...f.params);
    audit(req, 'settings.audit.export', { target: 'audit_log', details: { rows: rows.length, truncated: total > EXPORT_LIMIT } });
    const csv = toCsv(
      ['id', 'waktu_utc', 'pengguna', 'user_id', 'impersonator_id', 'akun', 'aksi', 'target', 'ip', 'detail'],
      rows.map((r) => [r.id, r.created_at, r.username, r.user_id, r.impersonator_id, r.account_username, r.action, r.target, r.ip, r.details]),
    );
    reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="log-aktivitas-${sqlDate().slice(0, 10)}.csv"`)
      .header('x-total-rows', String(total))
      .header('x-truncated', total > EXPORT_LIMIT ? '1' : '0')
      .header('cache-control', 'no-store');
    return reply.send(csv);
  });

  app.get('/admin/audit/:id', async (req) => {
    const user = staffLogs(req);
    const scope = auditScope(user);
    const row = get(`${AUDIT_SELECT} WHERE l.id = ? AND ${scope.where}`, idParam(req), ...scope.params);
    if (!row) throw httpError.notFound();
    return auditItem(row);
  });

  // ------------------------------------------------------------ command log
  app.get('/admin/command-log', async (req) => {
    requireRole(req, 'super_admin');
    const q = parse(commandQuery, req.query, req);
    const f = commandFilter(q);
    const total = Number(scalar(`SELECT COUNT(*) FROM system_commands c WHERE ${f.where}`, ...f.params));
    const dir = q.order.toUpperCase() === 'ASC' ? 'ASC' : 'DESC';
    const rows = all(`${CMD_SELECT} WHERE ${f.where} ORDER BY c.${q.sort} ${dir}, c.id ${dir} LIMIT ? OFFSET ?`, ...f.params, q.perPage, (q.page - 1) * q.perPage);
    return { items: rows.map((r) => commandItem(r, false)), ...pageMeta(total, q.page, q.perPage) };
  });

  app.get('/admin/command-log/stats', async (req) => {
    requireRole(req, 'super_admin');
    const day = sqlDate(new Date(Date.now() - 86400_000));
    return {
      total: Number(scalar('SELECT COUNT(*) FROM system_commands')),
      last_24h: Number(scalar('SELECT COUNT(*) FROM system_commands WHERE created_at >= ?', day)),
      failed_24h: Number(scalar('SELECT COUNT(*) FROM system_commands WHERE created_at >= ? AND exit_code != 0', day)),
      simulated: Number(scalar('SELECT COUNT(*) FROM system_commands WHERE simulated = 1')),
      real: Number(scalar('SELECT COUNT(*) FROM system_commands WHERE simulated = 0')),
      top_commands: all('SELECT command, COUNT(*) n, SUM(CASE WHEN exit_code != 0 THEN 1 ELSE 0 END) failed FROM system_commands GROUP BY command ORDER BY n DESC LIMIT 15'),
      oldest: scalar<string | null>('SELECT MIN(created_at) FROM system_commands'),
    };
  });

  app.get('/admin/command-log/export', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    requireRole(req, 'super_admin');
    const q = parse(commandQuery, req.query, req);
    const f = commandFilter(q);
    const total = Number(scalar(`SELECT COUNT(*) FROM system_commands c WHERE ${f.where}`, ...f.params));
    const rows = all<Record<string, any>>(`${CMD_SELECT} WHERE ${f.where} ORDER BY c.id DESC LIMIT ${EXPORT_LIMIT}`, ...f.params).map((r) => commandItem(r, true));
    audit(req, 'settings.command_log.export', { target: 'system_commands', details: { rows: rows.length } });
    const csv = toCsv(
      ['id', 'waktu_utc', 'akun', 'perintah', 'exit_code', 'simulasi', 'durasi_ms', 'keluaran'],
      rows.map((r) => [r.id, r.created_at, r.account_username, r.line, r.exit_code, r.simulated ? 'ya' : 'tidak', r.duration_ms, r.output]),
    );
    reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="log-perintah-${sqlDate().slice(0, 10)}.csv"`)
      .header('x-total-rows', String(total))
      .header('cache-control', 'no-store');
    return reply.send(csv);
  });

  app.get('/admin/command-log/:id', async (req) => {
    requireRole(req, 'super_admin');
    const row = get(`${CMD_SELECT} WHERE c.id = ?`, idParam(req));
    if (!row) throw httpError.notFound();
    return commandItem(row, true);
  });

  app.delete('/admin/command-log', async (req) => {
    requireRole(req, 'super_admin');
    const q = parse(z.object({ olderThanDays: z.coerce.number().int().min(0).max(3650).default(30) }), req.query, req);
    const res = run('DELETE FROM system_commands WHERE created_at <= ?', sqlDate(new Date(Date.now() - q.olderThanDays * 86400_000)));
    audit(req, 'settings.command_log.prune', { target: 'system_commands', details: { deleted: res.changes, older_than_days: q.olderThanDays } });
    return { ok: true, deleted: res.changes, message: tr(req, m(`${res.changes} catatan perintah dihapus.`, `${res.changes} command records deleted.`)) };
  });
}

