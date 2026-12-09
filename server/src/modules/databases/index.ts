/**
 * databases — MySQL/MariaDB & PostgreSQL provisioning, remote access, backups and the built-in DB manager.
 * Docs: docs/api/databases.md. Cross-module API: ./service.ts.
 */
import { accountScope } from '../../core/auth.ts';
import { all, scalar } from '../../core/db.ts';
import { registerUsageProvider } from '../../core/features.ts';
import { likeTerm } from '../../core/http.ts';
import { defineModule, readSchema } from '../../core/modules.ts';
import { registerSearchProvider } from '../../core/search.ts';
import { sys } from '../../core/system.ts';
import { auditSystem } from '../../core/audit.ts';
import { registerAdminRoutes } from './admin-routes.ts';
import './admin.ts';
import { applySuspension, loadIntoDatabase, dropEverything, getDb, reserveBackup, runBackup, scanAllSizes, syncAll, type BackupRec } from './ops.ts';
import { registerHostingRoutes } from './routes.ts';
import { seedDemo } from './seed.ts';

registerUsageProvider('databases', (a) => Number(scalar('SELECT COUNT(*) FROM db_databases WHERE account_id = ?', a.id) ?? 0));

registerSearchProvider('databases', (user, q) => {
  if (user.role === 'customer' && !q.trim()) return [];
  const s = accountScope(user, 'a');
  const rows = all<any>(
    `SELECT d.name, d.engine, d.account_id, a.username FROM db_databases d JOIN accounts a ON a.id = d.account_id WHERE ${s.where} AND d.name LIKE ? ESCAPE '\\' ORDER BY d.name LIMIT 8`,
    ...s.params,
    likeTerm(q.trim()),
  );
  return rows.map((r) => ({
    type: 'database',
    title: r.name,
    subtitle: `${r.engine === 'mysql' ? 'MariaDB' : 'PostgreSQL'} · ${r.username}`,
    url: `/hosting/${r.account_id}/databases`,
  }));
});

export default defineModule({
  name: 'databases',
  order: 300,
  schema: readSchema(import.meta.url),
  features: [
    { key: 'databases', group: 'databases', label: { id: 'Database MySQL/MariaDB', en: 'MySQL/MariaDB databases' }, description: { id: 'Buat database dan pengguna MySQL/MariaDB.', en: 'Create MySQL/MariaDB databases and users.' } },
    { key: 'postgresql', group: 'databases', label: { id: 'Database PostgreSQL', en: 'PostgreSQL databases' }, description: { id: 'Buat database dan pengguna PostgreSQL.', en: 'Create PostgreSQL databases and users.' } },
    { key: 'remote_mysql', group: 'databases', label: { id: 'Akses database jarak jauh', en: 'Remote database access' }, description: { id: 'Izinkan koneksi ke database dari alamat IP luar.', en: 'Allow connections to databases from external IP addresses.' } },
    { key: 'db_manager', group: 'databases', label: { id: 'Pengelola database bawaan', en: 'Built-in database manager' }, description: { id: 'Telusuri tabel, jalankan SQL, ekspor CSV.', en: 'Browse tables, run SQL, export CSV.' } },
  ],
  permissions: [
    { key: 'databases.manage', group: 'databases', label: { id: 'Kelola database pelanggan', en: 'Manage customer databases' }, description: { id: 'Lihat dan hapus database milik pelanggan.', en: 'View and delete databases of customers.' }, default: true },
  ],
  async routes(app) {
    registerHostingRoutes(app);
    registerAdminRoutes(app);
  },
  hooks: {
    'account.deleting': async ({ account }) => {
      await dropEverything(account);
    },
    // Suspended accounts cannot log in to MariaDB/PostgreSQL (ACCOUNT LOCK / NOLOGIN, pg_hba lines removed).
    'account.suspended': async ({ account }) => {
      const r = await applySuspension(account, true);
      if (r.errors.length) auditSystem('databases.suspend.partial', { accountId: account.id, target: account.username, details: { errors: r.errors.slice(0, 10) } });
    },
    'account.unsuspended': async ({ account }) => {
      const r = await applySuspension(account, false);
      if (r.errors.length) auditSystem('databases.unsuspend.partial', { accountId: account.id, target: account.username, details: { errors: r.errors.slice(0, 10) } });
    },
  },
  jobs: {
    'databases.backup': async (ctx) => {
      ctx.progress(10, 'Membuat cadangan…');
      const b = await runBackup(ctx.payload.backupId);
      ctx.log(`Cadangan ${b.db_name}: ${b.size_bytes} byte`);
      auditSystem('databases.backup.done', { accountId: b.account_id, target: b.db_name, details: { backup: b.id, size: b.size_bytes } });
      ctx.progress(100, 'Cadangan siap diunduh.');
      return { backup_id: b.id, size_bytes: b.size_bytes };
    },
    'databases.restore': async (ctx) => {
      const p = ctx.payload as { databaseId: number; file: string; cleanup: boolean; preBackup: boolean; backupId?: number };
      const db = getDb(p.databaseId);
      if (!db) throw new Error('Database tidak ditemukan. / Database not found.');
      try {
        if (p.preBackup) {
          ctx.progress(10, 'Membuat cadangan pengaman…');
          let safety: BackupRec | undefined;
          try {
            safety = await reserveBackup(db, 'pre-restore', 'Otomatis sebelum pemulihan');
            await runBackup(safety.id);
          } catch (e: any) {
            ctx.log(`Cadangan pengaman dilewati: ${e?.message ?? e}`);
          }
        }
        ctx.progress(30, 'Memulihkan data…');
        let res: { statements: number };
        try {
          res = await loadIntoDatabase(db, p.file, (n) => ctx.progress(Math.min(90, 30 + Math.floor(n / 200)), `${n} perintah SQL dijalankan`));
        } catch (e: any) {
          const where = typeof e?.statementNo === 'number' ? ` pada perintah ke-${e.statementNo}` : '';
          throw new Error(e?.message === 'SQL_TOO_LARGE' ? 'Berkas SQL terlalu besar. / The SQL file is too large.' : `Pemulihan gagal${where}: ${String(e?.message ?? e).slice(0, 300)}`);
        }
        auditSystem('databases.restore.done', { accountId: db.account_id, target: db.name, details: { statements: res.statements } });
        ctx.progress(100, `Selesai, ${res.statements} perintah SQL dijalankan.`);
        return { statements: res.statements };
      } finally {
        if (p.cleanup) await sys.remove(p.file).catch(() => {});
      }
    },
    'databases.sync': async (ctx) => {
      ctx.progress(5, 'Menyinkronkan database, pengguna, dan hak akses…');
      const res = await syncAll((l) => ctx.log(l));
      ctx.progress(100, 'Sinkronisasi selesai.');
      return res;
    },
  },
  timers: [{ name: 'size-scan', everyMs: 30 * 60_000, run: async () => void (await scanAllSizes()) }],
  seed: seedDemo,
});
