# Status K-Panel (Krevia Panel)

Terakhir diperbarui: 2026-12-14. Dokumen ini ditulis apa adanya: yang disebut "terverifikasi" memang dijalankan di Linux sungguhan (Ubuntu 26.04 dengan systemd, distro WSL `KreviaTest`), bukan hanya dibaca dari kode.

## 1. Ringkasan

- K-Panel punya 22 modul server dan UI web. Semuanya lulus uji otomatis (mode simulasi). Modul yang menyentuh sistem (akun, web, DNS, email, SSL, basis data, file, cadangan, aplikasi, keamanan, server, metrik) juga dijalankan terhadap layanan nyata di `KreviaTest`: nginx, PHP-FPM 8.5, MariaDB, PostgreSQL, Postfix, Dovecot, Rspamd, BIND, Pure-FTPd, fail2ban, ufw, ModSecurity, ClamAV.
- Pemasangan (`deploy/install.sh`) dijalankan beberapa kali di `KreviaTest`, termasuk dari snapshot bersih. Hasilnya idempoten (KP_SECRET dan admin awal tidak berubah). `deploy/update.sh` dan `deploy/smoke-test.sh` lulus.
- 29 temuan audit keamanan awal (A1-A17, B1-B12) sudah ditangani: 28 diperbaiki, 1 tidak bisa direproduksi (B9). Verifikator dan jalur uji Linux menemukan 20 temuan tambahan; semuanya sudah diperbaiki (N16 terakhir, pada 2026-12-11). Temuan paling berat, N17 (pelanggan bisa membuat panel mengambil alih `/etc` lewat symlink), ditutup dan diuji dengan percobaan eksploit nyata pada 2026-12-09. Yang masih terbuka ada di bagian 5.
- Audit sebelum commit git pertama menemukan 3 masalah (G1-G3: seed demo bisa jalan di mode linux, `.env` ikut ter-deploy, data contoh memakai pengenal dunia nyata); semuanya diperbaiki 2026-12-10, termasuk celah yang ditemukan review lanjutan atas perbaikan itu (bagian 3.3).
- 2026-12-13/14: produksi dipindah dari DewaVPS (Ubuntu 26.04) ke Dewacloud env `krevia` (container Virtuozzo, Ubuntu 24.04).
  Installer kini mendukung 24.04 (lihat `docs/INSTALL.md`, `docs/LINUX_STACK.md`); smoke test di node itu 80/80.
  Perbaikan dari jalur ini: BIND gagal start karena pemilik numerik basi dari image, Dovecot CE tidak memuat `local.conf`
  dan memakai PAM, sintaks HTTP/2 nginx 1.24, serta celah N-node: berkas Node.js di `/opt/node` dimiliki uid 1001
  (pada server produksi = akun hosting, padahal panel menjalankannya sebagai root); kini dibongkar sebagai root dan
  `harden_file_modes` memperbaiki instalasi lama. Di DewaVPS tidak ada berkas yang berubah sejak dipasang.
- Belum ada audit keamanan independen. Panel ini berjalan sebagai root di server yang dipakai banyak tenant, jadi lakukan uji penetrasi pihak ketiga sebelum menjual hosting ke pelanggan umum.
- Yang belum bisa diuji di WSL: kuota disk per pengguna, AppArmor, DNS publik/PTR/port 25, sertifikat Let's Encrypt produksi, tujuan cadangan S3/SFTP, perubahan zona waktu dan hostname. Rinciannya di bagian 6.

## 2. Matriks per modul

Legenda: **Linux** = terverifikasi di Linux asli (`KreviaTest`); **Sim** = hanya diuji di mode simulasi (uji otomatis); **WSL-tidak** = bagian yang tidak bisa diuji di WSL.

