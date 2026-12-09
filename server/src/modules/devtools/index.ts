/**
 * devtools — Node.js/Python/Ruby applications, Git deployments, cron jobs, Redis and the web terminal.
 * Docs: docs/api/devtools.md
 */
import { audit } from '../../core/audit.ts';
import { loadAccount } from '../../core/auth.ts';
import { all, get, run, update } from '../../core/db.ts';
import { registerUsageProvider } from '../../core/features.ts';
import { httpError, likeTerm } from '../../core/http.ts';
import { defineModule, readSchema } from '../../core/modules.ts';
import { registerSearchProvider } from '../../core/search.ts';
import { sys } from '../../core/system.ts';
import type { AccountRow } from '../../core/types.ts';
import { sqlDate } from '../../core/util.ts';
import { accountLimits } from '../../core/features.ts';
import { registerAdminRoutes } from './admin.ts';
import { countApps, getApp, liveStatus, registerAppProxy, removeAppFiles, runAppTask, startApp, stopApp, writeAppFiles, type AppRow } from './apps.ts';
import { initSettings, settings } from './common.ts';
import { countCron, removeAllCron, syncCrontab } from './cron.ts';
import { cloneRepo, deployRepo, getRepo, pruneDeployments, pullRepo, type RepoRow } from './git.ts';
import { controlRedis, getRedis, removeRedis } from './redis.ts';
import { registerAppRoutes } from './routes-apps.ts';
import { registerCronRoutes } from './routes-cron.ts';
import { registerGitRoutes } from './routes-git.ts';
import { seedDevtools } from './seed.ts';
import {
  activeSessions, authorizeAccountTerminal, checkOrigin, closeAccountTerminals, closeIdleTerminals,
  pruneTerminalSessions, recoverTerminalSessions, sessionHistory, terminalWsHandler,
} from './terminal.ts';

registerUsageProvider('apps', (a) => countApps(a.id));
registerUsageProvider('cron_jobs', (a) => countCron(a.id));

registerSearchProvider('devtools', (user, q) => {
  const term = likeTerm(q.trim());
  if (q.trim().length < 2) return [];
  const where =
    user.role === 'super_admin' ? '1=1' : user.role === 'admin' ? 'a.reseller_id = ?' : 'a.owner_id = ?';
  const params = user.role === 'super_admin' ? [] : [user.id];
  const apps = all<{ id: number; name: string; runtime: string; account_id: number; username: string }>(
    `SELECT t.id, t.name, t.runtime, t.account_id, a.username FROM devtools_apps t JOIN accounts a ON a.id = t.account_id WHERE ${where} AND t.name LIKE ? ESCAPE '\\' ORDER BY t.name LIMIT 5`,
    ...params, term,
  );
  const repos = all<{ id: number; name: string; account_id: number; username: string }>(
    `SELECT t.id, t.name, t.account_id, a.username FROM devtools_repos t JOIN accounts a ON a.id = t.account_id WHERE ${where} AND t.name LIKE ? ESCAPE '\\' ORDER BY t.name LIMIT 5`,
    ...params, term,
  );
  return [
    ...apps.map((r) => ({ type: 'app', title: r.name, subtitle: `${r.runtime} · ${r.username}`, url: `/hosting/${r.account_id}/apps` })),
    ...repos.map((r) => ({ type: 'git', title: r.name, subtitle: `Git · ${r.username}`, url: `/hosting/${r.account_id}/git` })),
  ];
});

const fresh = (id: number) => get<AccountRow>('SELECT * FROM accounts WHERE id = ?', id);

