/** Demo data (sim installs): Indonesian sample databases with real rows in the SQLite emulation. */
import { run } from '../../core/db.ts';
import type { SeedContext } from '../../core/modules.ts';
import { patchSetting } from '../../core/settings.ts';
import { sys } from '../../core/system.ts';
import type { AccountRow } from '../../core/types.ts';
import type { DbPolicy } from './admin.ts';
import { addRemoteHost, createDatabase, createUser, getDb, refreshSize, reserveBackup, runBackup, setGrant, type DbRec } from './ops.ts';
import { simOpenInternal } from './sim.ts';

const KOTA = ['Jakarta', 'Bandung', 'Surabaya', 'Medan', 'Semarang', 'Yogyakarta', 'Makassar', 'Denpasar', 'Palembang', 'Malang'];
const NAMA = ['Andi Pratama', 'Siti Rahmawati', 'Budi Santoso', 'Dewi Puspitasari', 'Agus Wijaya', 'Rina Kartika', 'Hendra Saputra', 'Putri Anggraini', 'Eko Prasetyo', 'Wulan Sari', 'Rizky Maulana', 'Maya Puspita', 'Dimas Saputra', 'Nur Hidayah', 'Fajar Nugroho'];
const PRODUK: [string, string, number][] = [
  ['Kopi Arabika Gayo 250g', 'Kopi', 85000], ['Kopi Robusta Lampung 500g', 'Kopi', 72000], ['Teh Hitam Pagilaran 100g', 'Teh', 28000], ['Gula Aren Cair 500ml', 'Bahan Dapur', 36000],
  ['Batik Tulis Pekalongan', 'Fashion', 450000], ['Kemeja Batik Cap Pria', 'Fashion', 189000], ['Tas Anyaman Rotan', 'Kerajinan', 215000], ['Sambal Roa Manado 200g', 'Makanan', 45000],
  ['Keripik Tempe Malang', 'Makanan', 22000], ['Madu Hutan Sumbawa 650ml', 'Makanan', 130000], ['Minyak Kelapa Murni 250ml', 'Bahan Dapur', 58000], ['Dodol Garut Rasa Durian', 'Makanan', 32000],
  ['Kain Tenun Ikat Sumba', 'Fashion', 780000], ['Gantungan Kunci Wayang', 'Kerajinan', 15000], ['Kopi Toraja Sapan 250g', 'Kopi', 98000], ['Rendang Kemasan 300g', 'Makanan', 95000],
];

function exec(db: DbRec, fn: (h: ReturnType<typeof simOpenInternal>) => void) {
  const h = simOpenInternal(db.engine, db.name);
  try {
    h.exec('BEGIN');
    fn(h);
    h.exec('COMMIT');
  } finally {
    h.close();
  }
}

function fillToko(db: DbRec, rand: () => number) {
  exec(db, (h) => {
    h.exec(`
      CREATE TABLE produk (id INTEGER PRIMARY KEY AUTOINCREMENT, nama TEXT NOT NULL, kategori TEXT NOT NULL, harga INTEGER NOT NULL, stok INTEGER NOT NULL DEFAULT 0, aktif INTEGER NOT NULL DEFAULT 1, dibuat TEXT);
      CREATE TABLE pelanggan (id INTEGER PRIMARY KEY AUTOINCREMENT, nama TEXT NOT NULL, email TEXT NOT NULL UNIQUE, kota TEXT, telepon TEXT, terdaftar TEXT);
      CREATE TABLE pesanan (id INTEGER PRIMARY KEY AUTOINCREMENT, pelanggan_id INTEGER NOT NULL REFERENCES pelanggan(id), tanggal TEXT NOT NULL, total INTEGER NOT NULL, status TEXT NOT NULL, metode_bayar TEXT);
      CREATE TABLE pesanan_item (id INTEGER PRIMARY KEY AUTOINCREMENT, pesanan_id INTEGER NOT NULL REFERENCES pesanan(id), produk_id INTEGER NOT NULL REFERENCES produk(id), jumlah INTEGER NOT NULL, harga_satuan INTEGER NOT NULL);
      CREATE INDEX idx_pesanan_tanggal ON pesanan(tanggal);
      CREATE INDEX idx_pesanan_pelanggan ON pesanan(pelanggan_id);
    `);
    const day = (n: number) => new Date(Date.now() - n * 86400_000).toISOString().slice(0, 10);
    const ip = h.prepare('INSERT INTO produk (nama, kategori, harga, stok, dibuat) VALUES (?, ?, ?, ?, ?)');
    PRODUK.forEach(([n, k, p], i) => ip.run(n, k, p, Math.floor(rand() * 120), day(200 - i * 7)));
    const ic = h.prepare('INSERT INTO pelanggan (nama, email, kota, telepon, terdaftar) VALUES (?, ?, ?, ?, ?)');
    for (let i = 0; i < 30; i++) {
      const nama = NAMA[i % NAMA.length] + (i >= NAMA.length ? ` ${i}` : '');
      ic.run(nama, `${nama.toLowerCase().replace(/[^a-z0-9]+/g, '.')}@contoh.example`, KOTA[Math.floor(rand() * KOTA.length)], `0812${String(10_000_000 + Math.floor(rand() * 89_999_999))}`, day(300 - i * 9));
    }
    const io = h.prepare('INSERT INTO pesanan (pelanggan_id, tanggal, total, status, metode_bayar) VALUES (?, ?, ?, ?, ?)');
    const ii = h.prepare('INSERT INTO pesanan_item (pesanan_id, produk_id, jumlah, harga_satuan) VALUES (?, ?, ?, ?)');
    const status = ['selesai', 'selesai', 'selesai', 'dikirim', 'diproses', 'dibatalkan'];
    const bayar = ['Transfer BCA', 'QRIS', 'GoPay', 'Virtual Account Mandiri', 'COD'];
    for (let i = 0; i < 60; i++) {
      let total = 0;
      const items: [number, number, number][] = [];
      for (let k = 0; k < 1 + Math.floor(rand() * 3); k++) {
        const pr = Math.floor(rand() * PRODUK.length);
        const qty = 1 + Math.floor(rand() * 3);
        items.push([pr + 1, qty, PRODUK[pr][2]]);
        total += qty * PRODUK[pr][2];
      }
      const id = Number(io.run(1 + Math.floor(rand() * 30), day(Math.floor(rand() * 120)), total, status[Math.floor(rand() * status.length)], bayar[Math.floor(rand() * bayar.length)]).lastInsertRowid);
      for (const [p, q, h2] of items) ii.run(id, p, q, h2);
    }
  });
}

