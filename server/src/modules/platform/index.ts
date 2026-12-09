/**
 * Platform endpoints shared by every area of the UI:
 *   GET /api/jobs/:id       background job status (poll until status is done/failed)
 *   GET /api/jobs           recent jobs of the current user (staff: ?accountId= / all)
 *   GET /api/search?q=      global search (command palette)
 *   GET /api/meta/features  feature + reseller permission catalogue (package editor, ACL editor)
 */
import { accountScope, canAccessAccount, isStaff, requireUser } from '../../core/auth.ts';
import { all, get } from '../../core/db.ts';
import { listAdminPermissions, listFeatures } from '../../core/features.ts';
import { httpError } from '../../core/http.ts';
import { getJob, serializeJob, type JobRow } from '../../core/jobs.ts';
import { defineModule } from '../../core/modules.ts';
import { search } from '../../core/search.ts';
import type { AccountRow } from '../../core/types.ts';

function canSeeJob(user: ReturnType<typeof requireUser>, job: JobRow): boolean {
  if (user.role === 'super_admin') return true;
  if (job.user_id === user.id) return true;
  if (job.account_id) {
    const account = get<AccountRow>('SELECT * FROM accounts WHERE id = ?', job.account_id);
    return !!account && canAccessAccount(user, account);
  }
  return false;
}

export default defineModule({
  name: 'platform',
  order: 2,
  async routes(app) {
    app.get('/jobs/:id', async (req) => {
      const user = requireUser(req);
      const job = getJob(Number((req.params as any).id)) as JobRow | undefined;
      if (!job || !canSeeJob(user, job)) throw httpError.notFound();
      return serializeJob(job);
    });

    app.get('/jobs', async (req) => {
      const user = requireUser(req);
      const q = req.query as { accountId?: string; limit?: string };
      const limit = Math.min(100, Math.max(1, Number(q.limit) || 20));
      let rows: JobRow[];
      if (q.accountId) {
        const account = get<AccountRow>('SELECT * FROM accounts WHERE id = ?', Number(q.accountId));
        if (!account || !canAccessAccount(user, account)) throw httpError.notFound();
        rows = all<JobRow>('SELECT * FROM jobs WHERE account_id = ? ORDER BY id DESC LIMIT ?', account.id, limit);
      } else if (user.role === 'super_admin') {
        rows = all<JobRow>('SELECT * FROM jobs ORDER BY id DESC LIMIT ?', limit);
      } else if (isStaff(user)) {
        const scope = accountScope(user, 'a');
        rows = all<JobRow>(
          `SELECT j.* FROM jobs j WHERE j.user_id = ? OR j.account_id IN (SELECT a.id FROM accounts a WHERE ${scope.where}) ORDER BY j.id DESC LIMIT ?`,
          user.id, ...scope.params, limit,
        );
      } else {
        rows = all<JobRow>(
          'SELECT * FROM jobs WHERE user_id = ? OR account_id IN (SELECT id FROM accounts WHERE owner_id = ?) ORDER BY id DESC LIMIT ?',
          user.id, user.id, limit,
        );
      }
      return { items: rows.map(serializeJob) };
    });

    app.get('/search', async (req) => {
      const user = requireUser(req);
      const q = String((req.query as any).q ?? '');
      return { items: await search(user, q) };
    });

    app.get('/meta/features', async (req) => {
      requireUser(req);
      return { features: listFeatures(), permissions: listAdminPermissions() };
    });
  },
});