| Modul | Status | Bukti singkat |
|---|---|---|
| auth (login, 2FA, setup, impersonasi) | Linux | Login 2FA lewat HTTP nyata (TOTP, kode salah 401, replay ditolak, recovery code sekali pakai); tautan reset memakai URL panel, bukan header Origin; 429 dan blokir IP diamati di nginx nyata. |
| users (staf, reseller, pelanggan) | Linux | Reseller dengan batas membuat pelanggan, paket dan akun (uid, slice, vhost nyata); `max_accounts` 403; ACL terhadap akun asing 404; impersonasi dan terminate membersihkan user, home, slice, vhost. |
| accounts (paket, suspend, batas) | Linux | Suspend memberi HTTP 503 dan SSH ditolak (setelah perbaikan `--expiredate 1`); batas paket menjadi systemd slice (memory.max, pids.max, cpu.max) dan dicek di mesin. Kuota disk: WSL-tidak. |
| domains (addon, subdomain, alias, redirect, error page) | Linux | Dilayani nginx nyata, pengalihan, halaman galat kustom, daftar direktori (`Index of`) diuji. |
| dns | Linux | CRUD semua tipe terhadap `dig` dan `named-checkzone`; DNSSEC aktif/nonaktif dengan RRSIG dan DS nyata. DNS publik/PTR: WSL-tidak. |
| email | Linux | Kotak surat, IMAPS, pengantaran lokal, forwarder, catch-all, filter Sieve, autoresponder, milis, kuota (552), cek pengirim (553). |
| mailops (spam, DKIM, antrean) | Linux | GTUBE ditolak, DKIM dibuat dan tanda tangan cocok dengan DNS, antrean hold/release/flush, log pengantaran. Pengiriman ke internet (port 25): WSL-tidak. |
| ssl | Linux | Self-signed dan sertifikat kustom di port 443, acme.sh asli terhadap Pebble (situs dan layanan email, SNI Dovecot/Postfix), pembaruan. Let's Encrypt produksi: belum. |
| files | Linux | Containment symlink (baca, tulis, hapus, pindah, salin, chmod) ditolak 403, tempat sampah, unggah folder, ekstrak arsip, pemilik berkas tetap user. |
| backups | Linux | Penuh/sebagian/unduh/pulihkan (berkas, basis data, email), jadwal, retensi, terminate lalu restore-account, impor cPanel. Tujuan cadangan lokal saja; S3/SFTP: belum. |
| apps (WordPress, Grav) | Linux | WordPress asli dipasang (unduhan 2 menit), plugin, tautan login sekali pakai, staging, search-replace, hapus; Grav; pasang dan hapus bersih. Jalur upgrade: belum (sudah versi terbaru, 409). |
| devtools (cron, SSH key, git, app Node/Python, Redis, terminal) | Linux | Cron berjalan sebagai user tiap menit; login SSH dengan kunci nyata; git deploy lewat webhook; unit systemd per aplikasi; terminal web berjalan sebagai user dan tidak bisa membaca `/root`. |
| php | Linux | Hanya PHP 8.5 terpasang di kotak uji; versi lain berstatus "available"; akun baru mendapat 8.5. Memasang 7.4-8.4 lewat PPA ondrej: belum diuji. |
| databases (MariaDB, PostgreSQL) | Linux | Isolasi tenant, kunci/buka, suspend (NOLOGIN/ACCOUNT LOCK), backup dan restore dengan jumlah baris, akses jarak jauh dari netns, kebijakan `allow_remote` terbukti mengubah `listen_addresses`. |
| security (firewall, fail2ban, ModSecurity, ClamAV, SSH, blokir IP) | Linux | nftables untuk fail2ban, `panelPort` mengikuti port publik, CRS dan ModSecurity, EICAR terdeteksi ClamAV, pembatasan SSH. AppArmor: WSL-tidak. |
| server (layanan, log, apt) | Linux | Daftar layanan cocok dengan `systemctl`; restart MariaDB dan PHP-FPM mengganti pid; hentikan layanan kritis tanpa konfirmasi 400. Zona waktu dan hostname: WSL-tidak (PUT mengembalikan 500). |
| metrics | Linux | Statistik server cocok dengan `/proc` dan `df`; pengunjung dan bandwidth dari log nginx nyata (+16 permintaan menghasilkan +16 hit, bandwidth sama dengan byte log). |
| platform (core: provision, nginx, systemd, installer) | Linux | `install.sh` 6 kali (idempoten), `update.sh`, `smoke-test.sh` 71 lulus 0 gagal; nginx lewat unix socket, listener webhook di 127.0.0.1. |
| me (profil, token API) | Linux | Token API, sesi, kata sandi, 2FA; token dicabut saat kredensial berubah. |
| settings | Sim + sebagian Linux | Pengaturan SSH, firewall, ModSecurity diterapkan di Linux; pengaturan lain (branding, kebijakan) hanya diuji otomatis. |
| billing (tagihan, PPN, pajak) | Sim | Uji otomatis. Tidak ada gateway pembayaran: hanya bank/QRIS manual dengan bukti unggah. Satu-satunya jejak di Linux: direktori log `/var/log/krevia`. |
| support (tiket) | Sim | Uji otomatis; belum diuji dengan email sungguhan ke luar server. |
| Web UI | Sim + browser | `tsc` 0 galat dan `vite build` berhasil. Dicek di browser (mode simulasi, 2026-12-09): halaman login, dasbor Super Admin, Daftar Akun, Hosting saya dan beranda akun pelanggan tampil normal; semua permintaan API 200 (selain cek sesi 401 sebelum login). Fase QA sebelumnya memeriksa halaman tiap modul dengan Chrome headless. |

## 3. Tabel temuan keamanan

Tingkat: kritis, tinggi, sedang, rendah, info.

### 3.1 Temuan audit awal (29)