export default defineModule({
  name: 'devtools',
  order: 500,
  schema: readSchema(import.meta.url),
  features: [
    { key: 'nodeapps', group: 'devtools', label: { id: 'Aplikasi Node.js / Python / Ruby', en: 'Node.js / Python / Ruby applications' } },
    { key: 'git', group: 'devtools', label: { id: 'Git & deployment', en: 'Git & deployments' } },
    { key: 'cron', group: 'devtools', label: { id: 'Cron job', en: 'Cron jobs' } },
    { key: 'terminal', group: 'devtools', label: { id: 'Terminal web (SSH)', en: 'Web terminal (SSH)' }, description: { id: 'Tetap membutuhkan akses shell pada paket.', en: 'Still requires shell access on the package.' } },
    { key: 'redis', group: 'devtools', label: { id: 'Redis per akun', en: 'Per-account Redis' } },
  ],
  permissions: [
    { key: 'devtools.manage', group: 'devtools', label: { id: 'Lihat dan kelola aplikasi pelanggan', en: 'View and manage customer applications' }, default: true },
    { key: 'devtools.terminal', group: 'devtools', label: { id: 'Buka terminal akun pelanggan', en: 'Open customer account terminals' }, description: { id: 'Memberi akses shell penuh sebagai pengguna pelanggan.', en: 'Grants a full shell as the customer user.' }, default: false },
  ],

  init() {
    initSettings();
    registerAppProxy();
    recoverTerminalSessions();
  },

  routes(app) {
    registerAppRoutes(app);
    registerGitRoutes(app);
    registerCronRoutes(app);
    registerAdminRoutes(app);

    // ---- account terminal: GET upgrades to a WebSocket; a plain GET returns the connection info
    app.route({
      method: 'GET',
      url: '/accounts/:accountId/terminal',
      preHandler: async (req) => {
        authorizeAccountTerminal(req);
        if (String(req.headers.upgrade ?? '').toLowerCase() === 'websocket') checkOrigin(req);
      },
      handler: async (req) => {
        const account = loadAccount(req, (req.params as any).accountId, { feature: 'terminal' });
        return {
          websocket: true,
          path: `/api/accounts/${account.id}/terminal`,
          mode: sys.isLinux ? 'linux' : 'sim',
          shell_access: accountLimits(account).shell_access,
          active: activeSessions(account.id).length,
          max_sessions: settings().terminal_max_per_account,
          idle_minutes: settings().terminal_idle_minutes,
        };
      },
      wsHandler: (socket, req) => terminalWsHandler(socket, req),
    });

    app.get('/accounts/:accountId/terminal/sessions', async (req) => {
      const account = loadAccount(req, (req.params as any).accountId, { feature: 'terminal' });
      return sessionHistory(req, { accountId: account.id });
    });

    app.delete('/accounts/:accountId/terminal/sessions/:sessionId', async (req) => {
      const account = loadAccount(req, (req.params as any).accountId, { feature: 'terminal', write: true });
      const id = String((req.params as any).sessionId ?? '');
      const s = activeSessions(account.id).find((l) => l.id === id);
      if (!s) throw httpError.notFound({ id: 'Sesi terminal tidak aktif.', en: 'The terminal session is not active.' });
      s.close('admin');
      audit(req, 'devtools.terminal.kill', { accountId: account.id, target: account.username, details: { session: id } });
      return { ok: true };
    });
  },

  hooks: {
    'account.suspended': async ({ account: stale }) => {
      const account = fresh(stale.id) ?? stale;
      closeAccountTerminals(account.id, 'suspended');
      for (const row of all<AppRow>("SELECT * FROM devtools_apps WHERE account_id = ? AND status = 'running'", account.id)) {
        update('devtools_apps', row.id, { resume_on_unsuspend: 1 });
        await stopApp(account, row).catch(() => {});
      }
      const redis = getRedis(account.id);
      if (redis?.status === 'running') {
        update('devtools_redis', account.id, { resume_on_unsuspend: 1 }, 'account_id');
        await controlRedis(account, 'stop').catch(() => {});
      }
      await syncCrontab(account).catch(() => {});
      for (const d of all<{ domain_id: number }>('SELECT DISTINCT domain_id FROM devtools_apps WHERE account_id = ? AND domain_id IS NOT NULL', account.id)) {
        const { rebuildSite } = await import('../../core/webserver.ts');
        await rebuildSite(d.domain_id).catch(() => {});
      }
    },
    'account.unsuspended': async ({ account: stale }) => {
      const account = fresh(stale.id) ?? stale;
      for (const row of all<AppRow>('SELECT * FROM devtools_apps WHERE account_id = ? AND resume_on_unsuspend = 1', account.id)) {
        update('devtools_apps', row.id, { resume_on_unsuspend: 0 });
        if (row.domain_id) await startApp(account, getApp(account, row.id)).catch(() => {});
      }
      const redis = getRedis(account.id);
      if (redis?.resume_on_unsuspend) {
        update('devtools_redis', account.id, { resume_on_unsuspend: 0 }, 'account_id');
        await controlRedis(account, 'start').catch(() => {});
      }
      await syncCrontab(account).catch(() => {});
      for (const d of all<{ domain_id: number }>('SELECT DISTINCT domain_id FROM devtools_apps WHERE account_id = ? AND domain_id IS NOT NULL', account.id)) {
        const { rebuildSite } = await import('../../core/webserver.ts');
        await rebuildSite(d.domain_id).catch(() => {});
      }
    },
    'account.updated': async ({ account }) => {
      if (!accountLimits(fresh(account.id) ?? account).shell_access) closeAccountTerminals(account.id, 'shell_revoked');
    },
    'account.package_changed': async ({ account: stale }) => {
      const account = fresh(stale.id) ?? stale;
      if (!accountLimits(account).shell_access) closeAccountTerminals(account.id, 'shell_revoked');
      // new memory/CPU/process limits go into the units (applied by systemd on the next start/restart)
      for (const row of all<AppRow>('SELECT * FROM devtools_apps WHERE account_id = ?', account.id)) await writeAppFiles(account, row).catch(() => {});
    },
    'account.deleting': async ({ account }) => {
      closeAccountTerminals(account.id, 'deleted');
      for (const row of all<AppRow>('SELECT * FROM devtools_apps WHERE account_id = ?', account.id)) {
        await removeAppFiles(account, row).catch(() => {});
        run('DELETE FROM devtools_apps WHERE id = ?', row.id);
      }
      await removeRedis(account).catch(() => {});
      await removeAllCron(account).catch(() => {});
      for (const r of all<RepoRow>('SELECT * FROM devtools_repos WHERE account_id = ?', account.id)) {
        run('DELETE FROM devtools_repos WHERE id = ?', r.id);
      }
      run('DELETE FROM devtools_keys WHERE account_id = ?', account.id);
    },
    'domain.deleting': async ({ domain, account }) => {
      for (const row of all<AppRow>('SELECT * FROM devtools_apps WHERE domain_id = ?', domain.id)) {
        await stopApp(account, row).catch(() => {});
        update('devtools_apps', row.id, { domain_id: null, enabled: 0, updated_at: sqlDate() });
      }
    },
  },

  jobs: {
    'devtools.app.install': async (ctx) => {
      const { accountId, appId, script } = ctx.payload as { accountId: number; appId: number; script?: string };
      const account = fresh(accountId);
      if (!account) throw new Error('account gone');
      const app = getApp(account, appId);
      ctx.progress(10, 'Menjalankan perintah…');
      await runAppTask(account, app, script ? { kind: 'script', script } : { kind: 'install' }, ctx.log);
      ctx.progress(100, 'Selesai');
      return { ok: true };
    },
    'devtools.git.clone': async (ctx) => {
      const { accountId, repoId } = ctx.payload as { accountId: number; repoId: number };
      const account = fresh(accountId);
      if (!account) throw new Error('account gone');
      ctx.progress(10, 'Meng-clone repositori…');
      await cloneRepo(account, getRepo(account, repoId), ctx.log);
      ctx.progress(100, 'Selesai');
      return { ok: true };
    },
    'devtools.git.pull': async (ctx) => {
      const { accountId, repoId } = ctx.payload as { accountId: number; repoId: number };
      const account = fresh(accountId);
      if (!account) throw new Error('account gone');
      ctx.progress(10, 'Memperbarui repositori…');
      const r = await pullRepo(account, getRepo(account, repoId), ctx.log);
      ctx.progress(100, 'Selesai');
      return r;
    },
    'devtools.git.deploy': async (ctx) => {
      const { accountId, repoId, pull, trigger, userId } = ctx.payload as { accountId: number; repoId: number; pull?: boolean; trigger?: string; userId?: number };
      const account = fresh(accountId);
      if (!account) throw new Error('account gone');
      if (account.status === 'suspended') throw httpError.suspended();
      ctx.progress(10, 'Menjalankan deployment…');
      const d = await deployRepo(account, getRepo(account, repoId), { trigger: trigger ?? 'manual', userId: userId ?? ctx.userId, pull: !!pull }, ctx.log);
      ctx.progress(100, 'Selesai');
      return { deployment_id: d.id, status: d.status };
    },
  },

  timers: [
    {
      name: 'terminal-idle',
      everyMs: 60_000,
      run: () => {
        closeIdleTerminals();
      },
    },
    {
      // linux: notice apps that crashed (or recovered) outside the panel
      name: 'app-health',
      everyMs: 2 * 60_000,
      run: async () => {
        if (!sys.isLinux) return;
        for (const row of all<AppRow>("SELECT * FROM devtools_apps WHERE status IN ('running', 'failed') ORDER BY id LIMIT 1000")) {
          const account = fresh(row.account_id);
          if (!account) continue;
          const status = await liveStatus(account, row).catch(() => row.status);
          if (status !== row.status) update('devtools_apps', row.id, { status, updated_at: sqlDate() });
        }
      },
    },
    {
      name: 'maintenance',
      everyMs: 6 * 3600_000,
      run: () => {
        pruneDeployments(50);
        pruneTerminalSessions(90);
        run("DELETE FROM devtools_cron_runs WHERE started_at < datetime('now', '-60 days')");
      },
    },
  ],

  async seed(ctx) {
    await seedDevtools(ctx);
  },
});

