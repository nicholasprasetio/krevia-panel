/**
 * files — File manager, trash, disk usage, FTP (Pure-FTPd virtual users), directory privacy, indexes,
 * hotlink protection and custom error pages. See docs/api/files.md.
 */
import { accountScope } from '../../core/auth.ts';
import { all, get, run } from '../../core/db.ts';
import { registerUsageProvider } from '../../core/features.ts';
import { defineModule, readSchema } from '../../core/modules.ts';
import { registerSearchProvider } from '../../core/search.ts';
import { sys } from '../../core/system.ts';
import type { AccountRow } from '../../core/types.ts';
import { compressItems, extractArchive, type ArchiveFormat } from './archive.ts';
import { copyItems, purgeExpiredTrash, type Transfer } from './fsops.ts';
import { deleteFtpAccount, initFtpSettings, setFtpSuspended, type FtpRow } from './ftp.ts';
import { registerFileRoutes } from './routes-files.ts';
import { registerFtpRoutes } from './routes-ftp.ts';
import { registerWebRoutes } from './routes-web.ts';
import { seedFiles } from './seed.ts';
import { errorPageDir, KREVIA_NGINX_DIR, registerWeb, removeErrorPage } from './web.ts';

registerUsageProvider('ftp_accounts', (a) => Number(get<{ c: number }>('SELECT COUNT(*) c FROM files_ftp_accounts WHERE account_id = ?', a.id)?.c ?? 0));
registerUsageProvider('privacy_dirs', (a) => Number(get<{ c: number }>('SELECT COUNT(*) c FROM files_privacy_dirs WHERE account_id = ?', a.id)?.c ?? 0));

function accountOf(id: number | null): AccountRow {
  const a = id ? get<AccountRow>('SELECT * FROM accounts WHERE id = ?', id) : undefined;
  if (!a) throw new Error('Akun tidak ditemukan / account not found');
  return a;
}

async function cleanupAccount(account: AccountRow) {
  for (const row of all<FtpRow>('SELECT * FROM files_ftp_accounts WHERE account_id = ?', account.id)) {
    await deleteFtpAccount(account, row, { ignoreErrors: true }).catch(() => {});
  }
  for (const d of ['htpasswd', 'errorpages']) {
    await sys.remove(`${KREVIA_NGINX_DIR}/${d}/${account.username}`, { recursive: true }).catch(() => {});
  }
  for (const t of ['files_trash', 'files_privacy_dirs', 'files_indexes', 'files_hotlink', 'files_error_pages']) {
    run(`DELETE FROM ${t} WHERE account_id = ?`, account.id);
  }
}