| ID | Ringkasan | Tingkat | Status |
|---|---|---|---|
| A1 | Kebijakan `require_2fa` dilewati lewat pembuatan token API | sedang | diperbaiki |
| A2 | Kunci login dan throttle IP dilewati dengan permintaan paralel (penghitung tidak atomik) | sedang | diperbaiki (antrean per user id; verifikator menemukan celah ejaan username/email, juga diperbaiki) |
| A3 | Kode TOTP bisa diputar ulang, tanpa batas percobaan per user | sedang | diperbaiki |
| A4 | Izin reseller tidak ditegakkan di `/api/accounts/:id/**` | sedang | diperbaiki (disapu 1323 rute: semua 403 untuk reseller tanpa izin) |
| A5 | `KP_TRUST_PROXY` dengan listener loopback yang bisa dijangkau tenant (spoof IP) | sedang | diperbaiki (panel di unix socket `0750`, listener webhook hanya 127.0.0.1; dicoba sebagai tenant nyata, 25/25) |
| A6 | Reseller bisa memberi CPU, memori, proses, laju email tak terbatas | sedang | diperbaiki (plafon; dua jalan pintas ditemukan verifikator dan ditutup) |
| A7 | Reseller bisa mencabut suspend super admin atas pelanggan | sedang | diperbaiki |
| A8 | Staf/reseller bisa menulis ke akun yang disuspend | rendah | diperbaiki (423 di semua rute tulis) |
| A9 | Token API tidak dicabut saat kata sandi/2FA berubah | sedang | diperbaiki |
| A10 | Enumerasi user lewat waktu respons login | rendah | diperbaiki (scrypt tiruan) |
| A11 | Tautan reset/kredensial dibangun dari header Origin/Host | tinggi | diperbaiki (URL panel dari pengaturan; 409 `panel_url_not_configured` bila belum diatur) |
| A12 | Sesi impersonasi tetap hidup setelah impersonator disuspend | rendah | diperbaiki |
| A13 | Setup awal bisa membuat beberapa super admin (balapan) | rendah | diperbaiki (transaksi tunggal) |
| A14 | Prefiks API ter-encode (`/%61pi/...`) melewati hook auth/CSRF | rendah | diperbaiki (banyak varian diuji) |
| A15 | Siapa pun bisa mengunci user lain keluar lewat kegagalan login | rendah | diperbaiki (IP yang dikenal 30 hari tidak terkunci) |
| A16 | Sesi tanpa umur absolut; perubahan 2FA/peran tidak mencabut sesi lain | rendah | diperbaiki (2 jam, 7 hari, 30 hari) |
| A17 | Reseller dengan `customers.manage` bisa mengambil alih pelanggan tanpa izin impersonasi | rendah | diperbaiki |
| B1 | Kebijakan domain (reserved, blocklist, induk asing) hanya di rute addon pelanggan | tinggi | diperbaiki (di `createDomain`/`createAccount`, juga untuk restore dan impor) |
| B2 | Manifes cadangan unggahan melewati batas kotak surat, kuota dan biaya hash Dovecot | tinggi | diperbaiki |
| B3 | Glob pencarian berkas menjadi RegExp tak terbatas (ReDoS) | tinggi | diperbaiki (pencocok linear, maks 100 karakter dan 6 bintang) |
| B4 | Tautan reset dari Origin/Host (konfirmasi A11) | sedang | diperbaiki |
| B5 | Rollback pembuatan akun menjalankan `userdel -r` pada user OS yang sudah ada | sedang | diperbaiki |
| B6 | Temuan ClamAV palsu lewat newline di nama berkas | sedang | diperbaiki (pindai ulang, tolak karakter kontrol) |
| B7 | Tidak ada pembatasan sshd untuk akun tanpa shell (tunnel masih bisa) | rendah | diperbaiki (grup `kp-noshell`; `ssh -L` ditolak, diuji nyata) |
| B8 | Kredensial demo terbuka tanpa login bila mode demo jadi default | rendah | diperbaiki: di mode linux `KP_DEMO=1` diabaikan (panel mencatat peringatan saat start), installer menghapus `KP_DEMO`, smoke test memeriksanya. |
| B9 | Pemasang aplikasi dan staging memberi rahasia lewat argv | rendah | tidak bisa direproduksi (WordPress memakai stdin, lainnya `sensitive:true`) |
| B10 | Unduhan mirror aplikasi: IP tidak dicek ulang, checksum fail-open, cache bersama | rendah | diperbaiki (SHA-256 wajib, `--resolve` ke IP yang dicek, tanpa redirect) |
| B11 | TOCTOU antara validasi path dan operasi berkas sebagai root | sedang | diperbaiki (operasi berkas dijalankan sebagai user lewat helper `execAs`/`writeAs`) |
| B12 | Halaman suspend nginx hanya meloloskan tanda kutip tunggal pada `company_name` | rendah | diperbaiki (`nginxHtmlText`) |

### 3.2 Temuan tambahan (verifikator dan uji Linux)

