/** Demo data for the main demo account (kreviademo): files, trash, FTP users, protected folder, indexes, hotlink, error page. */
import AdmZip from 'adm-zip';
import { get, insert, run } from '../../core/db.ts';
import type { SeedContext } from '../../core/modules.ts';
import type { AccountRow, DomainRow } from '../../core/types.ts';
import { randomPassword } from '../../core/util.ts';
import { compressItems } from './archive.ts';
import { makeDirectory, moveToTrash, writeFileAtomic } from './fsops.ts';
import { createFtpAccount } from './ftp.ts';
import { apr1, applyAccountWeb, defaultErrorPage, writeErrorPage, writeHtpasswd } from './web.ts';

const HTML = (title: string, body: string) => `<!doctype html>
<html lang="id">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><link rel="stylesheet" href="/css/style.css"></head>
<body>
${body}
<script src="/js/app.js"></script>
</body>
</html>
`;

// 1x1 transparent PNG
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

export async function seedFiles(ctx: SeedContext) {
  const account: AccountRow | undefined = ctx.accounts[0];
  if (!account) return;
  const w = (rel: string, content: string | Buffer) => writeFileAtomic(account, rel, content, { overwrite: true, ensureParents: true });
  try {
    await w('public_html/index.html', HTML('Toko Kopi Nusantara', '<header><h1>Toko Kopi Nusantara</h1><p>Kopi pilihan dari petani lokal, dikirim ke seluruh Indonesia.</p></header>\n<main><a href="/about.html">Tentang kami</a></main>'));
    await w('public_html/about.html', HTML('Tentang Kami', '<h1>Tentang Kami</h1><p>Berdiri sejak 2019 di Bandung. Kami bekerja sama langsung dengan petani kopi Gayo, Toraja, dan Kintamani.</p>'));
    await w('public_html/css/style.css', 'body{font-family:system-ui,sans-serif;margin:0;color:#1f2937}\nheader{background:#4b2e1e;color:#fff;padding:2rem}\nmain{padding:2rem}\n');
    await w('public_html/js/app.js', "document.addEventListener('DOMContentLoaded', () => console.log('Toko Kopi Nusantara siap.'));\n");
    await w('public_html/robots.txt', 'User-agent: *\nAllow: /\nSitemap: /sitemap.xml\n');
    await w('public_html/images/logo.png', PNG);
    await w('public_html/wp-content/uploads/2026/12/banner-promo.jpg', PNG);
    await w('public_html/wp-content/uploads/2026/11/biji-kopi-gayo.jpg', PNG);
    await w('public_html/unduhan/katalog-produk-2026.txt', 'Katalog Produk 2026\n- Kopi Gayo 250g  Rp 85.000\n- Kopi Toraja 250g  Rp 92.000\n- Kopi Kintamani 250g  Rp 88.000\n');
    await w('public_html/unduhan/daftar-harga.csv', 'produk,harga\nGayo 250g,85000\nToraja 250g,92000\nKintamani 250g,88000\n');
    await w('public_html/area-klien/laporan-bulanan.txt', 'Laporan penjualan Desember 2026\nTotal pesanan: 412\nPendapatan: Rp 36.480.000\n');
    await w('dokumen/laporan-penjualan-2026.csv', 'bulan,pesanan,pendapatan\n10,356,31200000\n11,389,34100000\n12,412,36480000\n');
    await w('dokumen/catatan-rapat.txt', 'Rapat tim 3 Desember 2026\n- Promo Natal dimulai 15 Desember\n- Tambah varian Flores Bajawa\n');
    await w('catatan-server.txt', 'Catatan pribadi: ganti kata sandi database setiap 3 bulan.\n');
    await makeDirectory(account, 'proyek-lama').catch(() => {});
    // an archive so "extract" has something to show
    const zip = new AdmZip();
    zip.addFile('backup-tema/style.css', Buffer.from('/* tema lama */\nbody{color:#333}\n'));
    zip.addFile('backup-tema/readme.txt', Buffer.from('Cadangan tema sebelum pembaruan.\n'));
    await w('proyek-lama/backup-tema.zip', zip.toBuffer());
    await compressItems(account, ['dokumen'], 'dokumen-arsip.tar.gz', 'tar.gz', true).catch(() => {});

    // trash
    await w('public_html/lama/promo-lebaran.html', HTML('Promo Lebaran', '<h1>Promo Lebaran</h1>'));
    await w('public_html/draft-halaman.html', HTML('Draft', '<h1>Draft</h1>'));
    await moveToTrash(account, 'public_html/lama', null).catch(() => {});
    await moveToTrash(account, 'public_html/draft-halaman.html', null).catch(() => {});
  } catch (err) {
    ctx.log(`files: seed berkas dilewati (${(err as Error).message})`);
  }

  const domain = get<DomainRow>('SELECT * FROM domains WHERE account_id = ? AND name = ?', account.id, account.primary_domain);

  // FTP accounts
  const ftp: { name: string; directory: string; quota: number }[] = [
    { name: 'toko', directory: 'public_html', quota: 0 },
    { name: 'desainer', directory: 'public_html/wp-content/uploads', quota: 2048 },
    { name: 'cadangan', directory: 'dokumen', quota: 500 },
  ];
  for (const f of ftp) {
    if (get('SELECT 1 FROM files_ftp_accounts WHERE login = ?', `${f.name}@${account.primary_domain}`)) continue;
    await createFtpAccount(account, { name: f.name, password: `Kp-${randomPassword(14)}`, directory: f.directory, quota_mb: f.quota }).catch((e) => ctx.log(`files: ftp ${f.name} dilewati (${e.message})`));
  }

  // directory privacy
  if (!get('SELECT 1 FROM files_privacy_dirs WHERE account_id = ? AND path = ?', account.id, 'public_html/area-klien')) {
    const id = insert('files_privacy_dirs', { account_id: account.id, path: 'public_html/area-klien', label: 'Area Klien Kopi Nusantara', enabled: 1 });
    for (const u of ['mitra-bandung', 'mitra-jakarta']) insert('files_privacy_users', { dir_id: id, username: u, password_hash: apr1(`Kp-${randomPassword(14)}`) });
    await writeHtpasswd(account, id).catch(() => {});
  }

  // indexes
  run(`INSERT OR IGNORE INTO files_indexes (account_id, path, mode) VALUES (?, 'public_html/unduhan', 'on')`, account.id);
  run(`INSERT OR IGNORE INTO files_indexes (account_id, path, mode) VALUES (?, 'public_html/wp-content/uploads', 'off')`, account.id);

  // hotlink
  run(
    `INSERT OR IGNORE INTO files_hotlink (account_id, enabled, allowed_urls, extensions, allow_direct, redirect_url) VALUES (?, 1, ?, ?, 1, NULL)`,
    account.id, JSON.stringify(['google.com', 'facebook.com', 'instagram.com']), JSON.stringify(['jpg', 'jpeg', 'png', 'gif', 'webp']),
  );

  // custom 404
  if (domain && !get('SELECT 1 FROM files_error_pages WHERE domain_id = ? AND code = 404', domain.id)) {
    const content = defaultErrorPage(404, domain.name).replace('Kembali ke beranda', 'Kembali ke toko kami');
    insert('files_error_pages', { account_id: account.id, domain_id: domain.id, code: 404, content });
    await writeErrorPage(account, domain.id, 404, content).catch(() => {});
  }

  // the other demo accounts: one FTP user for their web developer
  for (const other of ctx.accounts.slice(1)) {
    if (other.status === 'suspended' || get('SELECT 1 FROM files_ftp_accounts WHERE account_id = ?', other.id)) continue;
    await createFtpAccount(other, { name: 'webdev', password: `Kp-${randomPassword(14)}`, directory: 'public_html', quota_mb: 1024 }).catch((e) =>
      ctx.log(`files: ftp webdev@${other.primary_domain} dilewati (${e.message})`),
    );
  }

  await applyAccountWeb(account).catch((e) => ctx.log(`files: nginx dilewati (${e.message})`));
  ctx.log('files: data demo dibuat');
}