export default defineModule({
  name: 'files',
  order: 150,
  schema: readSchema(import.meta.url),
  features: [
    { key: 'file_manager', group: 'files', label: { id: 'Manajer File', en: 'File Manager' }, description: { id: 'Kelola file lewat browser: unggah, edit, kompres, ekstrak, tempat sampah.', en: 'Manage files in the browser: upload, edit, compress, extract, trash.' } },
    { key: 'disk_usage', group: 'files', label: { id: 'Penggunaan Disk', en: 'Disk Usage' } },
    { key: 'ftp', group: 'files', label: { id: 'Akun FTP', en: 'FTP Accounts' } },
    { key: 'directory_privacy', group: 'files', label: { id: 'Privasi Direktori', en: 'Directory Privacy' } },
    { key: 'indexes', group: 'files', label: { id: 'Indeks Direktori', en: 'Directory Indexes' } },
    { key: 'hotlink', group: 'files', label: { id: 'Proteksi Hotlink', en: 'Hotlink Protection' } },
    { key: 'error_pages', group: 'files', label: { id: 'Halaman Galat Kustom', en: 'Custom Error Pages' } },
  ],
  permissions: [
    { key: 'files.ftp', group: 'files', label: { id: 'Lihat akun & sesi FTP pelanggan', en: 'View customer FTP accounts and sessions' }, default: true },
  ],
  init() {
    initFtpSettings();
    registerWeb();
    registerSearchProvider('files', (user, q) => {
      const term = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      const scope = accountScope(user, 'a');
      return all<{ login: string; account_id: number }>(
        `SELECT f.login, f.account_id FROM files_ftp_accounts f JOIN accounts a ON a.id = f.account_id WHERE ${scope.where} AND f.login LIKE ? ESCAPE '\\' ORDER BY f.login LIMIT 8`,
        ...scope.params,
        term,
      ).map((r) => ({ type: 'ftp', title: r.login, subtitle: 'Akun FTP', url: `/hosting/${r.account_id}/ftp` }));
    });
  },
  routes(app) {
    registerFileRoutes(app);
    registerFtpRoutes(app);
    registerWebRoutes(app);
  },
  hooks: {
    'account.suspended': async ({ account }) => {
      await setFtpSuspended(account, true);
    },
    'account.unsuspended': async ({ account }) => {
      await setFtpSuspended(account, false);
    },
    'account.deleting': async ({ account }) => {
      await cleanupAccount(account);
    },
    'domain.deleting': async ({ domain, account }) => {
      for (const row of all<FtpRow>('SELECT * FROM files_ftp_accounts WHERE account_id = ? AND domain = ? COLLATE NOCASE', account.id, domain.name)) {
        await deleteFtpAccount(account, row, { ignoreErrors: true }).catch(() => {});
      }
      for (const p of all<{ code: number }>('SELECT code FROM files_error_pages WHERE domain_id = ?', domain.id)) await removeErrorPage(account, domain.id, p.code).catch(() => {});
      await sys.remove(errorPageDir(account.username, domain.id), { recursive: true }).catch(() => {});
      run('DELETE FROM files_error_pages WHERE domain_id = ?', domain.id);
    },
  },
  jobs: {
    'files.copy': async (ctx) => {
      const p = ctx.payload as { accountId: number; plan: Transfer[]; overwrite: boolean };
      const account = accountOf(p.accountId);
      ctx.progress(1, 'Menyalin…');
      const stats = await copyItems(account, p.plan, !!p.overwrite, (done, total) => ctx.progress(Math.round((done / Math.max(1, total)) * 100), `Menyalin ${done}/${total}`));
      ctx.log(`Selesai: ${stats.files} file, ${stats.dirs} folder, ${stats.skipped} dilewati`);
      ctx.progress(100, `${stats.files} file, ${stats.dirs} folder`);
      return { ok: true, ...stats };
    },
    'files.compress': async (ctx) => {
      const p = ctx.payload as { accountId: number; paths: string[]; destination: string; format: ArchiveFormat; overwrite: boolean };
      const account = accountOf(p.accountId);
      const res = await compressItems(account, p.paths, p.destination, p.format, !!p.overwrite, (pct, msg) => ctx.progress(pct, msg));
      ctx.log(`Arsip dibuat: ${res.path} (${res.size} bytes, ${res.items} item)`);
      ctx.progress(100, `~/${res.path}`);
      return { ok: true, ...res };
    },
    'files.extract': async (ctx) => {
      const p = ctx.payload as { accountId: number; path: string; destination?: string; overwrite: boolean };
      const account = accountOf(p.accountId);
      const res = await extractArchive(account, p.path, p.destination, !!p.overwrite, (pct, msg) => ctx.progress(pct, msg));
      ctx.log(`Diekstrak ke ${res.destination}: ${res.files} file`);
      ctx.progress(100, `~/${res.destination} · ${res.files} file`);
      return { ok: true, ...res };
    },
  },
  timers: [
    {
      name: 'trash-purge',
      everyMs: 6 * 3600_000,
      run: async () => {
        await purgeExpiredTrash(30);
      },
    },
  ],
  seed: (ctx) => seedFiles(ctx),
});