| ID | Ringkasan | Tingkat | Status |
|---|---|---|---|
| N1 | Staf yang berutang 2FA bisa melewati kebijakan lewat `POST /api/auth/impersonate` | sedang | diperbaiki |
| N2 | Token API plus cookie palsu bisa membuat sesi pelanggan penuh (eskalasi cakupan) | sedang | diperbaiki (impersonasi butuh sesi login) |
| N3 | Antrean login per ejaan nama: 6 kata sandi dicek, bukan 5 | rendah | diperbaiki |
| N4 | Tautan reset memakai port internal 12087 di balik nginx | rendah | diperbaiki (`KP_PANEL_PORT`) |
| N5 | Pengecualian 2FA dicocokkan pada URL mentah | info | diperkeras (dicocokkan pada rute terdaftar) |
| N6 | `POST /api/admin/devtools/apps/:id/start\|stop\|restart` hanya butuh `devtools.manage` | info | diperbaiki (butuh `devtools.terminal`) |
| N7 | `/opt/krevia-panel` (kode panel yang berjalan sebagai root) 0777 dengan direktori dapat ditulis semua orang: tenant ke root | kritis | diperbaiki (`rsync --chmod=go-w`, `.prev` 0700, `harden_file_modes`; diperiksa smoke test) |
| N8 | nginx mengikuti symlink tenant: tenant A bisa membaca `wp-config.php` tenant B lewat HTTP | tinggi | diperbaiki (`disable_symlinks if_not_owner`) |
| N9 | `/var/log/krevia` milik www-data; `panel.log` 0644 berisi URL dengan token webhook; log domain terbaca semua tenant | sedang | diperbaiki (root:adm 0751, `panel.log` 0640, `domains` 0750). Modul `billing` dan `ssl` sempat mengembalikannya ke 0750/0755 saat start; keduanya diperbaiki (yang terakhir pada 2026-12-09) dan mode 0751 dibuktikan setelah deploy akhir. |
| N10 | Tenant bisa membuka tcp/25 langsung ke MX luar (lolos dari batas Postfix) | sedang | diperbaiki (ufw: hanya root dan postfix; bug ufw6 saat penulisan sempat mematikan ufw, sudah diperbaiki dan ada pemulihan otomatis) |
| N11 | Pool PHP-FPM Roundcube berjalan sebagai www-data (RCE Roundcube mencapai semua tenant) | sedang | diperbaiki (user `kp-webmail`, diuji: tidak bisa membaca socket panel, `public_html`, env, peta Postfix; login Roundcube nyata tetap jalan). Hook apt untuk upgrade paket Roundcube: belum diuji. |
| N12 | Peta Postfix `/etc/postfix/krevia/*` terbaca semua tenant (daftar semua domain dan alamat) | rendah | diperbaiki (root:postfix 0640, direktori 0750; pengantaran dan IMAP diuji) |
| N13 | `isPrivateIp` (guard SSRF mirror) melewatkan IPv6 v4-mapped bentuk heksa dan NAT64 | rendah | diperbaiki |
| N14 | Akun yang disuspend masih bisa login SSH dengan kunci publik | sedang | diperbaiki (`usermod --expiredate 1`; akun yang disuspend sebelum perbaikan harus di-unsuspend lalu suspend lagi) |
| N15 | Kebijakan `allow_remote` basis data default true tetapi tidak diterapkan; PUT mengembalikan 400 | rendah | diperbaiki (default false, kedua mesin hanya di localhost) |
| N16 | Peta pengirim: `reject_sender_login_mismatch` hanya menolak alamat yang terdaftar milik login lain; pengguna terautentikasi masih bisa mengirim sebagai alamat yang tidak ada di peta | rendah | diperbaiki 2026-12-11. Premis awal keliru: `reject_sender_login_mismatch` sudah menolak envelope yang tidak ada di peta (diuji di `KreviaTest`: 553). Celah sebenarnya: header `From:` (Postfix tidak membacanya) dan envelope kosong `<>`; pemalsuan dalam domain sendiri bahkan mendapat tanda tangan DKIM. Sekarang prefilter rspamd (`/etc/rspamd/local.d/rspamd.lua`, fungsi `configure_mail_sender_policy`, juga dijalankan `update.sh`) menolak kiriman terautentikasi yang alamat header From-nya tidak sama dengan login SMTP (554 5.7.1, pesan dua bahasa); surat tanpa login (port 25, PHP `mail()`, Sieve, penerusan) tidak berubah. Roundcube: `identities_level` dinaikkan dan aksi Bounce dimatikan. Smoke test mendapat 9 cek baru |
| N17 | Operasi berkas root di home pelanggan mengikuti symlink: pelanggan membuat `~/x -> /etc` (lewat cron, SSH, git, aplikasi) lalu mengubah folder dokumen domain ke `x`, dan panel menjalankan chmod/chown pada `/etc` sendiri. Tenant memiliki `/etc` sama dengan root. Jejaknya terlihat di `KreviaTest` (`/etc` milik uid 1001). | kritis | diperbaiki 2026-12-09 di `core/system.ts`: di dalam home akun, `mkdir`/`writeFile`/`readFile`/`remove`/`chown`/`chmod` tidak pernah mengikuti tautan keluar home (folder dibuat sebagai user akun, berkas dibuat O_EXCL\|O_NOFOLLOW dengan nama acak, chmod/chown lewat fd yang lokasinya diverifikasi di `/proc/self/fd`, hapus dijalankan sebagai user akun). Folder dokumen lewat tautan keluar akun ditolak 409. Diuji di `KreviaTest` dengan percobaan eksploit nyata (`deploy/checks/n17-tenant-symlink.ts`): semua ditolak, `/etc` tetap `root:root 0755`, tautan di dalam home tetap bisa dipakai. |
| N18 | Jalan pintas A6: paket reseller tanpa inodes (default 0 = tak terbatas) dan klon paket publik tak terbatas | sedang | diperbaiki |
| N19 | Pemulihan basis data PostgreSQL gagal ("COPY from stdin failed") | rendah | diperbaiki (bug fungsi, bukan celah) |
| N20 | Modul `ssl` menjalankan `chmod 0750` pada `/var/log/krevia` setiap start (nginx tidak bisa menulis `modsec_audit.log`) | rendah | diperbaiki 2026-12-09 (hanya dibuat bila belum ada) |

### 3.3 Audit sebelum commit git pertama (2026-12-10)

