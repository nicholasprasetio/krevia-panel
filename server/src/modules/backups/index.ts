/**
 * backups — account backups, schedules, destinations (local / SFTP / S3), restore and cPanel import.
 * See docs/api/backups.md.
 */
import { all, get, json, run, tableHasColumn, tx, update } from '../../core/db.ts';
import { registerUsageProvider } from '../../core/features.ts';
import { defineModule, readSchema } from '../../core/modules.ts';
import { notify } from '../../core/notify.ts';
import { sys } from '../../core/system.ts';
import type { UserRow } from '../../core/types.ts';
import { analyzeCpanel, importCpanel } from './cpanel.ts';
import { customerBackupCount, executeBackup, recoverInterrupted, restoreTerminatedAccount, runRestore } from './engine.ts';
import { WORK_DIR, backupRoot, errMsg, getBackup, inboxDir } from './lib.ts';
import { registerAdminRoutes } from './routes-admin.ts';
import { registerHostingRoutes } from './routes-hosting.ts';
import { housekeeping, runPolicyJob, schedulerTick } from './scheduler.ts';
import { seedBackups } from './seed.ts';
import { getAccount } from '../../core/provision.ts';
import fsp from 'node:fs/promises';

/** Job failures are stored in Indonesian (panel default) instead of the English HttpError text. */
function wrapJobs<T extends Record<string, (ctx: any) => Promise<unknown>>>(jobs: T): T {
  return Object.fromEntries(Object.entries(jobs).map(([k, fn]) => [k, async (ctx: any) => {
    try {
      return await fn(ctx);
    } catch (e) {
      throw new Error(errMsg(e));
    }
  }])) as T;
}

registerUsageProvider('backups', (a) => customerBackupCount(a.id));

