/**
 * apps — one-click app installer (Softaculous replacement) + WordPress manager (wp-cli).
 * See docs/api/apps.md. Library files: catalog.ts (built-in catalog, versions), engine.ts (install/upgrade/delete/clone jobs),
 * wp.ts (wp-cli manager), skeleton.ts (sim-mode file skeletons), util.ts (helpers), routes.ts (HTTP), seed.ts (demo data).
 */
import { auditSystem } from '../../core/audit.ts';
import { accountScope } from '../../core/auth.ts';
import { all, run, scalar } from '../../core/db.ts';
import { registerUsageProvider } from '../../core/features.ts';
import { likeTerm } from '../../core/http.ts';
import { defineModule, readSchema } from '../../core/modules.ts';
import { deleteDomain, getDomain } from '../../core/provision.ts';
import { registerSearchProvider } from '../../core/search.ts';
import { registerSettingDefaults } from '../../core/settings.ts';
import { sys } from '../../core/system.ts';
import { refreshLatestVersions } from './catalog.ts';
import { dropDatabase, type DbEngine } from '../databases/service.ts';
import { removeBackups, runClone, runDelete, runInstall, runUpgrade } from './engine.ts';
import { registerAdminRoutes, registerHostingRoutes, withLock } from './routes.ts';
import { seedApps } from './seed.ts';
import { accountOf, AppError, errorText, getInstall, metaOf, touch, type InstallRow } from './util.ts';
import * as W from './wp.ts';

registerSettingDefaults('apps', { latest: { checked_at: null, versions: {} } });
registerUsageProvider('app_installs', (a) => Number(scalar("SELECT COUNT(*) FROM app_installs WHERE account_id = ? AND status <> 'failed'", a.id) ?? 0));

registerSearchProvider('apps', (user, q) => {
  const s = accountScope(user, 'a');
  const rows = all<{ id: number; app: string; domain: string; path: string; title: string; account_id: number; username: string }>(
    `SELECT i.id, i.app, i.domain, i.path, i.title, i.account_id, a.username FROM app_installs i JOIN accounts a ON a.id = i.account_id
     WHERE ${s.where} AND i.staging_of IS NULL AND (i.domain LIKE ? ESCAPE '\\' OR i.title LIKE ? ESCAPE '\\') ORDER BY i.id DESC LIMIT 8`,
    ...s.params, likeTerm(q), likeTerm(q),
  );
  return rows.map((r) => ({ type: 'app', title: r.title || r.app, subtitle: `${r.app} · ${r.domain}${r.path ? '/' + r.path : ''} · ${r.username}`, url: `/hosting/${r.account_id}/apps` }));
});