| ID | Ringkasan | Tingkat | Status |
|---|---|---|---|
| G1 | Seed demo bisa dijalankan di mode linux (`npm run seed -- --reset --force`, atau `npm run seed` pada database kosong dengan `KP_ENV_FILE` produksi) dan membuat akun sistem serta kotak surat dengan kata sandi demo yang tertulis di kode | sedang | diperbaiki 2026-12-10: `seedDemo()` melempar galat dan CLI keluar dengan kode 1 bila `KP_MODE=linux`, sebelum `--reset` menghapus apa pun (`--force` tidak berlaku lagi); saran `npm run seed` di log start hanya muncul di mode sim. Review lanjutan: database yang pernah dipakai server sungguhan diberi penanda (`core_server_database` di tabel `settings`, ditulis panel di mode linux, tidak ikut ekspor pengaturan) dan seed menolaknya apa pun mode prosesnya, sebelum `--reset` menghapus apa pun (mis. `KP_DATA_DIR=/var/lib/krevia npm run seed`). Tes: `server/test/seed-env-guards.test.ts`; proses seed di tes berjalan dalam sandbox yang menolak memuat modul panel lain, jadi guard yang rusak menggagalkan tes alih-alih menjalankan provisioning. Review kedua: pemeriksaan penanda kini gagal-tertutup. Database yang terkunci (panel sedang berhenti atau pulih dari crash), rusak, atau bukan SQLite ditolak, tidak lagi dianggap belum dipakai; sebelumnya `SQLITE_BUSY` dibaca sebagai "tidak bertanda", lalu `--reset` bisa menghapus database server. Pemeriksaan menunggu kunci panel 5 detik seperti `db.ts`; tes memegang kunci eksklusif dari proses lain |
| G2 | Berkas `.env` di folder kerja ikut tersalin saat deploy, dan `config.ts` membacanya sebelum `KP_ENV_FILE`, sehingga bisa mengganti atau menambah konfigurasi server | sedang | diperbaiki 2026-12-10: `RSYNC_EXCLUDES` melewati `.env`, `.env.*`, `*.env`, `secret.key` dan berkas database; `sync_source` menghapus sisa berkas env lama di `/opt/krevia-panel` (dengan peringatan); `config.ts` hanya membaca `<repo>/.env` bila `KP_ENV_FILE` kosong dan `KP_MODE` bukan `linux`. Review lanjutan: salinan rollback `/opt/krevia-panel.prev` dan rsync rollback juga melewati berkas env (`ENV_EXCLUDES` di `deploy/lib/common.sh`) dan sisa berkas env dibersihkan setelah rollback; `create-admin.ts`, `rerender-vhosts.ts` dan cek N17 menolak jalan di server tanpa `KP_ENV_FILE` (sebelumnya diam-diam memakai database simulasi di folder kode); petunjuk di log start, `update.sh` dan `docs/INSTALL.md` memuat perintah lengkap dengan `KP_ENV_FILE`. Review kedua: `KP_ENV_FILE` yang menunjuk berkas tidak ada (salah ketik) ditolak oleh guard CLI dan oleh `config.ts` (sebelumnya diam-diam jatuh ke pengaturan simulasi); petunjuk perintah memakai path yang benar setelah `cd`, dari folder mana pun alat dijalankan. Ikut diperbaiki (temuan lama, bukan dari perbaikan ini): `update.sh` menjalankan build di dalam kondisi `if`, tempat bash mengabaikan `set -e`, sehingga rsync atau build web yang gagal dianggap berhasil dan rollback tidak pernah jalan; status build kini dibaca setelah subshell. Tes: berkas yang sama dan `audit-fix-run.sh` di `KreviaTest` (bagian 8), termasuk update dengan build web yang sengaja dirusak |
| G3 | Data contoh memakai pengenal dunia nyata: rentang IP publik `103.150.10.x` berlabel jaringan kantor, alamat gmail/yahoo/outlook dan kotak surat perusahaan sungguhan, nomor rekening, NPWP dan alamat yang tampak asli di samping nama perusahaan, nama tokoh publik, serta kata sandi kotak surat demo di `docs/api/email.md` | rendah | diperbaiki 2026-12-10: IP diganti rentang dokumentasi `203.0.113.0/24` (RFC 5737; hubungan antaralamat tetap sama), email ke `example.com`/`.net`/`.org` dan TLD `.example`, rekening, NPWP dan telepon menjadi angka nol dengan catatan "Rekening contoh", alamat contoh, nama fiktif; kata sandi tidak lagi ditulis di dokumen. Review lanjutan: generator lalu lintas surel (server surat bank, marketplace, media dan operator sungguhan; IP acak berlabel diblokir Spamhaus; nama tokoh publik), daftar izin spam, contoh blokir IP yang bertabrakan dengan IP server (`203.0.113.0/24`), IP publik di seed dan log contoh (login, DDNS, FTP, MySQL jarak jauh, audit, penyerang), domain `.co.id`/`.sch.id`, nomor telepon dan placeholder gmail/yahoo. Peran alamat: `203.0.113.0/24` perusahaan sendiri, `198.51.100.0/24` pelanggan dan pihak ketiga, `192.0.2.0/24` penyerang (rentang jaringan penyerang dan Tor tetap memuat anggotanya). Sengaja dipertahankan: resolver DNS publik, daftar anti-phishing merek asli, rentang IP GitHub di contoh token API, alamat pengunjung statistik di metrik (butuh ruang alamat besar), domain tenant demo `.id` generik (`krevia-*.id`, `tokoandi.id`, dll.) dan placeholder domain generik di kolom isian. Review kedua: alias dan addon demo `tokoandi.com`, `krevia-gamma.com` dan `kopikita.id` menjadi `.example`; remote git demo `github.com/kreviademo` menjadi `git.example.com`; relay pengiriman surel simulasi memakai server tujuan fiktif yang sama dengan antrean (sebelumnya `203.0.113.25`, blok milik perusahaan); allowlist mode perawatan demo memakai IP pelanggan itu sendiri, bukan IP kantor; contoh IP akun di dokumen API memakai IP server |

## 4. Bug yang ditemukan dan diperbaiki saat uji Linux

