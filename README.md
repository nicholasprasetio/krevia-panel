# Krevia Panel (K-Panel)

Panel kontrol hosting web yang **gratis dan sumber terbuka**, dengan cakupan fungsi setara cPanel, WHM, dan AdminBolt. Dibuat untuk bisnis hosting publik PT Prasetio Kreasi Digital. Biaya lisensi panel: **Rp 0**. Semua perangkat lunak yang dipasangnya (Nginx, PHP-FPM, MariaDB, PostgreSQL, BIND, Postfix, Dovecot, Rspamd, dan lain-lain) juga gratis.

> Dokumen ini ditulis untuk staf hosting dan pelaku usaha, bukan hanya programmer. Istilah teknis dijelaskan seperlunya. Detail lengkap ada di folder `docs/`.

## Daftar isi

1. [Mengapa K-Panel](#mengapa-k-panel)
2. [Tiga peran pengguna](#tiga-peran-pengguna)
3. [Ringkasan fitur](#ringkasan-fitur)
4. [Susunan perangkat lunak Linux](#susunan-perangkat-lunak-linux)
5. [Mencoba secara lokal (mode demo/sim)](#mencoba-secara-lokal-mode-demosim)
6. [Pemasangan di server produksi](#pemasangan-di-server-produksi)
7. [Model keamanan](#model-keamanan)
8. [Struktur proyek](#struktur-proyek)
9. [Menjalankan pengujian](#menjalankan-pengujian)
10. [Lisensi](#lisensi)
11. [Status dan batasan](#status--batasan)

## Mengapa K-Panel

- **Rp 0 untuk lisensi.** Tidak ada biaya per akun atau per server. Pengganti produk berbayar yang biasa menyertai cPanel (CloudLinux, Imunify360, LiteSpeed, Softaculous, JetBackup, dan sejenisnya) memakai alternatif gratis.
- **Satu panel untuk tiga kebutuhan.** Area pelanggan (seperti cPanel), area admin/reseller dan super admin (seperti WHM), serta modul penagihan dan tiket bantuan bawaan.
- **Bahasa Indonesia dan Inggris.** Antarmuka web dua bahasa, dengan tema terang/gelap.
- **Bisa dicoba tanpa server.** Mode simulasi (`sim`) berjalan di Windows, macOS, atau Linux biasa tanpa menyentuh sistem operasi Anda.

## Tiga peran pengguna

| Peran | Setara | Boleh apa |
|---|---|---|
| **Super Admin** | WHM root | Semua hal: pengaturan panel, branding, server dan layanan, pembaruan sistem, firewall dan Fail2ban, tujuan cadangan, kelola administrator dan reseller, semua pelanggan dan akun, semua paket. |
| **Admin / Reseller** | WHM reseller | Mengelola pelanggan dan akun hosting miliknya sendiri. Hak aksesnya diatur lewat **ACL** (daftar izin per modul, misalnya `customers.manage`, `packages.manage`, `dns.manage`, `billing.manage`) dan dibatasi **plafon sumber daya** (jumlah akun, disk, bandwidth, dengan opsi *overselling*) yang ditetapkan Super Admin. Reseller dengan izin `packages.manage` bisa membuat dan mengubah **paket hosting miliknya sendiri** (paket global Super Admin hanya bisa dilihat), tetapi tidak boleh memberi CPU, memori, proses, inode, atau laju email "tak terbatas" dan hanya bisa mengaktifkan shell bila punya izin `accounts.shell`. **Branding/white-label hanya milik Super Admin**; reseller tidak punya pengaturan branding sendiri. |
| **Pelanggan** | cPanel | Mengelola akun hosting miliknya: domain, file, email, database, SSL, cadangan, aplikasi, cron, DNS, PHP, 2FA, tiket, dan tagihan. Fitur yang tampil mengikuti paket hosting yang dibeli. |

Staf (Super Admin dan Admin) bisa membuka panel hosting pelanggan yang ada dalam cakupannya. Staf yang punya izin `accounts.impersonate` (aktif bawaan untuk reseller baru) bisa masuk sebagai pelanggan miliknya (*login-as*) untuk membantu; fitur ini hanya jalan dari sesi login di browser (bukan lewat token API) dan tidak bisa dipakai untuk masuk sebagai Super Admin. Izin yang **tidak** aktif bawaan: `accounts.limits`, `accounts.shell`, `backups.import`, `server.ips`, dan `devtools.terminal`.

## Ringkasan fitur

Daftar lengkap per modul ada di [docs/FEATURES.md](docs/FEATURES.md). Panduan langkah demi langkah ada di [docs/PANDUAN.md](docs/PANDUAN.md).

**Akun dan pengguna**
- Paket hosting (batas disk, bandwidth, jumlah email/database/domain, versi PHP yang boleh, daftar fitur, harga bulanan/tahunan).
- Akun hosting: buat, ubah, suspend/aktifkan kembali, terminasi, ganti paket, kelola batas khusus per akun, aksi massal.
- Administrator, reseller (dengan ACL dan plafon), pelanggan.

**Domain dan DNS**
- Domain tambahan, subdomain, alias, pengalihan (redirect), mode perawatan, paksa HTTPS, www/non-www.
- Editor zona DNS (A, AAAA, CNAME, MX, TXT, SRV, CAA, NS, PTR, ALIAS) dengan cek kesehatan dan alat pencarian DNS, Dynamic DNS, template DNS, nameserver, DNS sekunder, DNSSEC.

**Email**
- Akun email, penerusan, balasan otomatis, alamat bawaan (catch-all), filter, milis, perutean email, webmail Roundcube.
- Konfigurasi perangkat per kotak surat: tampilan host/port IMAP, POP3, SMTP, plus berkas konfigurasi otomatis untuk **Thunderbird** (autoconfig), **Outlook** (autodiscover), dan **iPhone/Mac** (`.mobileconfig`). Panel juga membuat CNAME `autoconfig` dan `autodiscover` di zona domain bila bisa.
- Filter spam, DKIM/SPF/DMARC, pelacakan pengiriman. Admin: antrean email, batas kirim, Rspamd, log email.

**File**
- File Manager, penggunaan disk, akun FTP, privasi folder, hotlink protection, halaman error khusus.

**Database**
- MariaDB/MySQL dan PostgreSQL, wizard database, akses jarak jauh, cadangan database, pengelola database bawaan (tanpa phpMyAdmin).

**Keamanan dan SSL**
- SSL/TLS dengan Let's Encrypt/ZeroSSL (AutoSSL), sertifikat khusus, CSR.
- Blokir IP, kunci SSH, ModSecurity, blokir bot AI, pemindai malware (ClamAV).
- Admin: firewall (UFW), Fail2ban, perlindungan login panel, penasihat keamanan.

**Perangkat lunak dan pengembang**
- Pemasang aplikasi 1-klik (WordPress, WooCommerce, Joomla, Drupal, PrestaShop, OpenCart, phpBB, MediaWiki, Matomo, Grav, Laravel, Moodle).
- Pengelola WordPress (butuh fitur "Manajer WordPress" di paket): plugin dan tema, pembaruan, **login admin sekali klik** (tautan sekali pakai yang berlaku 60 detik), mode perawatan, cari-ganti URL/teks, dan **staging** (salinan situs ke subdomain baru lengkap dengan database-nya; memakai jatah subdomain dan database paket).
- Versi PHP per domain, pengaturan PHP (INI), aplikasi Node.js/Python, Git (deploy), Cron Jobs, Terminal, Redis.

**Cadangan**
- Cadangan penuh atau sebagian oleh pelanggan, jadwal otomatis (harian/mingguan/bulanan, dengan jumlah salinan yang disimpan), tujuan lokal/SFTP (rsync opsional)/S3, pemulihan, impor cadangan cPanel (izin `backups.import`, tidak aktif bawaan untuk reseller).

**Operasional**
- Statistik pengunjung dan bandwidth, log, pemakaian sumber daya, beban server, manajer proses.
- Layanan server, pembaruan sistem, alamat IP, Nginx, log server.
- Tiket bantuan, pengumuman, pusat bantuan (basis pengetahuan).
- Tagihan: invoice (PPN bawaan 11%), instruksi pembayaran (transfer bank dan QRIS, pelanggan mengunggah bukti lalu staf memverifikasi), invoice perpanjangan yang dibuat otomatis menjelang jatuh tempo, pengingat, penangguhan otomatis bila terlambat (terminasi otomatis tersedia tetapi mati bawaan), laporan pendapatan. Belum ada pembayaran online lewat payment gateway.
- Log audit, tugas latar belakang, log perintah, branding (white-label), cadangan konfigurasi panel.

Dokumen API tiap modul ada di [docs/api/](docs/api/).

## Susunan perangkat lunak Linux

Target sistem operasi: **Ubuntu 26.04 LTS**. Rinciannya di [docs/LINUX_STACK.md](docs/LINUX_STACK.md).

| Fungsi | Perangkat lunak |
|---|---|
| Web server | Nginx |
| PHP | PHP-FPM; installer memasang PHP 8.5 dari repositori Ubuntu. Versi 7.4 sampai 8.4 dipasang Super Admin dari menu Software > Versi PHP, dan panel menambahkan PPA `ondrej/php` untuk itu |
| Database | MariaDB, PostgreSQL |
| DNS | BIND9 |
| Email | Postfix, Dovecot 2.4 (+ Sieve), Rspamd (+ Redis), Roundcube |
| FTP | Pure-FTPd |
| SSL | acme.sh (Let's Encrypt / ZeroSSL) |
| Keamanan | UFW, Fail2ban, ClamAV, ModSecurity (+ OWASP CRS) |
| Lainnya | wp-cli, Composer, Node.js (tarball resmi nodejs.org di `/opt/node`), Python 3, Git |

Panel sendiri berjalan di Node.js (server Fastify 5, antarmuka React 19 + Vite + Tailwind 4) dengan database SQLite.

## Mencoba secara lokal (mode demo/sim)

Cara ini aman untuk evaluasi: panel berjalan dalam **mode simulasi** (`KP_MODE` tidak diisi `linux`). Perintah sistem hanya disimulasikan dan berkas ditulis ke folder `data/sandbox/` di dalam proyek, bukan ke komputer Anda.

Syarat: **Node.js 24 atau lebih baru** (disarankan 26) dan npm. Berjalan di Windows maupun Linux.

**Cara A: mode pengembangan (paling cepat)**

```bash
# 1. Pasang dependensi persis sesuai package-lock.json (dari folder utama proyek)
npm ci

# 2. Jalankan server API + antarmuka web
npm run dev
```

Bila belum ada `data/krevia.db`, `npm run dev` otomatis mengisi data contoh (demo) terlebih dulu. Lalu buka:

- Antarmuka web (Vite): `http://localhost:5173` (meneruskan `/api` ke server)
- Server API: `http://localhost:2087`

**Cara B: tanpa Vite, satu server melayani semuanya**

```bash
npm ci
npm run build      # membangun antarmuka web ke web/dist
npm run seed       # mengisi data contoh (menghapus data panel yang ada, lihat tabel di bawah)
npm start          # buka http://localhost:2087
```

`npm start` **tidak** mengisi data contoh sendiri. Pada database kosong, panel menampilkan halaman penyiapan (`/setup`) untuk membuat Super Admin pertama, atau jalankan `npm run seed` dulu seperti di atas. Server mendengarkan di semua antarmuka jaringan secara bawaan (`KP_HOST=0.0.0.0`); untuk mencoba hanya dari komputer Anda, jalankan dengan `KP_HOST=127.0.0.1`.

**Akun demo:** pada mode demo, nama pengguna dan kata sandi contoh untuk tiap peran ditampilkan di **halaman login**, di bagian "Akun demo", dan satu klik pada kartunya langsung masuk. Perintah `npm run seed` juga mencetaknya di terminal. Kata sandi sengaja tidak ditulis di dokumen ini.

**Tanda mode simulasi:** di bilah atas antarmuka tampil label kuning **"Mode Simulasi"** (tooltip: "Mode Simulasi: perubahan tidak menyentuh server sungguhan"). Label ini muncul selama `KP_MODE` bukan `linux`. Daftar akun demo di halaman login muncul selama mode demo menyala dan database sudah berisi pengguna.

**Mencoba di folder data terpisah:** isi `KP_DATA_DIR` agar data percobaan tidak bercampur dengan folder `data/` proyek, misalnya:

```bash
D=$(mktemp -d)
KP_DATA_DIR=$D npm run seed
KP_DATA_DIR=$D KP_PORT=2398 npm start      # cek: curl http://localhost:2398/api/auth/meta
```

Perintah lain dari `package.json`:

| Perintah | Fungsi |
|---|---|
| `npm run dev` | Server API (mode pantau perubahan) + Vite; data demo dibuat otomatis bila `krevia.db` belum ada (hanya perintah ini yang mengisi otomatis) |
| `npm run build` | Membangun antarmuka web ke `web/dist` |
| `npm start` | Menjalankan server (`server/src/main.ts`); melayani `web/dist` hasil build di port 2087 |
| `npm run typecheck` | Pemeriksaan tipe TypeScript untuk server dan web |
| `npm test` | Menjalankan pengujian server |
| `npm run seed` | Mengisi ulang data demo. Selalu memakai `--reset`: **menghapus database panel (`krevia.db`) dan folder `sandbox/`** di folder data lalu membuat data contoh baru. Berkas lain di folder data (misalnya `secret.key`, `backups/`) tidak disentuh. Hanya untuk mode simulasi: pada `KP_MODE=linux` perintah ini selalu ditolak, begitu juga database yang pernah dipakai server sungguhan (apa pun mode prosesnya) atau yang tidak bisa diperiksa (terkunci atau rusak), karena data demo memakai kata sandi yang tertulis di kode |

Variabel lingkungan yang berguna untuk evaluasi: `KP_PORT` (bawaan 2087), `KP_HOST` (bawaan `0.0.0.0`), `KP_DATA_DIR` (lokasi data), `KP_MODE` (`sim` bawaan, atau `linux`), `KP_DEMO` (`1` menyalakan mode demo; bila tidak diisi, mode demo menyala kecuali `KP_MODE=linux`), `KP_LOG_LEVEL` (bawaan `warn` di luar produksi). Untuk pengembangan, variabel juga bisa ditulis di berkas `.env` di folder utama proyek. Berkas itu tidak ikut terpasang ke server (`deploy/install.sh` dan `update.sh` melewatinya) dan diabaikan bila `KP_MODE=linux` atau `KP_ENV_FILE` sudah diisi; server membaca `/etc/krevia/krevia.env`.

**NicholAI SSO.** Menu "NicholAI Tools" di sidebar hosting membuka `GET /api/integrations/nicholai/sso` (hanya sesi browser panel: token API, sesi yang sedang menyamar, dan permintaan cross-site ditolak) dan mengalihkan ke tautan HMAC-SHA256 yang berlaku 120 detik. Rahasia bersama dibaca dari `KREVIA_SSO_SECRET` di `/etc/krevia/krevia.env` (minimal 32 karakter). Installer tidak menulis variabel ini. Bila kosong atau lebih pendek, rute menjawab 503. Buat nilainya di server (misalnya `openssl rand -hex 32`), tulis `KREVIA_SSO_SECRET=<nilai>` di berkas itu, lalu mulai ulang layanan panel. Jangan menyimpan nilai rahasia di repositori atau di berkas `.env` yang ikut ter-commit. Asal server NicholAI bisa diganti dengan `NICHOLAI_ORIGIN` (bawaan `https://nichol.ai.id`).

> **PERINGATAN: jangan pernah menyalakan mode demo di server produksi.** Pada mode demo, daftar akun demo beserta kata sandinya dikirim panel kepada siapa pun yang membuka halaman login. Pada `KP_MODE=linux`, mode demo mati secara bawaan (installer juga menghapus `KP_DEMO` dari `/etc/krevia/krevia.env`). **Jangan** mengisi `KP_DEMO=1` di berkas itu. `npm run seed` juga selalu menolak berjalan pada `KP_MODE=linux`.

## Pemasangan di server produksi

Ringkasan (langkah lengkap, opsi, DNS, SSL, firewall, update, cadangan, dan pemecahan masalah ada di **[docs/INSTALL.md](docs/INSTALL.md)**):

1. Siapkan VPS **Ubuntu 26.04 LTS bersih** (minimum 2 vCPU / 2 GB RAM / 30 GB disk), nama host berupa FQDN dengan A record ke IP server, akses root. Installer menolak rilis Ubuntu lain kecuali dengan `--force` (tidak didukung).
2. Ambil kode ke server di folder kerja tersendiri, misalnya `git clone <alamat-repo> /root/krevia-panel` (jangan langsung ke `/opt/krevia-panel`, karena itu folder tujuan pemasangan), lalu dari folder tersebut jalankan sebagai root:
   ```bash
   sudo bash deploy/install.sh --hostname panel.contoh.com --admin-email anda@contoh.com
   ```
   Opsi lain (semuanya opsional): `--admin-user` (bawaan `admin`), `--panel-port` (bawaan 2087), `--internal-port`, `--source`, `--node-major`, `--skip-firewall`, `--force`. Daftar lengkapnya ada di INSTALL.md bagian 2.
3. Installer memasang seluruh layanan, membangun panel, membuat super admin pertama (kata sandi acak disimpan di `/root/krevia-initial-admin.txt` dan ditampilkan sekali), dan menyalakan panel di `https://<hostname>:2087/` dengan sertifikat self-signed sementara (browser akan memperingatkan; itu normal).
4. Login, ganti kata sandi, aktifkan 2FA (**Akun saya > Keamanan > Kata sandi & 2FA**), lalu hapus berkas kredensial awal.
5. Terbitkan sertifikat SSL asli untuk panel dan email (**Keamanan > Sertifikat Layanan**), dan atur nameserver (**DNS > Nameserver**).
6. Pembaruan berikutnya: di folder kerja tadi jalankan `git pull`, lalu `sudo bash deploy/update.sh` (database dicadangkan dulu, dan versi lama dikembalikan otomatis bila panel baru gagal naik).

Hal yang wajib diperhatikan:

- Server harus **bersih**: jangan dipasang di server yang sudah berisi nginx/Apache, MariaDB, Postfix, atau BIND dengan konfigurasi sendiri.
- Jangan menghapus atau menimpa `/root/.ssh/authorized_keys` dan kunci privat di `/root/.ssh`. Pada Dewacloud, akses SSH Gate dan Web SSH bergantung pada kunci yang platform taruh di sana. Installer tidak menyentuh berkas itu.
- Port 25 keluar sering diblokir penyedia VPS; tanpa itu email tidak bisa dikirim ke luar.
- Cadangkan `/var/lib/krevia/` dan `/etc/krevia/` di luar server (lihat INSTALL.md bagian 8).
- **Jangan menyalakan mode demo di produksi** (lihat peringatan di atas).

Skrip pendukung ada di folder `deploy/`: `install.sh`, `update.sh`, `smoke-test.sh`, serta templat `nginx/` dan `systemd/`.

## Model keamanan

Garis besarnya, sesuai dokumen instalasi dan kode:

- **Panel terpisah dari situs pelanggan.** Panel berjalan di port HTTPS tersendiri (bawaan 2087) di belakang nginx lewat unix socket (`/run/krevia/panel.sock`) yang hanya bisa dimasuki grup nginx; header `X-Forwarded-For` hanya dipercaya dari listener itu.
- **Akun hosting terisolasi.** Tiap akun adalah pengguna sistem sendiri dengan home `/home/<nama>`; kuota disk dipakai bila filesystem mendukung.
- **Login kuat.** Autentikasi dengan sesi, **2FA (TOTP)** dengan 10 kode pemulihan, token API (opsi baca-saja, daftar IP yang diizinkan, dan masa berlaku), daftar sesi aktif yang bisa dicabut, riwayat login.
- **Perlindungan brute-force.** Penguncian login panel, Fail2ban, dan kebijakan keamanan yang bisa diatur Super Admin di **Pengaturan > Kebijakan Keamanan** (panjang kata sandi, batas percobaan dan lama penguncian, TTL sesi, wajib 2FA untuk staf, daftar IP admin, boleh tidaknya tautan "Lupa kata sandi" di halaman login).
- **Firewall.** UFW diatur installer; port database (3306/5432) tertutup secara bawaan, dan port aplikasi pelanggan hanya mendengarkan di `127.0.0.1`.
- **Izin bertingkat (ACL).** Reseller hanya melihat dan mengubah data pelanggannya sendiri.
- **Jejak audit.** Log audit, log perintah sistem yang dijalankan panel, dan tugas latar belakang dapat ditinjau Super Admin.
- **Berkas konfigurasi rahasia** (`/etc/krevia/krevia.env`, `/var/lib/krevia`) dibuat dengan izin ketat (0600/0700). Kode panel milik root.
- **Fitur sensitif untuk Super Admin saja:** terminal root, hook operasi, reboot server, rotasi kata sandi root database.

Ini adalah gambaran, bukan hasil audit keamanan independen. Lihat [docs/STATUS.md](docs/STATUS.md) untuk status terbaru.

## Struktur proyek

```
.
├── package.json        # skrip utama (workspaces: server, web)
├── server/             # API Fastify 5 (TypeScript, dijalankan langsung oleh Node)
│   ├── src/            # kode: main.ts, config.ts, core/, cli/ (create-admin), modules/<modul>/
│   └── test/           # pengujian per modul
├── web/                # antarmuka React 19 + Vite + Tailwind 4
│   ├── src/            # app/, layouts/, components/, modules/<modul>/, lib/
│   └── public/         # favicon dan skrip tema awal
├── deploy/             # install.sh, update.sh, smoke-test.sh, nginx/, systemd/, lib/, checks/ (uji regresi untuk server uji)
├── docs/               # dokumentasi (FEATURES, INSTALL, LINUX_STACK, CORE_API, WEB_GUIDE, MODULE_GUIDE, PANDUAN, FAQ, STATUS, api/)
├── scripts/            # dev.mjs (pemicu npm run dev)
├── _original/          # berkas K-Panel awal sebelum dirombak (arsip, tidak ikut dipasang)
├── .claude/            # pengaturan pratinjau dan agen Claude Code (tidak ikut dipasang)
└── data/               # database, sandbox mode sim, secret.key, cadangan (dibuat saat dijalankan)
```

Folder `data/`, `node_modules/`, dan `web/dist/` dibuat ulang di tiap komputer dan tidak masuk git (lihat `.gitignore`). Semua berkas teks disimpan dengan akhir baris LF (`.gitattributes`), karena panel berjalan di Linux.

Dokumentasi untuk pengembang: [docs/CORE_API.md](docs/CORE_API.md), [docs/MODULE_GUIDE.md](docs/MODULE_GUIDE.md), [docs/WEB_GUIDE.md](docs/WEB_GUIDE.md).

## Menjalankan pengujian

```bash
npm test            # pengujian server (node --test, satu per satu)
npm run typecheck   # pemeriksaan tipe server + web
```

Menjalankan satu berkas pengujian saja, dari folder `server/`:

```bash
node --test test/<nama>.test.ts
```

Untuk memeriksa instalasi Linux yang sudah jadi, ada `deploy/smoke-test.sh`.

## Lisensi

Berkas `package.json` saat ini menulis `"license": "UNLICENSED"` dan belum ada berkas `LICENSE` di repositori. Artinya **pemilik proyek masih harus memilih lisensi sumber terbuka** (misalnya MIT, Apache-2.0, atau AGPL-3.0) dan menambahkan berkas `LICENSE` sebelum kode dirilis sebagai open source. Sampai itu dilakukan, hak penggunaan pihak ketiga belum jelas.

## Status & batasan

Fitur mana yang sudah selesai, apa yang masih terbatas, dan hal yang belum diuji di server nyata dicatat di **[docs/STATUS.md](docs/STATUS.md)**. Baca dokumen itu sebelum memakai K-Panel untuk pelanggan sungguhan.

## Dokumentasi lain

- [docs/PANDUAN.md](docs/PANDUAN.md): panduan tugas harian untuk Super Admin, Admin/Reseller, dan Pelanggan
- [docs/FAQ.md](docs/FAQ.md): tanya jawab
- [docs/INSTALL.md](docs/INSTALL.md): instalasi dan pemecahan masalah
- [docs/FEATURES.md](docs/FEATURES.md): peta fitur per modul
- [docs/LINUX_STACK.md](docs/LINUX_STACK.md): detail susunan Linux