export default defineModule({
  name: 'apps',
  order: 400,
  schema: readSchema(import.meta.url),
  features: [
    { key: 'app_installer', group: 'apps', label: { id: 'Installer aplikasi (1-klik)', en: 'One-click app installer' }, description: { id: 'Pasang WordPress, Joomla, Drupal, PrestaShop, dan aplikasi web lain dengan satu klik.', en: 'Install WordPress, Joomla, Drupal, PrestaShop and other web apps in one click.' } },
    { key: 'wordpress_manager', group: 'apps', label: { id: 'Manajer WordPress', en: 'WordPress manager' }, description: { id: 'Kelola plugin, tema, pembaruan, login 1-klik, staging, dan mode pemeliharaan WordPress.', en: 'Manage WordPress plugins, themes, updates, one-click login, staging and maintenance mode.' } },
  ],
  permissions: [{ key: 'apps.manage', group: 'apps', label: { id: 'Lihat & kelola instalasi aplikasi pelanggan', en: 'View and manage customer app installations' }, default: true }],
  routes(app) {
    registerHostingRoutes(app);
    registerAdminRoutes(app);
  },
  hooks: {
    // the home folder and the databases are removed by core / the databases module; drop what only this module knows
    'account.deleting': async ({ account }) => {
      for (const r of all<InstallRow>('SELECT * FROM app_installs WHERE account_id = ?', account.id)) {
        await W.purgeLoginTokens(r.id).catch(() => {});
        await removeBackups(null, r.id);
      }
      run('DELETE FROM app_installs WHERE account_id = ?', account.id);
    },
    // the site files are handled by core deleteDomain (deleteFiles); the database of a regular install is kept (it
    // stays visible on the Databases page), the disposable database of a staging copy is dropped
    'domain.deleting': async ({ domain, account }) => {
      for (const r of all<InstallRow>('SELECT * FROM app_installs WHERE domain_id = ?', domain.id)) {
        await W.purgeLoginTokens(r.id).catch(() => {});
        await removeBackups(account, r.id);
        if (r.staging_of && r.db_name && r.db_engine) await dropDatabase(account, r.db_engine as DbEngine, r.db_name, { dropUsers: true });
      }
      run('DELETE FROM app_installs WHERE domain_id = ?', domain.id);
    },
  },
  jobs: {
    'apps.install': (ctx) => runInstall(ctx),
    'apps.upgrade': (ctx) => runUpgrade(ctx),
    'apps.delete': (ctx) => runDelete(ctx),
    'apps.clone': async (ctx) => {
      try {
        return await runClone(ctx);
      } catch (e) {
        // the staging subdomain was created by the API call: remove it again so nothing is left behind
        const row = getInstall(ctx.payload.installId);
        const did = row ? metaOf(row).created_domain_id : null;
        const d = did ? getDomain(did) : undefined;
        if (row && d) {
          await deleteDomain(accountOf(row), d, { deleteFiles: true }).catch((er) => ctx.log(`Subdomain staging tidak bisa dihapus: ${errorText(er)}`));
          touch(row.id, { domain_id: null });
        }
        throw e;
      }
    },
    /** long wp-cli operations triggered from the WordPress manager */
    'apps.wp-task': async (ctx) => {
      const p = ctx.payload as { installId: number; op: string; kind?: 'plugin' | 'theme'; action?: any; names?: string[]; slug?: string; activate?: boolean; from?: string; to?: string };
      const row = getInstall(p.installId);
      if (!row) throw new AppError({ id: 'Instalasi tidak ditemukan.', en: 'Installation not found.' });
      const account = accountOf(row);
      return withLock(row.id, async () => {
        ctx.progress(10, 'Menjalankan WP-CLI…');
        let result: unknown;
        if (p.op === 'items') result = await W.itemAction(account, row, p.kind!, p.action, p.names ?? []);
        else if (p.op === 'install-item') {
          await W.installItem(account, row, p.kind!, p.slug!, !!p.activate);
          result = { installed: p.slug };
        } else if (p.op === 'search-replace') result = await W.searchReplace(account, row, p.from!, p.to!, false);
        else throw new Error(`unknown op ${p.op}`);
        ctx.progress(100, 'Selesai');
        auditSystem(`apps.wp.task.${p.op}`, { accountId: account.id, target: row.domain, details: { install: row.id } });
        return result;
      });
    },
  },
  timers: [
    { name: 'purge-login-tokens', everyMs: 30_000, run: () => W.purgeLoginTokens() },
    {
      name: 'refresh-versions',
      everyMs: 12 * 3600_000,
      runOnStart: true,
      run: async () => {
        if (!sys.isSim) await refreshLatestVersions();
      },
    },
    {
      // installs whose job died with the panel (restart, crash) would stay "busy" forever
      name: 'recover-stale',
      everyMs: 15 * 60_000,
      run: async () => {
        const msg = JSON.stringify({ id: 'Proses terhenti sebelum selesai. Silakan coba lagi.', en: 'The process stopped before it finished. Please try again.' });
        // a staging clone that died with the panel leaves its subdomain behind: remove it (the clone never finished)
        for (const r of all<InstallRow>("SELECT * FROM app_installs WHERE status = 'cloning' AND updated_at < datetime('now', '-3 hours')")) {
          const did = metaOf(r).created_domain_id;
          const d = did ? getDomain(did) : undefined;
          if (d) {
            try {
              await deleteDomain(accountOf(r), d, { deleteFiles: true });
            } catch (e) {
              auditSystem('apps.staging.cleanup_failed', { accountId: r.account_id, target: r.domain, details: { error: errorText(e) } });
            }
          }
        }
        run("UPDATE app_installs SET status = 'failed', error = ?, updated_at = datetime('now') WHERE status IN ('installing', 'cloning') AND updated_at < datetime('now', '-3 hours')", msg);
        run("UPDATE app_installs SET status = 'ready', error = ?, updated_at = datetime('now') WHERE status IN ('upgrading', 'deleting') AND updated_at < datetime('now', '-3 hours')", msg);
      },
    },
  ],
  seed: seedApps,
});