- Pengantaran email: `sievec` ada di `/usr/bin`, bukan `/usr/lib/dovecot`; tanpa itu setiap PUT pengaturan spam mengembalikan 500.
- Pengalihan wildcard menulis `${1}` yang tidak dikenal nginx sehingga modul menolak semua pengalihan wildcard; sekarang `$1`.
- ACME webroot, direktori aplikasi, direktori kerja cadangan dan skrip aplikasi berada di bawah direktori data 0700, sehingga nginx, user atau tantangan ACME mendapat Permission denied. Dipindah ke `/var/lib/krevia-acme`, `/var/lib/krevia-apps`, `/var/lib/krevia-backup-work`, `/etc/krevia-run`. Skrip `update.sh` memigrasi instalasi lama.
- Autoconfig/autodiscover tidak pernah diteruskan ke panel (catch-all 404); sekarang diproksi.
- Pemasangan ulang sertifikat AutoSSL membiarkan `auto_renew=false`; `acme.sh --remove` meninggalkan direktori kunci `_ecc`.
- `rawExec` tidak pernah menutup stdin, sehingga perintah interaktif (Grav) menggantung selamanya.
- Pembuatan akun mengabaikan versi PHP paket (akun hasil restore/impor tanpa pool FPM, 502) dan `shell_access` paket; direktori `public_html` hasil restore kehilangan grup www-data.
- Restore penimpa gagal pada berkas dovecot 0444; ekstrak zip gagal pada peringatan dan membuat symlink; `mkdir` tidak membuat induk; unggah folder meratakan jalur.
- Instalasi: PHP 8.1-8.4 ditandai terpasang tanpa memeriksa dpkg, dan akun baru mendapat versi tertua (8.4 tanpa pool). Sekarang default adalah versi terpasang terbaru.
- Aplikasi Node memakai `/usr/bin/node` padahal tarball ada di `/usr/local/bin`.
- Instalasi: bug rantai `ufw6` di aturan keluar port 25 sempat memadamkan ufw (diperbaiki dengan pemulihan otomatis); vhost lama memakai root ACME lama sampai dirender ulang (sekarang `update.sh` menjalankan `rerender-vhosts`).
- Pengujian basis data: `databases-restore-parse.test.ts` berisi backslash tunggal sehingga tidak bisa dimuat; ditulis ulang.
- Unit systemd: `StartLimitIntervalSec` dan `StartLimitBurst` berada di `[Service]` sehingga diabaikan systemd; dipindah ke `[Unit]` (2026-12-09, dibuktikan `systemctl show`).

- 2026-12-11: pembacaan root di home pelanggan (`exists`, `stat`, `readDir`, `readFile`, pembacaan log aplikasi) memakai handle O_PATH yang diverifikasi, jadi tautan keluar home dibaca sebagai tidak ada dan tidak ada `open()` root pada path yang belum diverifikasi (tadinya membocorkan nama berkas dan metadata).
- 2026-12-11: jendela 502 saat panel restart (`panel.sock failed (13: Permission denied)`). Penyebab utama: `RuntimeDirectory=` systemd membuat ulang `/run/krevia` sebagai root:root setiap start, sehingga nginx ditolak sampai panel membetulkan foldernya. Unit kini membuat folder `root:www-data 2750` (setgid) lewat `ExecStartPre` dan membiarkannya ada antar-restart; socket langsung milik grup www-data. Diuji di `KreviaTest`: 3 restart di bawah beban, 0 galat Permission denied (sebelumnya 162).
- 2026-12-11: akun dan domain yang tercatat memakai versi PHP yang tidak terpasang (misalnya 8.4 dari instalasi lama) dipindah otomatis ke versi default yang terpasang (override domain dilepas sehingga ikut akun), pool dan vhost dirender ulang, dicatat di audit dan notifikasi admin. Jalan di `rerender-vhosts` (tiap `update.sh`) dan timer PHP; tidak jalan selama ada pekerjaan apt/PHP. Paket PHP yang di-hold (`hi`) atau sedang dipasang tidak lagi dianggap hilang.
- 2026-12-11: jumlah pembaruan apt. `apt list --upgradable` ikut menghitung pembaruan bertahap Ubuntu (phased) dan tidak menghitung dependensi baru, sedangkan panel memasang `--with-new-pkgs upgrade`. Panel kini menampilkan "Akan dipasang" sesuai yang dipasang, plus daftar terpisah untuk paket tertahan (kept back) dan bertahap (phased). Pembaruan penuh (`dist-upgrade`) tersedia sebagai aksi terpisah khusus super admin dengan daftar paket yang dihapus dikonfirmasi, dan ditolak bila akan menghapus paket inti panel.
- 2026-12-11: `mail.<domain>` lewat http menjawab 404; kini diarahkan ke webmail di hostname server, dan `https://mail.<hostname server>` memakai sertifikat layanan mail.
- 2026-12-11: tombol bahasa hanya mengganti sebagian teks (komponen tidak menggambar ulang); kini seluruh tampilan berganti.
- 2026-12-11: tugas AutoSSL untuk akun yang sudah dihapus (misalnya akun smoke test) tercatat gagal di dasbor; kini selesai tanpa pekerjaan.

- 2026-12-11: email panel (akun baru, reset kata sandi) tidak pernah terkirim di server produksi karena transport bawaan "kotak keluar". Di `KP_MODE=linux` panel yang belum memilih transport kini mengirim lewat Postfix lokal (sendmail) dari `no-reply@<hostname>`; pilihan yang disimpan tetap menang.
- 2026-12-11: pelanggan bingung antara nama pengguna hosting dan nama pengguna panel. Login kini juga menerima nama pengguna hosting (masuk sebagai pemilik akun), dan dialog reset kata sandi hosting punya opsi "Jadikan juga kata sandi login panel pelanggan".
- 2026-12-11: jail fail2ban `krevia-panel` memblokir IP kantor setelah 8 kali salah login (termasuk jawaban 429 milik panel sendiri) selama 1 jam, sehingga panel, SSH, dan halaman yang dimuat bertahap tampak rusak. Kini hanya 401 yang dihitung, 20 kali dalam 10 menit, blokir 15 menit, hanya port panel; ditulis ulang oleh `update.sh`. Halaman yang gagal memuat kodenya (pembaruan atau koneksi putus) memuat ulang sekali secara otomatis.

## 5. Temuan dan masalah yang masih terbuka

