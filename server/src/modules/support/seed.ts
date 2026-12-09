/** Realistic Indonesian demo data: tickets in every status, announcements, canned replies and a small knowledge base. */
import { get, insert, scalar } from '../../core/db.ts';
import type { SeedContext } from '../../core/modules.ts';
import type { UserRow } from '../../core/types.ts';
import { sqlDate } from '../../core/util.ts';
import { ensureDefaultDepartments } from './departments.ts';

const ago = (days: number, hours = 0) => sqlDate(new Date(Date.now() - days * 86400_000 - hours * 3600_000));
const inDays = (days: number) => sqlDate(new Date(Date.now() + days * 86400_000));

interface Msg {
  by: 'customer' | 'staff' | 'note';
  body: string;
  /** hours after the ticket was opened */
  after: number;
}

export async function seedSupport(ctx: SeedContext) {
  if (Number(scalar('SELECT COUNT(*) FROM support_tickets')) > 0) return;
  ensureDefaultDepartments();
  const dept = (like: string) => get<{ id: number }>('SELECT id FROM support_departments WHERE name LIKE ? ORDER BY id LIMIT 1', `%${like}%`)?.id ?? null;
  const tech = dept('Teknis');
  const billing = dept('Tagihan');
  const sales = dept('Penjualan');
  const abuse = dept('Abuse');
  const staff = ctx.superAdmin;
  const reseller = ctx.admins[0] as UserRow | undefined;
  const demoAccount = ctx.accounts[0];
  const demo = get<UserRow>('SELECT * FROM users WHERE id = ?', demoAccount.owner_id)!;
  const managed = ctx.accounts.filter((a) => a.reseller_id && a.owner_id !== demo.id);

  function ticket(o: {
    user: UserRow; accountId?: number | null; department: number | null; subject: string; priority?: string; status: string; days: number;
    assignee?: UserRow | null; messages: Msg[]; rating?: number; comment?: string; escalated?: boolean;
  }) {
    const opened = ago(o.days);
    const last = o.messages[o.messages.length - 1];
    const lastAt = sqlDate(new Date(Date.parse(`${opened.replace(' ', 'T')}Z`) + last.after * 3600_000));
    const id = insert('support_tickets', {
      user_id: o.user.id, account_id: o.accountId ?? null, department_id: o.department, subject: o.subject, priority: o.priority ?? 'normal', status: o.status,
      assignee_id: o.assignee?.id ?? null, escalated_at: o.escalated ? lastAt : null, rating: o.rating ?? null, rating_comment: o.comment ?? null, rated_at: o.rating ? lastAt : null,
      reply_count: o.messages.length - 1, last_reply_at: lastAt, last_reply_by: last.by === 'customer' ? 'customer' : 'staff', closed_at: o.status === 'closed' ? lastAt : null,
      created_at: opened, updated_at: lastAt,
    });
    for (const msg of o.messages) {
      const at = sqlDate(new Date(Date.parse(`${opened.replace(' ', 'T')}Z`) + msg.after * 3600_000));
      insert('support_messages', {
        ticket_id: id, user_id: msg.by === 'customer' ? o.user.id : (o.assignee ?? staff).id, author_role: msg.by === 'customer' ? 'customer' : 'staff', body: msg.body,
        is_internal: msg.by === 'note', created_at: at,
      });
    }
    return id;
  }

  // --- the demo customer
  ticket({
    user: demo, accountId: demoAccount.id, department: tech, subject: 'Website lambat setelah update WordPress', priority: 'high', status: 'answered', days: 2, assignee: staff,
    messages: [
      { by: 'customer', body: `Halo tim support,\n\nSejak saya update WordPress ke versi terbaru kemarin, website ${demoAccount.primary_domain} terasa sangat lambat (kadang sampai 8 detik). Mohon dibantu dicek.\n\nTerima kasih.`, after: 0 },
      { by: 'note', body: 'Cek error log: banyak notice dari plugin cache lama. Kemungkinan konflik dengan PHP 8.4.', after: 1 },
      { by: 'staff', body: 'Halo Pak Andi,\n\nKami sudah menemukan plugin cache lama yang bentrok dengan versi PHP terbaru. Kami menonaktifkannya dan mengaktifkan cache bawaan server. Mohon dicek kembali kecepatan websitenya ya.\n\nSalam,\nTim Dukungan Krevia', after: 3 },
    ],
  });
  ticket({
    user: demo, accountId: demoAccount.id, department: tech, subject: 'Cara mengarahkan domain tambahan ke folder berbeda', status: 'customer-reply', days: 1, assignee: staff,
    messages: [
      { by: 'customer', body: 'Saya sudah menambahkan domain toko-andi.id sebagai addon domain. Bagaimana cara mengarahkannya ke folder /public_html/toko?', after: 0 },
      { by: 'staff', body: 'Buka menu Domain > Addon Domain, klik ikon pensil pada toko-andi.id, lalu ubah "Document Root" menjadi public_html/toko. Simpan perubahan.', after: 2 },
      { by: 'customer', body: 'Sudah saya ubah, tapi masih muncul halaman default. Apakah perlu menunggu propagasi?', after: 5 },
    ],
  });
  ticket({
    user: demo, accountId: demoAccount.id, department: billing, subject: 'Konfirmasi pembayaran perpanjangan paket Bisnis', status: 'closed', days: 12, assignee: staff, rating: 5, comment: 'Respon cepat dan ramah, terima kasih!',
    messages: [
      { by: 'customer', body: 'Saya sudah transfer perpanjangan paket Bisnis kemarin sore. Mohon dikonfirmasi.', after: 0 },
      { by: 'staff', body: 'Pembayaran Anda sudah kami terima dan layanan telah diperpanjang hingga akhir tahun depan. Terima kasih telah menggunakan Krevia!', after: 2 },
    ],
  });
  ticket({
    user: demo, department: sales, subject: 'Tanya upgrade ke paket Pro', priority: 'low', status: 'open', days: 0,
    messages: [{ by: 'customer', body: 'Apa saja perbedaan paket Bisnis dan Pro? Saya berencana menambah 3 domain dan butuh SSD lebih besar.', after: 0 }],
  });
  ticket({
    user: demo, accountId: demoAccount.id, department: tech, subject: 'Email tidak bisa mengirim ke Gmail', priority: 'urgent', status: 'on-hold', days: 4, assignee: staff,
    messages: [
      { by: 'customer', body: 'Email dari info@krevia-demo.id ke Gmail selalu masuk spam bahkan ditolak. Ini mengganggu pesanan pelanggan kami.', after: 0 },
      { by: 'staff', body: 'Kami sedang berkoordinasi dengan tim jaringan untuk memeriksa reputasi IP dan rekaman SPF/DKIM. Tiket kami tahan sementara menunggu hasil pengecekan blacklist (estimasi 1x24 jam).', after: 4 },
    ],
  });

  // --- customers of the reseller (visible to the reseller and the super admin)
  const names = ['Penutupan toko online sementara', 'Backup otomatis tidak berjalan', 'Mohon bantu pindah website dari hosting lama'];
  managed.slice(0, 3).forEach((a, i) => {
    const owner = get<UserRow>('SELECT * FROM users WHERE id = ?', a.owner_id)!;
    // the account's own reseller handles it (never another reseller); fall back to the super admin
    const handler = ctx.admins.find((r) => r.id === a.reseller_id) ?? staff;
    ticket({
      user: owner, accountId: a.id, department: i === 2 ? sales : tech, subject: names[i], priority: i === 1 ? 'high' : 'normal',
      status: i === 0 ? 'open' : i === 1 ? 'answered' : 'closed', days: i + 1, assignee: i === 0 ? null : handler, escalated: i === 1,
      messages:
        i === 0
          ? [{ by: 'customer', body: 'Saya ingin menonaktifkan toko online sementara selama libur panjang. Bagaimana caranya tanpa menghapus data?', after: 0 }]
          : i === 1
            ? [
                { by: 'customer', body: 'Backup harian di akun saya terakhir berhasil 5 hari lalu. Mohon dicek.', after: 0 },
                { by: 'staff', body: 'Kami cek terlebih dahulu jadwal backup di server. Mohon tunggu sebentar.', after: 2 },
              ]
            : [
                { by: 'customer', body: 'Kami baru pindah dari hosting lama. Bisakah dibantu memindahkan website WordPress beserta emailnya?', after: 0 },
                { by: 'staff', body: 'Tentu, kami bantu migrasi gratis. Mohon kirim detail cPanel hosting lama melalui balasan tiket ini.', after: 3 },
              ],
    });
  });
  const abuser = ctx.customers.find((c) => c.id !== demo.id);
  if (abuser) {
    ticket({
      user: abuser, department: abuse, subject: 'Laporan email phishing mengatasnamakan domain kami', priority: 'urgent', status: 'open', days: 0,
      messages: [{ by: 'customer', body: 'Ada email phishing yang memakai domain kami sebagai pengirim. Mohon bantuan memperketat SPF/DMARC.', after: 0 }],
    });
  }

  // --- announcements
  const ann = (a: { audience?: string; reseller?: number | null; title: string; body: string; level?: string; pinned?: boolean; starts?: string | null; ends?: string | null; published?: boolean; days?: number; author?: number }) =>
    insert('support_announcements', {
      author_id: a.author ?? staff.id, audience: a.audience ?? 'all', reseller_id: a.reseller ?? null, title: a.title, body: a.body, level: a.level ?? 'info', pinned: a.pinned ?? false,
      is_published: a.published ?? true, starts_at: a.starts ?? null, ends_at: a.ends ?? null, created_at: ago(a.days ?? 1), updated_at: ago(a.days ?? 1),
    });
  ann({
    title: 'Pemeliharaan server terjadwal Minggu dini hari', level: 'warning', pinned: true, days: 1, ends: inDays(5),
    body: 'Kami akan melakukan **pemeliharaan server** pada hari Minggu pukul 01.00 - 03.00 WIB. Website dan email mungkin terputus singkat (kurang dari 10 menit).\n\nTerima kasih atas pengertian Anda.',
  });
  ann({ title: 'Fitur baru: Backup ke penyimpanan S3', level: 'success', days: 3, audience: 'customers', body: 'Sekarang Anda dapat menyimpan backup ke penyimpanan S3 (mis. IDCloudHost, Wasabi, atau MinIO). Buka menu **Backup** untuk mencoba.' });
  ann({ title: 'Selamat datang di Krevia Panel', level: 'info', days: 10, body: 'Kelola website, email, database, dan domain Anda dari satu tempat. Butuh bantuan? Buka tiket atau baca **Pusat Bantuan**.' });
  ann({ title: 'Pembaruan kebijakan keamanan: 2FA wajib untuk staf', level: 'danger', days: 2, audience: 'admins', body: 'Mulai bulan depan seluruh admin dan reseller wajib mengaktifkan autentikasi dua langkah (2FA).' });
  if (reseller) {
    ann({ title: 'Promo diskon 20% perpanjangan tahunan', level: 'success', days: 1, audience: 'reseller_customers', reseller: reseller.id, author: reseller.id, ends: inDays(20), body: 'Perpanjang paket hosting Anda untuk 12 bulan sekarang dan dapatkan **diskon 20%**. Hubungi kami untuk detailnya.' });
  }
  ann({ title: 'Maintenance jaringan (selesai)', level: 'info', days: 20, ends: ago(18), body: 'Pemeliharaan jaringan telah selesai. Terima kasih.' });
  ann({ title: 'Webinar keamanan website (draf)', level: 'info', days: 0, published: false, body: 'Draf: webinar keamanan website bersama tim Krevia.' });
  ann({ title: 'Penambahan lokasi server baru', level: 'info', days: 0, starts: inDays(7), body: 'Segera hadir: lokasi server baru di Jakarta untuk latensi lebih rendah.' });

  // --- canned replies
  const canned: [string, string, number | null][] = [
    ['Salam pembuka', 'Halo,\n\nTerima kasih telah menghubungi tim dukungan Krevia. Kami sedang memeriksa laporan Anda dan akan segera memberikan kabar.', null],
    ['Minta detail error', 'Agar kami dapat membantu lebih cepat, mohon sertakan:\n- alamat website/domain\n- tangkapan layar pesan error\n- waktu kejadian (tanggal dan jam)', tech],
    ['Pembayaran diterima', 'Pembayaran Anda sudah kami terima dan layanan telah aktif/diperpanjang. Terima kasih!', billing],
    ['Reset kata sandi email', 'Anda dapat mengganti kata sandi email melalui menu **Email > Akun Email > Ubah Kata Sandi**. Jika masih kesulitan, balas tiket ini.', tech],
  ];
  for (const [title, body, d] of canned) insert('support_canned_replies', { owner_id: null, title, body, department_id: d });

  seedKb(staff.id);
  ctx.log('support: tiket, pengumuman, dan pusat bantuan demo dibuat');
}

