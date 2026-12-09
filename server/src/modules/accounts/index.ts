/**
 * accounts — hosting accounts & packages.
 *
 * Customer area (any role, scoped by accountScope):
 *   GET  /api/accounts                       own account list
 *   GET  /api/accounts/:accountId            account contract (docs/MODULE_GUIDE.md section 3)
 *   POST /api/accounts/:accountId/password   change hosting (system/FTP/SSH) password
 * Admin area (WHM-like): /api/admin/accounts/…  and  /api/admin/packages/…   (see admin.ts, packages.ts)
 * Provisioning is delegated to core/provision.ts; this module adds validation, reseller limits and package rules.
 */
import { accountScope, loadAccount, requireUser } from '../../core/auth.ts';
import { all, paginate } from '../../core/db.ts';
import { listQuery, sortColumn } from '../../core/http.ts';
import { defineModule, readSchema } from '../../core/modules.ts';
import { registerSearchProvider } from '../../core/search.ts';
import { registerAdminAccountRoutes } from './admin.ts';
import { changeSystemPassword } from './password.ts';
import { registerPackageRoutes } from './packages.ts';
import { seedAccounts } from './seed.ts';
import { ACCOUNT_SORTS, buildAccountContract, listAccountsSql, reapplyPackage, serializeListItem } from './service.ts';

registerSearchProvider('accounts', (user, q) => {
  const term = q.trim();
  if (term.length < 2) return [];
  const like = `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const scope = accountScope(user, 'a');
  const rows = all<{ id: number; username: string; primary_domain: string; status: string; owner_name: string; package_name: string | null }>(
    `SELECT a.id, a.username, a.primary_domain, a.status, o.name AS owner_name, p.name AS package_name
     FROM accounts a JOIN users o ON o.id = a.owner_id LEFT JOIN packages p ON p.id = a.package_id
     WHERE ${scope.where} AND (a.username LIKE ? ESCAPE '\\' OR a.primary_domain LIKE ? ESCAPE '\\' OR o.name LIKE ? ESCAPE '\\' OR o.username LIKE ? ESCAPE '\\'
       OR EXISTS (SELECT 1 FROM domains d WHERE d.account_id = a.id AND d.name LIKE ? ESCAPE '\\'))
     ORDER BY a.primary_domain LIMIT 8`,
    ...scope.params, like, like, like, like, like,
  );
  const staff = user.role !== 'customer';
  return rows.map((r) => ({
    type: 'account',
    title: r.primary_domain,
    subtitle: [r.username, r.package_name, staff ? r.owner_name : null, r.status === 'suspended' ? 'ditangguhkan' : null].filter(Boolean).join(' · '),
    url: staff ? `/admin/accounts/${r.id}` : `/hosting/${r.id}`,
  }));
});

registerSearchProvider('packages', (user, q) => {
  if (user.role === 'customer') return [];
  const term = q.trim();
  if (term.length < 2) return [];
  const like = `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const rows =
    user.role === 'super_admin'
      ? all<{ id: number; name: string; disk_mb: number; owner_id: number | null }>("SELECT id, name, disk_mb, owner_id FROM packages WHERE name LIKE ? ESCAPE '\\' ORDER BY name LIMIT 6", like)
      : all<{ id: number; name: string; disk_mb: number; owner_id: number | null }>(
          "SELECT id, name, disk_mb, owner_id FROM packages WHERE name LIKE ? ESCAPE '\\' AND (owner_id = ? OR (owner_id IS NULL AND is_public = 1)) ORDER BY name LIMIT 6",
          like, user.id,
        );
  const allowed = user.role === 'admin' ? ((user.limits?.allowed_packages ?? []) as number[]) : [];
  return rows.filter((r) => user.role !== 'admin' || allowed.length === 0 || allowed.includes(r.id) || r.owner_id === user.id).map((r) => ({
    type: 'package',
    title: r.name,
    subtitle: r.disk_mb > 0 ? `Paket hosting · ${r.disk_mb} MB` : 'Paket hosting · disk tanpa batas',
    url: `/admin/packages/${r.id}`,
  }));
});

export default defineModule({
  name: 'accounts',
  order: 10,
  schema: readSchema(import.meta.url),

  async routes(app) {
    // ------------------------------------------------------------------ customer area
    app.get('/accounts', async (req) => {
      const user = requireUser(req);
      const q = listQuery(req);
      const qs = req.query as Record<string, string | undefined>;
      const scope = accountScope(user, 'a');
      // an API token bound to one account only ever sees that account
      const tokenAccount = req.apiToken?.account_id;
      if (tokenAccount) scope.where = `(${scope.where}) AND a.id = ${Number(tokenAccount)}`;
      const { sql, params } = listAccountsSql(scope, {
        search: q.search,
        status: q.status,
        packageId: Number(qs.package_id) || undefined,
      });
      const sort = sortColumn(q.sort, ACCOUNT_SORTS, 'a.primary_domain');
      const res = paginate(sql, params as any[], { page: q.page, perPage: q.perPage, orderBy: `${sort} ${q.order}, a.id ASC` });
      return { ...res, items: res.items.map(serializeListItem) };
    });

    app.get('/accounts/:accountId', async (req) => {
      const account = loadAccount(req, (req.params as any).accountId);
      return buildAccountContract(account);
    });

    app.post('/accounts/:accountId/password', { config: { rateLimit: { max: 30, timeWindow: '15 minutes' } } }, async (req) => {
      const account = loadAccount(req, (req.params as any).accountId, { write: true });
      return changeSystemPassword(req, account);
    });

    // ------------------------------------------------------------------ admin area
    registerPackageRoutes(app);
    registerAdminAccountRoutes(app);
  },

  jobs: {
    'accounts.package.reapply': async (ctx) => {
      ctx.progress(5, 'Menerapkan paket ke akun…');
      const result = await reapplyPackage(Number(ctx.payload.packageId));
      ctx.log(`Berhasil: ${result.applied}, gagal: ${result.failed.length}`);
      for (const f of result.failed) ctx.log(`Akun #${f.id}: ${f.error}`);
      ctx.progress(100, 'Selesai');
      return result;
    },
  },

  seed: seedAccounts,
});