- Pindah folder dokumen antar-filesystem (EXDEV, hanya bila home berada di filesystem berbeda) masih memakai `mv` root pada path biasa; tenant bisa menukar folder induk dengan symlink di sela langkah. Butuh filesystem terpisah dan tindakan admin. Perbaikan: salin dan hapus sebagai user akun, atau pindah lewat handle folder terverifikasi.
- Kebijakan header From (N16) bergantung pada rspamd: bila rspamd mati, Postfix menerima surat tanpa pemeriksaan itu (milter_default_action). Nama tampilan bebas, jadi "Bank Anda <login@domain>" tetap lolos.
- Ganti bahasa memuat ulang seluruh tampilan (data dan halaman tetap), sehingga isian formulir yang belum disimpan dan dialog progres yang terbuka ikut hilang.
- Tidak ada suspend otomatis saat bandwidth melebihi batas (hanya suspend manual).
- Restore basis data tidak menghapus tabel yang dibuat setelah cadangan (perilaku terdokumentasi).
- Akses basis data jarak jauh: admin harus mengizinkan alamat sumber di ufw untuk 3306/5432 secara manual (terdokumentasi, tidak otomatis).
- phpMyAdmin/Adminer SSO tidak ditawarkan; hanya pengaturan `phpmyadmin_url` opsional dan manajer bawaan.

## 6. Batasan dan hal yang belum diuji

- Kuota disk per pengguna (ext4/vhdx WSL tidak mendukung kuota user).
- AppArmor.
- DNS publik, PTR, pengiriman dan penerimaan di port 25 sungguhan, reputasi IP, SPF/DKIM/DMARC terhadap penerima asli.
- Sertifikat Let's Encrypt produksi (hanya diuji dengan Pebble; vhost `.test` tidak punya sertifikat publik; panel tidak punya opsi direktori ACME kustom).
- Tujuan cadangan S3 dan SFTP (hanya tujuan lokal yang dijalankan).
- Jalur upgrade WordPress (kotak uji sudah versi terbaru, jadi 409); dan memasang PHP 7.4-8.4 lewat PPA ondrej.
- Perubahan zona waktu dan hostname sistem (WSL menolak; PUT mengembalikan 500). Hostname pengaturan panel dan sistem berbeda di kotak uji.
- `install.sh` di VPS sungguhan dengan jaringan publik: dijalankan di WSL saja (termasuk dari snapshot bersih). Perilaku nftables/kernel di VPS bisa berbeda.
- Hook apt pemulihan izin Roundcube saat paket Roundcube di-upgrade.
- Beban dan jumlah tenant besar (hanya 1-3 akun uji pada satu kotak); uji penetrasi independen.
- UI web hanya dicek singkat di browser dalam mode simulasi (bukan terhadap `KreviaTest`). Panduan `docs/WEB_GUIDE.md` (sekitar 800 baris) tidak diaudit selain penghapusan kata sandi demo. Bagian pengguna `docs/PANDUAN.md` dan README diverifikasi terhadap manifest modul, bukan dengan mengklik UI.
- Email forgot-password, tiket support, penagihan: tidak diuji dengan SMTP keluar nyata.
- Jejak data pengujian di `KreviaTest` sudah dibersihkan pada 2026-12-09 (akun uji, pelanggan, paket, zona DNS, basis data, kotak surat, log domain, drop-in slice, berkas di `/root`). Instalasi, admin pertama, dan pengaturannya dibiarkan.

## 7. Checklist go-live di VPS

1. VPS bersih Ubuntu 26.04 atau 24.04 (installer menolak rilis lain tanpa `--force`; di container Virtuozzo/Dewacloud matikan firewall platform, lihat `docs/INSTALL.md`), akses root, IP publik tetap, minimal 4 GB RAM dan 40 GB disk. Atur hostname FQDN yang benar dan zona waktu.
2. DNS: A/AAAA untuk hostname panel, `ns1`/`ns2` dengan glue record di registrar, PTR (reverse DNS) untuk IP server ke hostname mail, bila perlu rekam MX/SPF/DMARC untuk domain pertama.
3. Tanyakan ke penyedia VPS apakah port 25 keluar dibuka (banyak yang memblokirnya). Tanpa itu email keluar tidak akan sampai.
4. Salin repo ke server, lalu `bash deploy/install.sh` (opsi: `--panel-port`, `--admin-user`, `--source`; lihat `docs/INSTALL.md`). Simpan kredensial admin awal dari `/root/krevia-initial-admin.txt`, lalu hapus berkasnya.
5. Pastikan `KP_PANEL_PORT` terisi di `/etc/krevia/krevia.env`, `KP_DEMO` tidak ada, dan jalankan `bash deploy/smoke-test.sh` (harus semua lulus).
6. Masuk ke panel dan ganti sertifikat self-signed panel dengan Let's Encrypt (Pengaturan > Sertifikat Layanan). Isi URL panel di pengaturan (tautan reset memakainya).
7. Aktifkan 2FA untuk semua super admin dan nyalakan "Wajib 2FA" untuk staf. Buat super admin cadangan.
8. Periksa firewall: hanya 22, 80, 443, 2087, 25, 465, 587, 993, 995, 143, 110, 21, 53 dan rentang pasif FTP yang terbuka. Batasi 22 dan 2087 ke IP kantor bila memungkinkan.
9. Siapkan tujuan cadangan di luar server (S3/SFTP), jalankan satu kali cadangan dan satu kali pemulihan dari tujuan itu sebelum menerima pelanggan (jalur ini belum diuji).
10. Pasang versi PHP yang dijual (Software > Versi PHP) dan uji satu situs per versi.
11. Buat paket hosting, reseller dan pelanggan percobaan; uji situs, email (kirim dan terima ke Gmail/Outlook), SSL otomatis dan DKIM/SPF/DMARC dengan alat uji email.
12. Hapus akun uji, jalankan `bash deploy/update.sh` pada setiap rilis (log di `/var/log/krevia-update.log`, cadangan basis data di `/var/backups/krevia/updates`).
13. Pantau: log `/var/log/krevia/panel.log`, `journalctl -u krevia-panel`, antrean email, ruang disk. Atur pemberitahuan di luar panel.
14. Sebelum membuka pendaftaran ke publik: uji penetrasi independen dan tetapkan prosedur menanggapi penyalahgunaan (suspend, pembersihan malware).