function fillWp(db: DbRec) {
  exec(db, (h) => {
    h.exec(`
      CREATE TABLE wp_options (option_id INTEGER PRIMARY KEY AUTOINCREMENT, option_name TEXT NOT NULL UNIQUE, option_value TEXT NOT NULL, autoload TEXT NOT NULL DEFAULT 'yes');
      CREATE TABLE wp_users (ID INTEGER PRIMARY KEY AUTOINCREMENT, user_login TEXT NOT NULL, user_email TEXT NOT NULL, display_name TEXT, user_registered TEXT);
      CREATE TABLE wp_posts (ID INTEGER PRIMARY KEY AUTOINCREMENT, post_author INTEGER NOT NULL, post_date TEXT, post_title TEXT NOT NULL, post_content TEXT, post_status TEXT NOT NULL DEFAULT 'publish', post_type TEXT NOT NULL DEFAULT 'post');
      CREATE TABLE wp_comments (comment_ID INTEGER PRIMARY KEY AUTOINCREMENT, comment_post_ID INTEGER NOT NULL, comment_author TEXT, comment_content TEXT, comment_approved TEXT DEFAULT '1');
    `);
    const o = h.prepare('INSERT INTO wp_options (option_name, option_value) VALUES (?, ?)');
    o.run('siteurl', 'https://krevia-demo.id'); o.run('blogname', 'Warung Nusantara'); o.run('blogdescription', 'Cerita kuliner dan UMKM Indonesia'); o.run('timezone_string', 'Asia/Jakarta');
    h.prepare('INSERT INTO wp_users (user_login, user_email, display_name, user_registered) VALUES (?, ?, ?, ?)').run('admin', 'admin@krevia-demo.id', 'Andi Pratama', '2025-01-15 09:00:00');
    const p = h.prepare('INSERT INTO wp_posts (post_author, post_date, post_title, post_content, post_type) VALUES (1, ?, ?, ?, ?)');
    ['Resep Soto Betawi Autentik', 'Tips Memulai Usaha Kuliner dari Rumah', 'Mengenal Kopi Gayo dari Aceh', 'Cara Foto Produk Makanan dengan Ponsel', 'Daftar Pasar Tradisional Terbaik di Bandung', 'Strategi Harga untuk UMKM'].forEach((t, i) =>
      p.run(`2026-0${1 + (i % 9)}-1${i} 08:30:00`, t, `<p>${t} — artikel contoh untuk demo Krevia Panel.</p>`, 'post'));
    p.run('2025-01-15 09:10:00', 'Tentang Kami', '<p>Warung Nusantara adalah blog kuliner.</p>', 'page');
    const c = h.prepare('INSERT INTO wp_comments (comment_post_ID, comment_author, comment_content) VALUES (?, ?, ?)');
    c.run(1, 'Siti', 'Resepnya mantap, sudah saya coba!'); c.run(3, 'Budi', 'Kopi Gayo memang juara.'); c.run(2, 'Dewi', 'Terima kasih tipsnya, sangat membantu.');
  });
}

