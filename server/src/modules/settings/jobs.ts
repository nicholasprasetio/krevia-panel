/**
 * Background job administration.
 *   GET    /api/admin/jobs               list + status summary   (staff, permission settings.logs)
 *   GET    /api/admin/jobs/types
 *   GET    /api/admin/jobs/:id           detail with log
 *   POST   /api/admin/jobs/:id/retry     failed/cancelled -> new queued job (202)
 *   POST   /api/admin/jobs/:id/cancel    queued -> cancelled
 *   DELETE /api/admin/jobs               prune finished jobs (super admin)
 * Resellers only see/handle jobs they started or that belong to their accounts.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { audit } from '../../core/audit.ts';
import { isStaff, loadAccount, requirePerm, requireRole, requireUser } from '../../core/auth.ts';
import { all, get, json, run, scalar } from '../../core/db.ts';
import { httpError, likeTerm, parse } from '../../core/http.ts';
import { enqueue, getJob, type JobRow } from '../../core/jobs.ts';
import type { SessionUser } from '../../core/types.ts';
import { sqlDate } from '../../core/util.ts';
import { dayEnd, dayStart, idParam, m, pageMeta, redact, tr, zDay, zPage } from './common.ts';

export function jobScope(user: SessionUser): { where: string; params: number[] } {
  if (user.role === 'super_admin') return { where: '1=1', params: [] };
  return { where: '(j.user_id = ? OR j.account_id IN (SELECT id FROM accounts WHERE reseller_id = ?))', params: [user.id, user.id] };
}

const jobQuery = z.object({
  ...zPage,
  search: z.string().trim().max(120).optional(),
  q: z.string().trim().max(120).optional(),
  status: z.enum(['queued', 'running', 'done', 'failed', 'cancelled']).optional(),
  type: z.string().trim().max(80).optional(),
  accountId: z.coerce.number().int().positive().optional(),
  from: zDay.optional(),
  to: zDay.optional(),
});

function staffJobs(req: FastifyRequest): SessionUser {
  const user = requireUser(req);
  if (!isStaff(user)) throw httpError.forbidden();
  return requirePerm(req, 'settings.logs');
}

function listItem(r: Record<string, any>) {
  return {
    id: r.id,
    type: r.type,
    title: r.title,
    status: r.status,
    progress: r.progress,
    message: r.message,
    error: r.error,
    account_id: r.account_id,
    account_username: r.account_username ?? null,
    user_id: r.user_id,
    username: r.username ?? null,
    created_at: r.created_at,
    started_at: r.started_at,
    finished_at: r.finished_at,
    duration_seconds: r.started_at && r.finished_at ? Math.max(0, Math.round((Date.parse(`${r.finished_at.replace(' ', 'T')}Z`) - Date.parse(`${r.started_at.replace(' ', 'T')}Z`)) / 1000)) : null,
    can_retry: r.status === 'failed' || r.status === 'cancelled',
    can_cancel: r.status === 'queued',
  };
}

const SELECT = `SELECT j.*, a.username AS account_username, u.username AS username FROM jobs j
  LEFT JOIN accounts a ON a.id = j.account_id LEFT JOIN users u ON u.id = j.user_id`;

function loadScoped(req: FastifyRequest, user: SessionUser) {
  const scope = jobScope(user);
  const row = get<Record<string, any>>(`${SELECT} WHERE j.id = ? AND ${scope.where}`, idParam(req), ...scope.params);
  if (!row) throw httpError.notFound(m('Tugas tidak ditemukan.', 'Job not found.'));
  return row;
}

export function registerJobs(app: FastifyInstance) {
  app.get('/admin/jobs', async (req) => {
    const user = staffJobs(req);
    const q = parse(jobQuery, req.query, req);
    const scope = jobScope(user);
    const where = [scope.where];
    const params: (string | number)[] = [...scope.params];
    const term = q.search || q.q;
    if (term) {
      where.push("(j.title LIKE ? ESCAPE '\\' OR j.type LIKE ? ESCAPE '\\' OR j.message LIKE ? ESCAPE '\\' OR j.error LIKE ? ESCAPE '\\')");
      const t = likeTerm(term);
      params.push(t, t, t, t);
    }
    if (q.type) {
      where.push('j.type = ?');
      params.push(q.type);
    }
    if (q.accountId) {
      where.push('j.account_id = ?');
      params.push(q.accountId);
    }
    if (q.from) {
      where.push('j.created_at >= ?');
      params.push(dayStart(q.from));
    }
    if (q.to) {
      where.push('j.created_at <= ?');
      params.push(dayEnd(q.to));
    }
    const base = where.join(' AND ');
    const summaryRows = all<{ status: string; n: number }>(`SELECT j.status, COUNT(*) n FROM jobs j WHERE ${base} GROUP BY j.status`, ...params);
    const summary: Record<string, number> = { queued: 0, running: 0, done: 0, failed: 0, cancelled: 0 };
    for (const r of summaryRows) summary[r.status] = r.n;
    const filtered = q.status ? `${base} AND j.status = ?` : base;
    const fparams = q.status ? [...params, q.status] : params;
    const total = Number(scalar(`SELECT COUNT(*) FROM jobs j WHERE ${filtered}`, ...fparams));
    const rows = all(`${SELECT} WHERE ${filtered} ORDER BY j.id DESC LIMIT ? OFFSET ?`, ...fparams, q.perPage, (q.page - 1) * q.perPage);
    return { items: rows.map(listItem), summary, ...pageMeta(total, q.page, q.perPage) };
  });

  app.get('/admin/jobs/types', async (req) => {
    const user = staffJobs(req);
    const scope = jobScope(user);
    return { items: all(`SELECT j.type, COUNT(*) n FROM jobs j WHERE ${scope.where} GROUP BY j.type ORDER BY j.type`, ...scope.params) };
  });

  app.get('/admin/jobs/:id', async (req) => {
    const user = staffJobs(req);
    const row = loadScoped(req, user);
    return { ...listItem(row), log: row.log, payload: redact(json(row.payload, {})), result: redact(json(row.result, null)) };
  });

  app.post('/admin/jobs/:id/retry', async (req, reply) => {
    const user = staffJobs(req);
    const row = loadScoped(req, user);
    if (row.status !== 'failed' && row.status !== 'cancelled') {
      throw httpError.conflict(m('Hanya tugas yang gagal atau dibatalkan yang dapat diulang.', 'Only failed or cancelled jobs can be retried.'));
    }
    // A job of an existing account may only be re-run while the caller may still write to it (scope, suspension 423, read-only token).
    if (row.account_id && get('SELECT id FROM accounts WHERE id = ?', row.account_id)) loadAccount(req, row.account_id, { write: true });
    const id = enqueue(row.type, json(row.payload, {}), { title: row.title ?? undefined, accountId: row.account_id, userId: user.id });
    audit(req, 'settings.job.retry', { accountId: row.account_id, target: String(row.id), details: { type: row.type, new_job: id } });
    reply.code(202);
    return { job: getJob(id), retry_of: row.id, message: tr(req, m('Tugas dijadwalkan ulang.', 'The job was queued again.')) };
  });

  app.post('/admin/jobs/:id/cancel', async (req) => {
    const user = staffJobs(req);
    const row = loadScoped(req, user);
    if (row.status === 'running') {
      throw httpError.conflict(m('Tugas sedang berjalan dan belum dapat dihentikan. Tunggu sampai selesai.', 'The job is running and cannot be stopped yet. Wait until it finishes.'));
    }
    if (row.status !== 'queued') throw httpError.conflict(m('Tugas ini sudah selesai.', 'This job has already finished.'));
    const res = run("UPDATE jobs SET status = 'cancelled', message = ?, finished_at = ? WHERE id = ? AND status = 'queued'", 'Dibatalkan oleh admin', sqlDate(), row.id);
    if (!res.changes) throw httpError.conflict(m('Tugas baru saja dimulai dan tidak dapat dibatalkan.', 'The job has just started and can no longer be cancelled.'));
    audit(req, 'settings.job.cancel', { accountId: row.account_id, target: String(row.id), details: { type: row.type } });
    return { ok: true, job: getJob(row.id) };
  });

  app.delete('/admin/jobs', async (req) => {
    requireRole(req, 'super_admin');
    const q = parse(z.object({ olderThanDays: z.coerce.number().int().min(0).max(3650).default(30), status: z.enum(['done', 'failed', 'cancelled']).optional() }), req.query, req);
    const cutoff = sqlDate(new Date(Date.now() - q.olderThanDays * 86400_000));
    const res = q.status
      ? run('DELETE FROM jobs WHERE status = ? AND COALESCE(finished_at, created_at) <= ?', q.status, cutoff)
      : run("DELETE FROM jobs WHERE status IN ('done', 'failed', 'cancelled') AND COALESCE(finished_at, created_at) <= ?", cutoff);
    audit(req, 'settings.job.prune', { target: 'jobs', details: { deleted: res.changes, older_than_days: q.olderThanDays, status: q.status ?? 'finished' } });
    return { ok: true, deleted: res.changes };
  });
}

export type { JobRow };
