/**
 * php — MultiPHP manager: PHP version per domain, INI editor (allow-listed directives), loaded extensions,
 * PHP-FPM pool settings and the administrator's version/extension management (apt, background jobs).
 *
 * Per-domain versions go through core updateDomain(); INI overrides and pool settings are contributed to every
 * account pool through registerPoolContributor() and validated with `php-fpm<ver> -t` before reload.
 */
import { defineModule, readSchema } from '../../core/modules.ts';
import { run } from '../../core/db.ts';
import { registerPoolContributor } from '../../core/webserver.ts';
import { sys } from '../../core/system.ts';
import { healPhpOrphans } from './heal.ts';
import { adoptExternalVersions, applyPools, demoteMissingVersions, refreshVersion } from './host.ts';
import { phpJobs } from './jobs.ts';
import { poolFpmLines, poolIniLines } from './ini.ts';
import { registerAdminRoutes } from './routes-admin.ts';
import { registerHostingRoutes } from './routes-hosting.ts';
import { seedPhp } from './seed.ts';
import { ceilingOf, ensureRowsFromSettings, getAccountPhp, getVersion, installedVersions, recoverStuckVersions, syncServerSettings } from './state.ts';


/** Pool contributor: INI overrides of the account + PHP-FPM overrides (version defaults < account overrides). */
registerPoolContributor('php', (account, version) => {
  const acc = getAccountPhp(account.id);
  const state = getVersion(version);
  const lines = [...poolFpmLines([state?.fpm ?? {}, acc.fpm]), ...poolIniLines(acc.ini, ceilingOf(account))];
  return lines.length ? ['; php module overrides', ...lines] : [];
});

export default defineModule({
  name: 'php',
  order: 410,
  schema: readSchema(import.meta.url),
  features: [
    {
      key: 'php',
      group: 'software',
      label: { id: 'Pengelola PHP (versi, INI, ekstensi)', en: 'PHP manager (versions, INI, extensions)' },
      description: { id: 'Pilih versi PHP per domain, ubah pengaturan php.ini yang diizinkan dan lihat ekstensi.', en: 'Choose the PHP version per domain, edit allowed php.ini settings and view extensions.' },
    },
  ],
  permissions: [
    {
      key: 'php.fpm',
      group: 'software',
      label: { id: 'Atur pool PHP-FPM akun pelanggan', en: 'Manage customer PHP-FPM pools' },
      description: { id: 'Mengubah jumlah proses dan mode PHP-FPM untuk akun pelanggan sendiri.', en: 'Change PHP-FPM mode and worker counts for own customers.' },
      default: true,
    },
  ],
  async init() {
    ensureRowsFromSettings(sys.isSim);
    if (sys.isLinux) {
      // the settings list of a fresh install names versions that are not on this box: keep only what dpkg has, and the default usable
      await demoteMissingVersions().catch(() => []);
      syncServerSettings();
    }
  },
  async routes(app) {
    registerHostingRoutes(app);
    registerAdminRoutes(app);
  },
  hooks: {
    'account.deleting': async ({ account }) => {
      run('DELETE FROM php_account_settings WHERE account_id = ?', account.id);
    },
    // the package memory ceiling changed: re-render the pools so memory_limit is clamped again
    'account.package_changed': async ({ account }) => {
      try {
        await applyPools(account);
      } catch (err) {
        console.error(`[php] pool rebuild after package change failed for ${account.username}`, err);
      }
    },
  },
  jobs: phpJobs,
  timers: [
    {
      name: 'refresh-versions',
      everyMs: 6 * 60 * 60_000,
      runOnStart: true,
      run: async () => {
        recoverStuckVersions();
        if (!sys.isLinux) return;
        await demoteMissingVersions();
        await adoptExternalVersions();
        for (const v of installedVersions()) {
          try {
            await refreshVersion(v);
          } catch {
            /* keep previous data */
          }
        }
        syncServerSettings();
        await healPhpOrphans().catch((err) => console.error('[php] orphan heal failed', err));
      },
    },
  ],
  seed: seedPhp,
});