## 8. Hasil gates (2026-12-09 dan 2026-12-10)

| Gate | Hasil |
|---|---|
| Suite server (`node --test server/test/*.test.ts`) | 1322 tes, 1320 lulus, 0 gagal, 2 dilewati (skipped); diulang setelah perbaikan N17/B8 dengan hasil sama |
| `tsc --noEmit` server | 0 galat |
| `tsc --noEmit` web | 0 galat |
| `vite build` web | berhasil |
| `deploy/update.sh` di `KreviaTest` | exit 0, 2.0.0 ke 2.0.0, vhost dirender ulang, layanan aktif |
| `deploy/smoke-test.sh` sebelum pembersihan | 71 lulus, 0 gagal |
| `deploy/smoke-test.sh` setelah pembersihan dan deploy akhir | 71 lulus, 0 gagal |
| Mode `/var/log/krevia` setelah deploy akhir | 0751 (root:adm), `/etc` root:root 0755 |
| Setelah perbaikan N17/B8: `deploy/update.sh` di `KreviaTest` | exit 0 (tiga kali, terakhir 21:46) |
| Uji regresi N17 (`deploy/checks/n17-tenant-symlink.ts`) | 16 dari 16 lulus; `/etc` tetap root:root 0755 |
| `deploy/smoke-test.sh` setelah perbaikan N17/B8 | 71 lulus, 0 gagal |
| 2026-12-10, setelah perbaikan G1-G3 dan review lanjutan: suite server | 1332 tes, 1330 lulus, 0 gagal, 2 dilewati |
| 2026-12-10: `tsc --noEmit` server dan web, `vite build` web | 0 galat, berhasil |
| 2026-12-10: seed demo lengkap (semua modul) di folder data kosong | exit 0; tidak ada pengenal yang diganti tersisa di database (kecuali yang sengaja dipertahankan) |
| 2026-12-10: `audit-fix-run.sh` di `KreviaTest` (deploy salinan dengan `.env`, `secret.key` dan `*.db` yang sengaja ditanam) | 20 lulus, 0 gagal: tidak ada berkas env/secret/db di `/opt/krevia-panel` maupun `.prev`, seed ditolak (juga mode sim pada salinan database produksi), penanda database ada, CLI tanpa `KP_ENV_FILE` ditolak |
| 2026-12-10: uji regresi N17 dan `deploy/smoke-test.sh` | 16 dari 16 lulus; 71 lulus, 0 gagal; `/etc` root:root 0755 |
| 2026-12-10, setelah review kedua: suite server dan `npm run typecheck` | 1339 tes, 1337 lulus, 0 gagal, 2 dilewati (7 tes baru di `seed-env-guards.test.ts`; uji mutasi: dengan perilaku lama 4 tes baru gagal); typecheck 0 galat |
| 2026-12-10, setelah review kedua: seed demo lengkap di folder data kosong, lalu UI | exit 0, 29 langkah selesai; halaman Domain menampilkan alias `tokoandi.example`, detail repositori Git menampilkan remote `git.example.com`; allowlist perawatan berisi IP pelanggan demo; tidak ada galat di log server |
| 2026-12-10, setelah review kedua: `audit-fix-run.sh` di `KreviaTest` | 30 lulus, 0 gagal. Tambahan: `KP_ENV_FILE` salah ketik ditolak; petunjuk yang dicetak saat alat dijalankan dari `/root` bisa langsung dijalankan; seed mode sim menolak salinan database produksi yang sedang dikunci; update dengan build web yang sengaja dirusak gagal (exit 1) lalu kode lama dipulihkan, panel tetap melayani UI dan API (200/200), tidak ada berkas env di folder kode, jumlah pengguna tidak berubah |
| 2026-12-10, setelah review kedua: uji regresi N17 dan `deploy/smoke-test.sh` | 16 dari 16 lulus; 71 lulus, 0 gagal; `/etc` root:root 0755 |
| 2026-12-11, batch perbaikan (N16, pembacaan tenant, PHP yatim, apt, mail.*, bahasa, AutoSSL, 502) dan review adversarial: suite server, typecheck, build web | 1351 tes, 1349 lulus, 0 gagal, 2 dilewati; typecheck 0 galat; build berhasil |
| 2026-12-11: `audit-fix-run.sh` di `KreviaTest` (deploy, N17, smoke, rollback build rusak) | 30 lulus, 0 gagal; N17 ALL PASS; smoke 0 gagal |
| 2026-12-11: cek item di `KreviaTest` | N16 25/25 (header From palsu ditolak 554 di 587/465 dan dengan envelope kosong, port 25 tidak berubah, DKIM tetap); pembacaan tenant 31/31 (termasuk FIFO di luar home tidak pernah dibuka); PHP yatim 10/10 (8.4 ke 8.5, pool dibuat, halaman PHP tersaji); apt: `apt list` 62, terpasang 61, phased 3; `mail.*` lewat http 301 ke webmail, `nginx -t` lulus; 502 saat restart 5/5 setelah perbaikan unit |
