/**
 * domains — Domains, redirects & maintenance mode.
 *
 * Builds on core provision.ts (createDomain/updateDomain/deleteDomain) and core webserver.ts (force HTTPS, www mode,
 * suspended page). This module adds: the hosting/admin REST API, redirects + maintenance mode as an nginx vhost
 * contributor, the domain security blocklist, served-check probes and moving domains between accounts.
 */
import { accountScope, isStaff } from '../../core/auth.ts';
import { all, run, scalar } from '../../core/db.ts';
import { registerUsageProvider } from '../../core/features.ts';
import { defineModule, readSchema } from '../../core/modules.ts';
import { registerSearchProvider } from '../../core/search.ts';
import { registerVhostContributor, type VhostFragment } from '../../core/webserver.ts';
import { maintenanceFragment, readMaintenance } from './maintenance.ts';
import { renderRedirects, type RedirectRow } from './redirects.ts';
import { registerAdminRoutes } from './routes-admin.ts';
import { registerHostingRoutes } from './routes-hosting.ts';
import { loadBuiltinBlocklist } from './security.ts';
import { seedDomains } from './seed.ts';

export { assertDomainAllowed, assertDomainAssignable, assertNotUnderForeignDomain, checkDomainBlocked } from './security.ts';

registerUsageProvider('redirects', (a) => Number(scalar('SELECT COUNT(*) FROM domain_redirects WHERE account_id = ?', a.id)));

/** Maintenance mode + redirects for every site (primary/addon/subdomain; aliases contribute their redirect rules). */
registerVhostContributor(
  'domains',
  (ctx) => {
    const fragment: VhostFragment = {};
    const maintenance = readMaintenance(ctx.settings);
    if (maintenance.enabled) {
      const m = maintenanceFragment(ctx.domain.id, ctx.domain.name, maintenance);
      Object.assign(fragment, m);
    }
    const ids = [ctx.domain.id, ...ctx.aliases.map((a) => a.id)];
    const rules = all<RedirectRow>(
      `SELECT * FROM domain_redirects WHERE enabled = 1 AND domain_id IN (${ids.map(() => '?').join(',')})`,
      ...ids,
    );
    const lines = renderRedirects(rules, [ctx.domain, ...ctx.aliases]);
    if (lines.length) fragment.server = [...(fragment.server ?? []), ...lines];
    return fragment.server || fragment.top || fragment.locations ? fragment : null;
  },
  50,
);

registerSearchProvider('domains', (user, q) => {
  const scope = accountScope(user, 'a');
  const term = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const rows = all<{ id: number; name: string; type: string; account_id: number; username: string }>(
    `SELECT d.id, d.name, d.type, d.account_id, a.username FROM domains d JOIN accounts a ON a.id = d.account_id
     WHERE ${scope.where} AND d.name LIKE ? ESCAPE '\\' ORDER BY d.name LIMIT 10`,
    ...scope.params,
    term,
  );
  return rows.map((r) => ({
    type: 'domain',
    title: r.name,
    subtitle: `${r.type} · ${r.username}`,
    url: isStaff(user) ? `/admin/domains?search=${encodeURIComponent(r.name)}` : `/hosting/${r.account_id}/domains`,
  }));
});

export default defineModule({
  name: 'domains',
  order: 150,
  schema: readSchema(import.meta.url),
  features: [
    { key: 'domains', group: 'domains', label: { id: 'Domain addon', en: 'Addon domains' }, description: { id: 'Tambah domain lain ke akun hosting.', en: 'Add more domains to the hosting account.' } },
    { key: 'subdomains', group: 'domains', label: { id: 'Subdomain', en: 'Subdomains' } },
    { key: 'aliases', group: 'domains', label: { id: 'Alias domain', en: 'Domain aliases' }, description: { id: 'Domain parkir yang menampilkan situs yang sama.', en: 'Parked domains that show the same site.' } },
    { key: 'redirects', group: 'domains', label: { id: 'Pengalihan (redirect)', en: 'Redirects' } },
  ],
  permissions: [
    { key: 'domains.manage', group: 'domains', label: { id: 'Lihat & kelola domain pelanggan', en: 'View and manage customer domains' }, default: true },
  ],
  init() {
    loadBuiltinBlocklist();
  },
  routes(app) {
    registerHostingRoutes(app);
    registerAdminRoutes(app);
  },
  hooks: {
    // explicit clean-up (the FK cascade would do it too) so the parent site is re-rendered without the rules
    'domain.deleting': ({ domain }) => {
      run('DELETE FROM domain_redirects WHERE domain_id = ?', domain.id);
    },
    'account.deleting': ({ account }) => {
      run('DELETE FROM domain_redirects WHERE account_id = ?', account.id);
    },
  },
  async seed(ctx) {
    await seedDomains(ctx);
  },
});