function seedKb(authorId: number) {
  if (Number(scalar('SELECT COUNT(*) FROM support_kb_categories')) > 0) return;
  const cat = (name: string, slug: string, description: string, icon: string, sort: number) =>
    insert('support_kb_categories', { name, slug, description, icon, sort_order: sort });
  const cStart = cat('Memulai', 'memulai', 'Panduan dasar untuk pengguna baru.', 'rocket', 1);
  const cEmail = cat('Email', 'email', 'Membuat akun email, forwarder, dan mengatasi masalah pengiriman.', 'mail', 2);
  const cWeb = cat('Website & Domain', 'website-domain', 'Domain, DNS, SSL, dan pengelolaan website.', 'globe', 3);
  const cDb = cat('Database', 'database', 'MySQL, PostgreSQL, dan phpMyAdmin.', 'database', 4);
  const cSec = cat('Keamanan', 'keamanan', 'Menjaga akun dan website tetap aman.', 'shield', 5);

  const art = (category: number, title: string, slug: string, summary: string, tags: string[], body: string, opts: { featured?: boolean; views?: number; yes?: number; no?: number } = {}) =>
    insert('support_kb_articles', {
      category_id: category, author_id: authorId, title, slug, summary, body, tags, is_published: true, is_featured: opts.featured ?? false,
      views: opts.views ?? 0, helpful_yes: opts.yes ?? 0, helpful_no: opts.no ?? 0, published_at: ago(14), created_at: ago(14), updated_at: ago(7),
    });

  art(cStart, 'Cara login pertama kali ke panel', 'cara-login-pertama-kali', 'Langkah masuk ke panel hosting dan mengganti kata sandi awal.', ['login', 'pemula'],
    '# Login pertama kali\n\n1. Buka alamat panel dari email selamat datang.\n2. Masukkan **username** dan kata sandi sementara.\n3. Ganti kata sandi di menu **Profil > Keamanan**.\n\n> Aktifkan autentikasi dua langkah (2FA) agar akun lebih aman.', { featured: true, views: 320, yes: 41, no: 3 });
  art(cStart, 'Mengunggah website ke hosting', 'mengunggah-website', 'Unggah file website lewat File Manager atau FTP.', ['file manager', 'ftp', 'upload'],
    '# Mengunggah website\n\n## Lewat File Manager\n1. Buka **File Manager** dan masuk ke folder `public_html`.\n2. Klik **Unggah** lalu pilih file ZIP.\n3. Klik kanan file ZIP dan pilih **Ekstrak**.\n\n## Lewat FTP\nGunakan FileZilla dengan host domain Anda, port 21, dan akun FTP dari menu **FTP**.', { featured: true, views: 280, yes: 36, no: 5 });
  art(cEmail, 'Membuat akun email dan mengaksesnya di ponsel', 'membuat-akun-email', 'Buat alamat email profesional dan pasang di aplikasi email.', ['email', 'imap', 'smtp'],
    '# Membuat akun email\n\n1. Buka menu **Email > Akun Email**.\n2. Klik **Buat Akun**, isi nama dan kata sandi.\n\n## Pengaturan aplikasi email\n| Pengaturan | Nilai |\n|---|---|\n| IMAP | mail.domain-anda.id, port 993 (SSL) |\n| SMTP | mail.domain-anda.id, port 465 (SSL) |', { featured: true, views: 410, yes: 52, no: 4 });
  art(cEmail, 'Email masuk ke folder spam, apa yang harus dilakukan?', 'email-masuk-spam', 'Periksa SPF, DKIM, dan DMARC agar email Anda terkirim dengan baik.', ['spam', 'spf', 'dkim', 'dmarc'],
    '# Email masuk spam\n\nPastikan tiga rekaman berikut aktif di menu **Email > Pengiriman Email**:\n\n- **SPF** - mengizinkan server kami mengirim email atas nama domain Anda.\n- **DKIM** - tanda tangan digital pada setiap email.\n- **DMARC** - kebijakan penanganan email palsu.\n\nHindari mengirim email massal dari akun biasa.', { views: 190, yes: 22, no: 6 });
  art(cWeb, 'Mengarahkan domain ke hosting (nameserver)', 'mengarahkan-domain-nameserver', 'Ganti nameserver domain agar mengarah ke server kami.', ['domain', 'dns', 'nameserver'],
    '# Mengarahkan domain\n\n1. Masuk ke registrar domain Anda.\n2. Ubah **nameserver** menjadi `ns1.krevia.id` dan `ns2.krevia.id`.\n3. Tunggu propagasi DNS (biasanya 1-24 jam).', { views: 260, yes: 30, no: 2 });
  art(cWeb, 'Memasang SSL gratis (Let\'s Encrypt)', 'memasang-ssl-gratis', 'Aktifkan HTTPS pada domain Anda dengan satu klik.', ['ssl', 'https', 'letsencrypt'],
    '# SSL gratis\n\nBuka **SSL/TLS > Let\'s Encrypt**, pilih domain, lalu klik **Terbitkan**. Sertifikat diperpanjang otomatis.\n\nAktifkan **Paksa HTTPS** di menu Domain agar semua pengunjung memakai koneksi aman.', { featured: true, views: 350, yes: 44, no: 1 });
  art(cDb, 'Membuat database dan pengguna MySQL', 'membuat-database-mysql', 'Buat database baru untuk WordPress atau aplikasi lain.', ['mysql', 'database', 'wordpress'],
    '# Membuat database MySQL\n\n1. Buka **Database > MySQL**.\n2. Klik **Buat Database** dan beri nama.\n3. Buat pengguna dan berikan hak akses ke database tersebut.\n\nCatat nama database, pengguna, dan kata sandi untuk file `wp-config.php`.', { views: 230, yes: 27, no: 3 });
  art(cSec, 'Mengaktifkan autentikasi dua langkah (2FA)', 'mengaktifkan-2fa', 'Lindungi akun dengan kode dari aplikasi autentikator.', ['2fa', 'keamanan', 'login'],
    '# Mengaktifkan 2FA\n\n1. Buka **Profil > Keamanan**.\n2. Pindai kode QR dengan Google Authenticator atau Authy.\n3. Masukkan kode 6 digit untuk konfirmasi.\n4. **Simpan kode pemulihan** di tempat aman.', { views: 150, yes: 19, no: 0 });
}
