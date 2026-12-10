/** devtools — realistic Indonesian demo data (sim/demo installs). */
import { get, insert, run, scalar, update } from '../../core/db.ts';
import type { SeedContext } from '../../core/modules.ts';
import { rebuildSite } from '../../core/webserver.ts';
import type { AccountRow } from '../../core/types.ts';
import { sha256 } from '../../core/util.ts';
import { allocatePort, getApp, scaffoldApp, startApp, writeAppFiles } from './apps.ts';
import { syncCrontab } from './cron.ts';
import { cloneRepo, createKey, getRepo, headCommit } from './git.ts';
import { enableRedis } from './redis.ts';

const ago = (hours: number) => new Date(Date.now() - hours * 3600_000).toISOString().replace('T', ' ').slice(0, 19);

export async function seedDevtools(ctx: SeedContext) {
  const account = ctx.accounts[0];
  if (!account) return;
  const guard = async (what: string, fn: () => Promise<unknown> | unknown) => {
    try {
      await fn();
    } catch (err: any) {
      ctx.log(`devtools seed: ${what} dilewati (${String(err?.msg?.en ?? err?.message ?? err).slice(0, 120)})`);
    }
  };
  if (scalar('SELECT COUNT(*) FROM devtools_apps WHERE account_id = ?', account.id) > 0) return;

  await guard('aplikasi', () => seedApps(account, ctx));
  await guard('git', () => seedGit(account));
  await guard('cron', () => seedCron(account));
  await guard('redis', () => seedRedis(account));

  // a couple of light entries on another account so the admin lists are not single-tenant
  const other = ctx.accounts.find((a) => a.id !== account.id && a.status === 'active');
  if (other) {
    await guard('cron akun lain', async () => {
      insert('devtools_cron', { account_id: other.id, name: 'Bersihkan cache', schedule: '30 3 * * *', command: 'rm -rf ~/public_html/cache/*', output: 'discard', enabled: 1 });
      await syncCrontab(other);
    });
  }
}

async function seedApps(account: AccountRow, ctx: SeedContext) {
  const domain = get<{ id: number }>('SELECT id FROM domains WHERE account_id = ? AND name = ? COLLATE NOCASE', account.id, account.primary_domain);
  if (!domain) return;
  const defs = [
    { name: 'api-toko', runtime: 'node' as const, version: '22', path: '/api', root: 'apps/api-toko', startup: 'app.js', env: [{ key: 'NODE_ENV', value: 'production', secret: false }, { key: 'DATABASE_URL', value: 'mysql://toko:rahasia@localhost/kreviademo_toko', secret: true }, { key: 'JWT_SECRET', value: sha256('kreviademo-jwt').slice(0, 32), secret: true }], run: true },
    { name: 'dashboard-laporan', runtime: 'python' as const, version: '3.14', path: '/laporan', root: 'apps/laporan', startup: 'app.py', env: [{ key: 'TZ', value: 'Asia/Jakarta', secret: false }], run: true },
    { name: 'bot-notifikasi', runtime: 'node' as const, version: '24', path: '/bot', root: 'apps/bot-notifikasi', startup: 'index.js', env: [{ key: 'TELEGRAM_TOKEN', value: '7421098:AAE-contoh-token-demo', secret: true }], run: false },
  ];
  for (const d of defs) {
    const id = insert('devtools_apps', {
      account_id: account.id, name: d.name, runtime: d.runtime, runtime_version: d.version, domain_id: domain.id, url_path: d.path,
      app_root: d.root, startup_file: d.startup, start_command: '', mode: 'production', port: await allocatePort(), env: d.env, enabled: 1, autostart: 1, status: 'stopped',
    });
    const row = getApp(account, id);
    await scaffoldApp(account, row);
    await writeAppFiles(account, row);
    if (d.run) await startApp(account, getApp(account, id));
  }
  await rebuildSite(domain.id).catch(() => {});
  ctx.log(`devtools seed: ${defs.length} aplikasi`);
}

async function seedGit(account: AccountRow) {
  const key = await createKey(account, 'github-deploy');
  const repoId = insert('devtools_repos', {
    account_id: account.id, name: 'toko-online', path: 'repositories/toko-online', remote_url: 'https://git.example.com/kreviademo/toko-online.git',
    branch: 'main', key_id: key.id, status: 'cloning',
  });
  await cloneRepo(account, getRepo(account, repoId), () => {});
  const repo = getRepo(account, repoId);
  const head = await headCommit(account, repo);
  const rows = [
    { h: 70, status: 'success', trigger: 'manual', tasks: 3, log: '$ cp -R index.html ~/public_html/\n$ echo "Deploy selesai"\nDeploy selesai' },
    { h: 30, status: 'success', trigger: 'webhook', tasks: 3, log: 'Memperbarui dari remote origin/main …\nSudah yang terbaru.\n$ cp -R index.html ~/public_html/\nDeploy selesai' },
    { h: 5, status: 'failed', trigger: 'webhook', tasks: 1, log: 'Memperbarui dari remote origin/main …\n$ npm run build\nbash: npm run build: tugas gagal (kode 1)' },
  ];
  for (const r of rows) {
    insert('devtools_deployments', {
      repo_id: repoId, account_id: account.id, trigger: r.trigger, status: r.status, from_sha: head?.sha ?? null, to_sha: head?.sha ?? null, branch: 'main',
      commit_subject: head?.subject ?? null, tasks_run: r.tasks, log: r.log, started_at: ago(r.h), finished_at: ago(r.h - 0.01),
    });
  }
  update('devtools_repos', repoId, { last_deploy_at: ago(5), last_deploy_status: 'failed', auto_deploy: 0 });
  run('UPDATE devtools_repos SET hook_token_hash = NULL WHERE id = ?', repoId);
}

async function seedCron(account: AccountRow) {
  const jobs = [
    { name: 'Backup database harian', schedule: '0 2 * * *', command: 'mkdir -p ~/backups && echo "Backup database kreviademo_toko selesai"', output: 'log', code: 0, h: 8 },
    { name: 'Hapus file sementara', schedule: '0 */6 * * *', command: 'find ~/tmp -type f -mtime +2 -delete', output: 'discard', code: 0, h: 3 },
    { name: 'Kirim laporan penjualan', schedule: '0 7 * * 1', command: '/usr/bin/php ~/public_html/artisan laporan:mingguan', output: 'mail', code: 1, h: 52 },
    { name: 'Sinkron stok marketplace', schedule: '*/30 * * * *', command: 'curl -fsS https://krevia-demo.id/api/sinkron-stok', output: 'discard', code: null, h: 0, enabled: 0 },
  ];
  for (const j of jobs) {
    const id = insert('devtools_cron', {
      account_id: account.id, name: j.name, schedule: j.schedule, command: j.command, output: j.output, enabled: j.enabled ?? 1,
      last_run_at: j.code === null ? null : ago(j.h), last_exit_code: j.code,
    });
    if (j.code !== null) {
      insert('devtools_cron_runs', {
        cron_id: id, account_id: account.id, trigger: 'manual', exit_code: j.code, duration_ms: 1840,
        output: j.code === 0 ? 'Selesai tanpa kesalahan.\n' : 'Peringatan: kunci API kedaluwarsa.\n', started_at: ago(j.h),
      });
    }
  }
  await syncCrontab(account);
}

async function seedRedis(account: AccountRow) {
  await enableRedis(account, 64);
}