function fillAnalitik(db: DbRec, rand: () => number) {
  exec(db, (h) => {
    h.exec(`
      CREATE TABLE kunjungan (id INTEGER PRIMARY KEY AUTOINCREMENT, hari TEXT NOT NULL, halaman TEXT NOT NULL, pengunjung INTEGER NOT NULL, durasi_detik INTEGER);
      CREATE TABLE laporan_bulanan (bulan TEXT PRIMARY KEY, total_pengunjung INTEGER NOT NULL, pesanan INTEGER NOT NULL, pendapatan INTEGER NOT NULL);
    `);
    const k = h.prepare('INSERT INTO kunjungan (hari, halaman, pengunjung, durasi_detik) VALUES (?, ?, ?, ?)');
    const pages = ['/', '/produk', '/keranjang', '/blog', '/kontak'];
    for (let d = 0; d < 20; d++) for (const pg of pages) k.run(new Date(Date.now() - d * 86400_000).toISOString().slice(0, 10), pg, 40 + Math.floor(rand() * 400), 20 + Math.floor(rand() * 240));
    const l = h.prepare('INSERT INTO laporan_bulanan VALUES (?, ?, ?, ?)');
    ['2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11'].forEach((b, i) => l.run(b, 8000 + i * 900 + Math.floor(rand() * 500), 210 + i * 18, 31_000_000 + i * 2_400_000));
  });
}

function fillSmall(db: DbRec, rand: () => number) {
  exec(db, (h) => {
    h.exec('CREATE TABLE pengunjung (id INTEGER PRIMARY KEY AUTOINCREMENT, nama TEXT, pesan TEXT, waktu TEXT)');
    const s = h.prepare('INSERT INTO pengunjung (nama, pesan, waktu) VALUES (?, ?, ?)');
    for (let i = 0; i < 8; i++) s.run(NAMA[Math.floor(rand() * NAMA.length)], 'Terima kasih, situsnya bagus!', new Date(Date.now() - i * 86400_000).toISOString().slice(0, 19).replace('T', ' '));
  });
}

async function attempt(ctx: SeedContext, what: string, fn: () => Promise<unknown>) {
  try {
    await fn();
  } catch (e: any) {
    ctx.log(`databases seed: ${what}: ${e?.message ?? e}`);
  }
}

export async function seedDemo(ctx: SeedContext): Promise<void> {
  if (sys.isLinux) return; // never create sample databases on a real server
  const main = ctx.accounts[0] as AccountRow | undefined;
  if (!main) return;
  const pw = 'Demo-Pass-2026!';

  await attempt(ctx, 'main account', async () => {
    const toko = await createDatabase(main, { engine: 'mysql', name: `${main.username}_toko` });
    const wp = await createDatabase(main, { engine: 'mysql', name: `${main.username}_wp` });
    fillToko(toko, ctx.rand);
    fillWp(wp);
    const uToko = await createUser(main, { engine: 'mysql', username: `${main.username}_toko`, password: pw });
    const uWp = await createUser(main, { engine: 'mysql', username: `${main.username}_wp`, password: pw });
    const uRo = await createUser(main, { engine: 'mysql', username: `${main.username}_laporan`, password: pw });
    await setGrant(toko, uToko, ['ALL']);
    await setGrant(wp, uWp, ['ALL']);
    await setGrant(toko, uRo, ['SELECT']);
    patchSetting<DbPolicy>('databases', { allow_remote: true }); // demo data only (sim): production starts with remote access closed
    await addRemoteHost(main, 'mysql', '198.51.100.30', 'Kantor Jakarta');
    await addRemoteHost(main, 'mysql', '198.51.100.17', 'Server staging');
    for (const d of [toko, wp]) await refreshSize(getDb(d.id)!);
    // two backups of the shop database, one a few days old
    const b1 = await reserveBackup(getDb(toko.id)!, 'manual', 'Sebelum promo akhir tahun');
    await runBackup(b1.id);
    run("UPDATE db_backups SET created_at = datetime('now', '-6 days') WHERE id = ?", b1.id);
    const b2 = await reserveBackup(getDb(toko.id)!, 'manual', null);
    await runBackup(b2.id);
  });

  await attempt(ctx, 'postgresql', async () => {
    const an = await createDatabase(main, { engine: 'postgresql', name: `${main.username}_analitik` });
    fillAnalitik(an, ctx.rand);
    const u = await createUser(main, { engine: 'postgresql', username: `${main.username}_analitik`, password: pw });
    await setGrant(an, u, ['ALL']);
    await refreshSize(getDb(an.id)!);
  });

  for (const acc of ctx.accounts.slice(1, 5)) {
    await attempt(ctx, acc.username, async () => {
      const d = await createDatabase(acc, { engine: 'mysql', name: `${acc.username}_web` });
      fillSmall(d, ctx.rand);
      const u = await createUser(acc, { engine: 'mysql', username: `${acc.username}_web`, password: pw });
      await setGrant(d, u, ['ALL']);
      await refreshSize(getDb(d.id)!);
    });
  }
}