export default defineModule({
  name: 'backups',
  order: 650,
  schema: readSchema(import.meta.url),
  features: [{ key: 'backups', group: 'backups', label: { id: 'Backup & pemulihan', en: 'Backups & restore' }, description: { id: 'Membuat, mengunduh, dan memulihkan backup akun.', en: 'Create, download and restore account backups.' } }],
  permissions: [
    { key: 'backups.manage', group: 'backups', label: { id: 'Kelola kebijakan & backup akun pelanggan', en: 'Manage backup policies & customer backups' }, default: true },
    { key: 'backups.import', group: 'backups', label: { id: 'Impor backup cPanel ke akun baru', en: 'Import cPanel backups into new accounts' }, default: false },
  ],
  async init() {
    // databases created before orphan tracking existed
    if (!tableHasColumn('backups', 'orphaned_at')) run('ALTER TABLE backups ADD COLUMN orphaned_at TEXT');
    await fsp.mkdir(backupRoot(), { recursive: true, mode: 0o700 }).catch(() => {});
    await fsp.mkdir(inboxDir(), { recursive: true, mode: 0o700 }).catch(() => {});
    await sys.mkdir(WORK_DIR, { mode: 0o755 }).catch(() => {});
    recoverInterrupted();
  },
  routes(app) {
    registerHostingRoutes(app);
    registerAdminRoutes(app);
  },
  hooks: {
    // backups outlive the account (restore a terminated account); they just lose the account link
    'account.deleting': async ({ account }) => {
      tx(() => {
        run("UPDATE backups SET status = 'failed', error = 'Akun dihapus. / Account removed.' WHERE account_id = ? AND status = 'creating'", account.id);
        run("UPDATE backups SET account_id = NULL, orphaned_at = datetime('now') WHERE account_id = ?", account.id);
        for (const p of all<{ id: number; account_ids: string; exclude_account_ids: string }>('SELECT id, account_ids, exclude_account_ids FROM backup_policies')) {
          const ids = json<number[]>(p.account_ids, []);
          const ex = json<number[]>(p.exclude_account_ids, []);
          if (ids.includes(account.id) || ex.includes(account.id)) update('backup_policies', p.id, { account_ids: ids.filter((i) => i !== account.id), exclude_account_ids: ex.filter((i) => i !== account.id) });
        }
      });
    },
  },
  jobs: wrapJobs({
    'backups.create': async (ctx) => {
      const p = ctx.payload as { backupId: number; databases?: any[]; excludes?: string[] };
      const b = await executeBackup(p.backupId, { databases: p.databases, excludes: p.excludes }, ctx);
      return { backup_id: b.id, size_bytes: b.size_bytes };
    },
    'backups.restore': async (ctx) => {
      const p = ctx.payload as { restoreId: number; backupId: number; accountId: number; opts: any };
      const b = getBackup(p.backupId);
      const account = getAccount(p.accountId);
      if (!b || !account) throw new Error('Backup atau akun tidak ditemukan. / Backup or account not found.');
      run('UPDATE backup_restores SET job_id = ? WHERE id = ?', ctx.id, p.restoreId);
      const res = await runRestore(p.restoreId, b, account, p.opts, ctx);
      if (ctx.userId) notify(ctx.userId, { level: res.warnings.length ? 'warning' : 'success', title: 'Pemulihan backup selesai', body: `Backup #${b.id} dipulihkan ke ${account.username}.` });
      return { ...res, credentials: undefined };
    },
    'backups.recreate': async (ctx) => {
      const p = ctx.payload as { restoreId: number; backupId: number; owner_id: number; resellerId: number | null; packageId: number; username: string; domain: string; password?: string };
      const b = getBackup(p.backupId);
      const owner = get<UserRow>('SELECT * FROM users WHERE id = ?', p.owner_id);
      if (!b || !owner) throw new Error('Backup atau pemilik tidak ditemukan. / Backup or owner not found.');
      const r = await restoreTerminatedAccount(p.restoreId, b, { owner, resellerId: p.resellerId, packageId: p.packageId, username: p.username, domain: p.domain, password: p.password }, ctx);
      if (ctx.userId) notify(ctx.userId, { level: 'success', title: 'Akun berhasil dipulihkan', body: `Akun ${r.account.username} dibuat dari backup #${b.id}.`, link: `/admin/accounts/${r.account.id}` });
      return { account_id: r.account.id, username: r.account.username, restore_id: p.restoreId, warnings: r.result.warnings };
    },
    'backups.run': async (ctx) => runPolicyJob((ctx.payload as { runId: number }).runId, ctx),
    'backups.analyze': async (ctx) => analyzeCpanel((ctx.payload as { file: string }).file, ctx),
    'backups.import': async (ctx) => {
      const p = ctx.payload as { restoreId: number; file: string; owner_id: number; resellerId: number | null; packageId: number; username: string; domain: string; password?: string; keepSource: boolean; diskLimitMb: number };
      const owner = get<UserRow>('SELECT * FROM users WHERE id = ?', p.owner_id);
      if (!owner) throw new Error('Pemilik tidak ditemukan. / Owner not found.');
      const r = await importCpanel({ archive: p.file, restoreId: p.restoreId, owner, resellerId: p.resellerId, packageId: p.packageId, username: p.username, domain: p.domain, password: p.password, diskLimitMb: p.diskLimitMb }, ctx);
      if (!p.keepSource) await fsp.rm(p.file, { force: true }).catch(() => {});
      if (ctx.userId) notify(ctx.userId, { level: 'success', title: 'Impor cPanel selesai', body: `Akun ${r.account.username} (${p.domain}) berhasil diimpor.`, link: `/admin/accounts/${r.account.id}` });
      return { account_id: r.account.id, username: r.account.username, restore_id: p.restoreId, warnings: r.result.warnings };
    },
  }),
  timers: [
    { name: 'scheduler', everyMs: 60_000, run: async () => void schedulerTick() },
    { name: 'housekeeping', everyMs: 60 * 60_000, run: async () => void (await housekeeping()) },
  ],
  seed: seedBackups,
});

