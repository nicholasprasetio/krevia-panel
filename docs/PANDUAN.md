# Panduan Penggunaan Krevia Panel

Panduan berbasis tugas untuk tiga peran. Nama menu di bawah mengikuti label bahasa Indonesia pada antarmuka. Format penulisan: **Grup > Menu**, sesuai bilah samping (sidebar). Grup di Area Admin antara lain Akun Hosting, Pengguna, Paket, Domain, DNS, Email, Database, Keamanan, Software, Server, Statistik, Cadangan, Bantuan, Tagihan, Pengaturan, dan Log & Audit. Menu yang tampil bisa berbeda: panel menyembunyikan fitur yang tidak diizinkan untuk peran Anda (ACL) atau tidak termasuk dalam paket hosting.

Pengenalan antarmuka:

- **Area Admin** (`/admin`): untuk Super Admin dan Admin/Reseller, mirip WHM.
- **Area Hosting** (`/hosting/<id akun>`): panel pelanggan per akun hosting, mirip cPanel. Staf yang berwenang juga bisa membukanya.
- **Area Akun saya** (`/account`): profil, keamanan (kata sandi, 2FA, sesi, riwayat login), token API, dan notifikasi untuk semua peran. Grup Tagihan di area ini hanya tampil untuk pelanggan; staf mengelola tagihan di Area Admin.
- Pencarian cepat, pergantian bahasa (Indonesia/Inggris), dan tema terang/gelap tersedia di antarmuka. Preferensi bahasa dan tema disimpan di profil Anda.

---

# Bagian 1. Super Admin

## 1.1 Login pertama dan pengaturan awal

1. Buka `https://<hostname>:2087/` dan login dengan akun awal dari installer (berkas `/root/krevia-initial-admin.txt`, lihat [INSTALL.md](INSTALL.md)).
2. Buka **Akun saya > Keamanan > Kata sandi & 2FA**. Ganti kata sandi, lalu aktifkan 2FA (pindai kode QR di aplikasi autentikator, masukkan kode, **simpan 10 kode pemulihan** yang hanya tampil sekali).
3. Hapus berkas kredensial awal di server: `shred -u /root/krevia-initial-admin.txt`.
4. Isi **Pengaturan > Pengaturan Umum** (bahasa bawaan, zona waktu server, email admin, alamat panel, dan lama penyimpanan log).
5. Isi **Pengaturan > Branding** (nama perusahaan dan panel, logo, favicon, warna utama, pesan login, footer, email/URL dukungan).
6. Atur **Pengaturan > Email Sistem** (jalur pengiriman email dari panel: SMTP/sendmail/outbox) lalu kirim email uji. Banyak fitur (reset kata sandi, notifikasi, tagihan) bergantung pada ini.
7. Terbitkan SSL asli untuk panel dan email di **Keamanan > Sertifikat Layanan** setelah A record panel mengarah ke server.
8. Atur nameserver di **DNS > Nameserver** (ns1/ns2 dan IP-nya).

Tips: lakukan langkah 2 sebelum membuat pengguna lain. Setelah itu, jalankan **Keamanan > Penasihat Keamanan** untuk daftar periksa awal.

## 1.2 Pengaturan server

| Tugas | Menu | Catatan |
|---|---|---|
| Lihat info server (OS, kernel, CPU, RAM, disk) | **Server > Informasi Server** | |
| Start/stop/restart layanan (nginx, php-fpm, mariadb, postfix, dovecot, named, dll.) | **Server > Layanan** | Restart layanan memutus koneksi sebentar |
| Ubah hostname, zona waktu, resolver DNS | **Server > Hostname & Jaringan** | |
| Kelola kumpulan alamat IP, IP khusus (dedicated) | **Server > Alamat IP** | Memberi IP khusus ke akun membangun ulang vhost |
| Pembaruan sistem (apt) | **Server > Pembaruan Sistem** | Ada opsi hanya pembaruan keamanan; berjalan sebagai tugas latar belakang |
| Pengaturan Nginx global | **Server > Pengaturan Nginx** | Contoh: ukuran unggahan maksimum, gzip |
| Lihat tugas cron sistem | **Server > Tugas Terjadwal** | |
| Terminal root di peramban | **Server > Terminal Root** | Hanya Super Admin; sangat berkuasa, pakai dengan hati-hati |
| Kondisi panel itu sendiri | **Server > Kesehatan Panel** | Lihat juga 1.9 |
| Baca log (syslog, nginx, php-fpm, mail, auth, panel) | **Server > Log Server** | |
| Versi PHP terpasang, versi bawaan akun baru | **Software > Versi PHP** | Pasang/hapus versi berjalan sebagai tugas latar belakang |
| Aplikasi 1-klik: aktif/nonaktif | **Software > Katalog Aplikasi** | |
| FTP server (wajib TLS, rentang pasif) | **Server > FTP** | |

## 1.3 Paket hosting

1. **Paket > Paket Hosting > Buat Paket**.
2. Isi nama, batas (disk, bandwidth, jumlah akun email, database, domain, dan lainnya; **0 berarti tak terbatas**), versi PHP yang diizinkan, harga bulanan/tahunan (IDR), dan apakah paket publik.
3. Di editor daftar fitur, matikan fitur yang tidak boleh dipakai paket tersebut (contoh: Terminal, SSH, PostgreSQL).
4. Simpan. Paket bisa digandakan dan diubah. **Paket yang sedang dipakai akun tidak bisa dihapus begitu saja**: saat menghapus, panel meminta Anda memilih paket tujuan, memindahkan semua akunnya ke sana, lalu baru menghapus paket.
5. Di halaman **Paket > Paket Hosting** ada kartu **Batas atas reseller** (hanya Super Admin): batas tertinggi CPU, memori, proses, inode, laju email, dan I/O yang boleh diberikan reseller. Reseller tidak bisa membuat paket atau akun di atas nilai ini atau "tak terbatas".

Tips: buat paket per kelas (misalnya Starter, Bisnis, Pro) dan beri nama yang jelas bagi reseller.

## 1.4 Reseller dan ACL

1. **Pengguna > Reseller > Tambah Reseller**.
2. Isi nama, username, email, telepon, perusahaan. Kata sandi bisa dibuat otomatis dan dikirim lewat email.
3. Atur **plafon**: jumlah akun maksimum, disk, bandwidth, dan opsi *overselling* (bila aktif, total disk/bandwidth akun boleh melebihi plafon; jumlah akun tetap dibatasi).
4. Atur **ACL (hak akses)**: centang izin yang boleh dipakai, misalnya mengelola pelanggan, paket, DNS, tagihan. Ada tombol untuk memilih izin bawaan. Beberapa izin sensitif **tidak** ikut izin bawaan dan harus dicentang sendiri: ubah batas per akun (`accounts.limits`), aktifkan akses shell (`accounts.shell`), impor cadangan cPanel (`backups.import`), kelola IP khusus (`server.ips`), dan terminal akun pelanggan (`devtools.terminal`).
5. Buka **Detail Reseller** untuk melihat pemakaian terhadap plafon, menangguhkan (opsional beserta seluruh akunnya), atau masuk sebagai reseller (*login-as*).
6. Menghapus reseller: pilih memindahkan pelanggan dan akunnya ke Super Admin atau reseller lain, atau mengakhiri (terminate) semuanya. Anda harus mengetik username reseller untuk konfirmasi.

Administrator Super Admin tambahan dikelola di **Pengguna > Administrator**. Anda tidak dapat menghapus diri sendiri atau Super Admin terakhir.

## 1.5 Pelanggan dan akun hosting

**Membuat pelanggan:** **Pengguna > Pelanggan** > tambah. Isi data kontak, kata sandi (atau buat otomatis), bahasa, dan reseller pemilik (khusus Super Admin).

**Membuat akun hosting:** **Akun Hosting > Buat Akun**.
1. Isi domain utama (username disarankan otomatis dari domain).
2. Pilih pemilik: pelanggan yang ada, atau buat pelanggan baru.
3. Pilih paket, versi PHP, akses shell, dan IP.
4. Buat kata sandi dengan penghasil otomatis. Simpan.
5. Panel membuat pengguna sistem, vhost, zona DNS, dan layanan terkait. Pantau di **Log & Audit > Tugas Latar Belakang** bila ada yang gagal.

**Mengelola akun:** **Akun Hosting > Daftar Akun** > klik akun. Tersedia ringkasan pemakaian, domain, aktivitas, ubah pemilik, ganti paket (dengan pemeriksaan batas), ganti kata sandi sistem, aktif/nonaktifkan shell, **batas khusus per akun**, buka panel hosting, dan masuk sebagai pemilik. Aksi massal tersedia dari daftar (suspend, aktifkan, ganti paket).

## 1.6 Suspend dan terminasi

- **Suspend:** pada detail akun, pilih **Suspend** dan isi alasan. Situs diganti halaman penangguhan, dan akun bisa **diaktifkan kembali** kapan saja. Suspend pelanggan dapat diteruskan ke semua akunnya.
- **Terminate (hapus permanen):** pada detail akun, pilih **Terminate**, lalu ketik username akun untuk konfirmasi. Ini menghapus akun beserta datanya. **Buat cadangan dulu** (lihat 1.8).
- Penangguhan otomatis karena tunggakan diatur di **Tagihan > Aturan penagihan** (lihat 1.10).

## 1.7 Keamanan

| Tugas | Menu |
|---|---|
| Daftar periksa keamanan server dengan tautan perbaikan | **Keamanan > Penasihat Keamanan** |
| Firewall UFW: aturan port, preset layanan | **Keamanan > Firewall** |
| Fail2ban: jail, IP terblokir, buka blokir, daftar putih | **Keamanan > Fail2ban** |
| Perlindungan login panel: IP/pengguna terkunci, whitelist/blacklist | **Keamanan > Perlindungan Login Panel** |
| Pengaturan SSH server (port, login root, kata sandi) | **Keamanan > Server SSH** |
| ModSecurity global | **Keamanan > ModSecurity** |
| Pemindai malware (ClamAV) | **Keamanan > Pemindai Malware** |
| Kebijakan kata sandi, batas percobaan login, TTL sesi, wajib 2FA untuk staf, daftar IP admin, tautan "Lupa kata sandi" | **Pengaturan > Kebijakan Keamanan** |
| Domain yang diblokir (nama sensitif, hostname sendiri) | **Domain > Daftar Blokir Domain** |

Peringatan: sebelum mengubah port SSH atau mematikan login password, pastikan Anda punya kunci SSH dan akses konsol dari penyedia VPS. Salah atur firewall dapat mengunci Anda dari server.

## 1.8 Cadangan

1. **Cadangan > Tujuan Cadangan** (hanya Super Admin): tambah tujuan (folder lokal, SFTP lewat SSH dengan rsync opsional, atau penyimpanan S3-compatible). Uji sambungan. **Cadangan > Pengaturan Cadangan** (hanya Super Admin) memuat pengaturan umum modul.
2. **Cadangan > Jadwal Cadangan**: buat kebijakan (akun mana, harian/mingguan/bulanan, jam, jumlah salinan yang disimpan, jenis, tujuan, izinkan pelanggan memulihkan sendiri).
3. **Cadangan > Riwayat Jadwal**: lihat hasil dan log tiap eksekusi; jalankan sekarang bila perlu.
4. **Cadangan > Pemulihan**: pulihkan akun (termasuk akun yang sudah dihapus) dari cadangan.
5. **Cadangan > Impor cPanel** (reseller perlu izin `backups.import`): unggah arsip `cpmove-*.tar.gz`/`backup-*.tar.gz` untuk membuat akun baru dari cPanel lama (berkas, database, email, DNS, domain tambahan).
6. **Pengaturan > Cadangan Konfigurasi**: ekspor/impor pengaturan panel (JSON).

Penting: modul Cadangan menyimpan **akun pelanggan** (berkas, database, email). Berkas konfigurasi panel dan server (`/var/lib/krevia`, `/etc/krevia`, dll.) tetap harus dicadangkan sendiri; lihat [INSTALL.md](INSTALL.md) bagian 8. Simpan salinan di luar server.

## 1.9 Pembaruan

- **Pembaruan sistem operasi:** **Server > Pembaruan Sistem** (apt, bisa hanya keamanan).
- **Pembaruan panel:** dari terminal server, `sudo bash /path/ke/krevia-baru/deploy/update.sh`. Database dicadangkan otomatis, dan versi lama dikembalikan bila panel baru gagal naik. Lihat [INSTALL.md](INSTALL.md) bagian 7.
- Setelah pembaruan, buka **Server > Kesehatan Panel** untuk memeriksa kondisi.

## 1.10 Penagihan dan bantuan (bila dipakai)

- **Tagihan > Rekening & QRIS**: isi rekening bank dan unggah gambar QRIS untuk instruksi pembayaran.
- **Tagihan > Aturan penagihan**: awalan nomor invoice, tarif PPN (bawaan 11%), hari jatuh tempo, pengingat, penangguhan otomatis setelah N hari, terminasi otomatis (opsional).
- **Tagihan > Tagihan** (ada tombol buat tagihan), **Pembayaran**, **Perpanjangan**, **Laporan pendapatan**: faktur manual dan faktur perpanjangan otomatis (dibuat 14 hari sebelum jatuh tempo, bawaan), verifikasi bukti transfer, tandai lunas (memperpanjang jatuh tempo dan mengaktifkan kembali akun yang ditangguhkan karena tunggakan, bila opsi itu menyala), laporan bulanan. Pembayaran dicatat secara manual (transfer bank atau QRIS); belum ada integrasi payment gateway.
- **Bantuan**: Tiket, Pengumuman, Balasan Cepat, Departemen, Kelola Artikel (basis pengetahuan), Pengaturan Bantuan.

## 1.11 Pemantauan

| Tugas | Menu |
|---|---|
| Ringkasan: akun, pemakaian, peringatan (ditangguhkan, hampir penuh, SSL kedaluwarsa, tugas gagal) | **Dasbor** |
| CPU, load, RAM, disk, jaringan | **Statistik > Beban Server** |
| Proses berjalan, hentikan proses | **Statistik > Manajer Proses** |
| Akun dengan pemakaian terbesar | **Statistik > Pemakaian Akun** |
| Kesehatan panel | **Server > Kesehatan Panel** |
| Siapa melakukan apa | **Log & Audit > Log Audit** (bisa diekspor CSV) |
| Perintah yang dijalankan panel | **Log & Audit > Log Perintah** |
| Tugas gagal / ulangi | **Log & Audit > Tugas Latar Belakang** |
| Antrean email, batas kirim, log email | **Email > Antrean Email / Batas Kirim Email / Log Email** |
| Kesehatan email dan Rspamd | **Email > Kesehatan Email / Mesin Anti-Spam** |

---

# Bagian 2. Admin / Reseller

Reseller memakai **Area Admin**, tetapi hanya melihat pelanggan dan akun miliknya, serta fitur yang diizinkan Super Admin lewat ACL. Menu yang tidak tampil berarti tidak diizinkan.

## 2.1 Mengelola pelanggan sendiri

1. **Pengguna > Pelanggan** > tambah pelanggan (nama, username, email, kata sandi atau buat otomatis, kontak).
2. Dari daftar: cari, filter status, ubah data, **suspend/aktifkan**, atur ulang kata sandi (isi sendiri atau kirim email), atau masuk sebagai pelanggan untuk membantu.
3. Pelanggan baru otomatis menjadi milik Anda. Anda tidak bisa memindahkan pelanggan ke reseller lain (hanya Super Admin).

## 2.2 Membuat dan mengelola akun hosting

1. **Akun Hosting > Buat Akun**, pilih pelanggan, paket, dan versi PHP seperti pada 1.5.
2. Panel menolak pembuatan akun bila melebihi **plafon** Anda: jumlah akun, serta total disk dan bandwidth kecuali *overselling* diaktifkan untuk Anda. Pesan penolakan menyebut batas yang terlewati.
3. Lihat pemakaian terhadap plafon Anda di **Pengguna > Kuota Saya**. Bila plafon kurang, minta Super Admin menaikkannya.
4. Pada detail akun: ubah paket (dengan pemeriksaan batas), suspend/aktifkan dengan alasan, terminate (ketik username), atur batas khusus akun, ganti kata sandi sistem.

Tips: gunakan **Statistik > Pemakaian Akun** (izin `metrics.view`) untuk melihat akun yang hampir penuh sebelum pelanggan mengeluh.

## 2.3 Paket

- Dengan izin `packages.manage`, buka **Paket > Paket Hosting** untuk membuat, menggandakan, mengubah, dan menghapus paket **milik sendiri**. Paket global dari Super Admin yang dibuka untuk umum tampil hanya-baca dan bisa dipakai untuk akun Anda.
- Paket Anda tidak boleh memberi CPU, memori, proses, inode, atau laju email "tak terbatas" dan tidak boleh melewati batas atas reseller yang ditetapkan Super Admin. Paket dengan akses shell hanya bisa dibuat bila Anda punya izin `accounts.shell`.
- Akun yang memakai paket Anda tetap dihitung terhadap plafon reseller (akun, disk, bandwidth).

## 2.4 Branding

Branding (logo, nama panel, warna) hanya tersedia untuk **Super Admin** (menu Pengaturan > Branding); semua perubahan berlaku untuk seluruh panel. Reseller tidak punya menu atau pengaturan branding sendiri. Bila Anda perlu tampilan khusus, hubungi Super Admin.

## 2.5 Layanan lain dalam cakupan Anda (sesuai ACL)

Menu berikut tampil bila Super Admin memberi izinnya. Semuanya hanya menyangkut pelanggan dan akun milik Anda.

| Menu | Izin yang diperlukan |
|---|---|
| **DNS > Zona DNS** | `dns.manage` |
| **Domain > Semua Domain** | `domains.manage` |
| **Email > Email Pelanggan** | `email.manage` |
| **Email > Keandalan Email**, **Lacak Pengiriman** | `mailops.manage` |
| **Database > Database pelanggan** | `databases.manage` |
| **Software > Instalasi Aplikasi** (aplikasi 1-klik pelanggan) | `apps.manage` |
| **Software > Alat Pengembang**, **Aplikasi Pelanggan** | `devtools.manage` |
| **Software > PHP per akun** | `php.fpm` |
| **Keamanan > SSL/TLS**, **Semua Sertifikat**, **AutoSSL per Akun** | `ssl.manage` |
| **Keamanan > Pemindai Malware** | `security.malware` |
| **Server > FTP** (akun dan sesi FTP pelanggan) | `files.ftp` |
| **Server > Alamat IP** (IP khusus) | `server.ips` (tidak aktif bawaan) |
| **Statistik > Pemakaian Akun** | `metrics.view` |
| **Cadangan** (kebijakan, riwayat, pemulihan) | `backups.manage` |
| **Log & Audit > Log Audit**, **Tugas Latar Belakang** (hanya yang menyangkut pelanggan Anda) | `settings.logs` |
| **Tagihan** (invoice, pembayaran, perpanjangan, laporan, rekening) | `billing.manage` |
| **Bantuan > Pengumuman**, **Balasan Cepat** | `support.manage` |

- **Bantuan > Tiket** dan **Pusat Bantuan** selalu tampil. Anda melihat tiket pelanggan Anda sendiri; Super Admin melihat semuanya.
- Menu khusus Super Admin (misalnya Firewall, Fail2ban, Layanan, Pengaturan, Tujuan Cadangan, Branding) tidak tampil untuk reseller.

---

# Bagian 3. Pelanggan

Setelah login, pilih akun hosting Anda (bila punya lebih dari satu), lalu gunakan menu **Hosting**. Menu yang tidak ada berarti fitur itu tidak termasuk di paket Anda; hubungi penyedia hosting.

## 3.1 Domain

- **Domain > Domain**: tambah domain tambahan (addon), subdomain, atau alias (parked). Ubah folder dokumen, versi PHP, **paksa HTTPS**, pilihan www/non-www.
- **Domain > Pengalihan**: buat redirect 301/302/307/308.
- **Domain > Mode Perawatan**: tampilkan halaman 503 dengan pesan Anda saat memperbarui situs; bisa mengizinkan IP tertentu tetap melihat situs.
- Tips: domain baru harus diarahkan ke nameserver penyedia hosting di registrar agar aktif.

## 3.2 File

- **File > File Manager**: unggah (seret dan lepas), unduh, buat/ubah nama/salin/pindah, hapus ke tempat sampah (bisa dipulihkan), ubah izin (chmod), edit teks, kompres dan ekstrak (zip/tar.gz), cari.
- **File > Penggunaan Disk**: lihat folder terbesar.
- **File > Akun FTP**: buat akun FTP dan unduh pengaturan FileZilla.
- Lainnya: **Privasi Folder** (sandi untuk folder), **Daftar File Folder**, **Hotlink**, **Halaman Error**.
- Tips: situs utama ada di `public_html`; domain tambahan di folder bernama domainnya.

## 3.3 Email

1. **Email > Akun Email** > buat akun (alamat, kata sandi, kuota).
2. Buka webmail dari tombol **Buka webmail** (Roundcube), atau pakai aplikasi surel di ponsel/komputer. Di menu baris akun pilih **Hubungkan perangkat**: tampil host, port, dan keamanan IMAP/POP3/SMTP, serta unduhan konfigurasi otomatis untuk **Thunderbird** (autoconfig XML), **Outlook** (autodiscover), dan **iPhone/Mac** (`.mobileconfig`). Nama pengguna adalah alamat email lengkap.
3. Lainnya: **Penerusan Email**, **Balasan Otomatis**, **Filter Email**, **Milis**, **Alamat Bawaan** (catch-all), **Perutean Email**, **Ruang Email** (pemakaian).
4. **Email > Filter Spam**: atur ambang skor dan daftar izinkan/tolak.
5. **Email > Keandalan Email**: periksa DKIM, SPF, DMARC domain Anda dan tekan **Perbaiki** bila ada yang kurang. **Lacak Pengiriman** membantu mencari email yang tidak sampai.

## 3.4 Database

- **Database > Database**: buat database (MySQL/MariaDB atau PostgreSQL) dan pengguna, atur hak akses. Nama diawali `<username>_`.
- **Database > Pengelola database**: lihat tabel, jelajahi data, jalankan SQL, ekspor CSV.
- **Database > Cadangan database**: unduh `.sql.gz` atau pulihkan dari berkas.
- **Database > Akses jarak jauh**: izinkan IP tertentu terhubung dari luar. Sebutkan IP spesifik; hindari `%` bila tidak perlu.
- Tips: catat kata sandi database di file konfigurasi aplikasi Anda; panel tidak menampilkannya lagi.

## 3.5 SSL

- **Keamanan > SSL/TLS**: lihat status sertifikat tiap domain. Tekan terbitkan/perbarui untuk **AutoSSL** (gratis, Let's Encrypt/ZeroSSL, diperpanjang otomatis).
- **Sertifikat** untuk memasang sertifikat sendiri; **Kunci & CSR** untuk membuat kunci dan permintaan sertifikat.
- Syarat penerbitan: DNS domain sudah mengarah ke server dan port 80 terbuka. Setelah terbit, aktifkan **Paksa HTTPS** di menu Domain.

## 3.6 Cadangan

- **File > Cadangan**: buat cadangan penuh atau sebagian (berkas, database, email, DNS), unduh, hapus, dan pulihkan (penuh, per berkas/folder, atau satu database).
- Jumlah cadangan dibatasi paket. Cadangan terjadwal oleh penyedia muncul di daftar yang sama.
- Tips: unduh cadangan penting dan simpan sendiri.

## 3.7 Aplikasi dan WordPress

1. **Software > Pemasang Aplikasi**: pilih aplikasi (WordPress, WooCommerce, Joomla, Drupal, dan lainnya), pilih domain dan folder, isi judul dan akun admin. Database dibuat otomatis. Pemasangan berjalan di latar belakang.
2. **Software > Aplikasi Terpasang**: lihat versi, buka situs/admin, perbarui, hapus. Untuk WordPress buka detail instalasinya: ada tab Ringkasan, Plugin, Tema, Pengaturan (mode perawatan, mode debug, pembaruan otomatis), Alat (ganti URL/teks dengan pratinjau dulu), dan **Staging**. Tombol login admin sekali klik membuat tautan yang hanya berlaku sekitar 60 detik dan sekali pakai. Staging menyalin situs beserta database-nya ke subdomain baru (misalnya `staging.domainanda.com`) dan memakai jatah subdomain dan database paket Anda; salinan staging tidak bisa disalin lagi, dan tidak ada tombol untuk mendorongnya kembali ke situs utama.
   Tab pengelola WordPress hanya ada bila paket Anda menyertakan fitur **Manajer WordPress**; bila tidak, panel menampilkan pesan agar Anda meningkatkan paket.
3. **Software > Aplikasi Node.js & Python**: jalankan aplikasi Node/Python/Ruby lewat domain Anda, dengan variabel lingkungan dan log.

## 3.8 Cron

- **Lanjutan > Cron Jobs**: pilih jadwal bawaan atau tulis sendiri, isi perintah, dan (opsional) alamat email hasil. Bisa dinonaktifkan sementara.
- Tips: gunakan jalur lengkap (misalnya `/usr/bin/php`), dan jangan menjadwalkan lebih sering dari yang perlu.
- Menu lain di grup Lanjutan: **Git** (deploy dari repositori), **Terminal** (butuh akses shell di paket), **Alat Pengembang**.

## 3.9 DNS

- **Domain > Editor Zona DNS**: tambah/ubah/hapus record A, AAAA, CNAME, MX, TXT, SRV, CAA, NS, PTR, dan ALIAS. Record yang dikelola modul lain (misalnya DKIM) ditandai hanya-baca.
- Gunakan fitur **kesehatan DNS** dan **alat pencarian** untuk memeriksa delegasi dan record.
- **Dynamic DNS**: perbarui record A/AAAA lewat URL bertoken (untuk IP rumah yang berubah).
- Perubahan DNS butuh waktu menyebar (menurut TTL, bisa hingga beberapa jam).

## 3.10 Pengaturan PHP

- **Software > Versi PHP**: pilih versi PHP per domain.
- **Software > Pengaturan PHP**: ubah `memory_limit`, `upload_max_filesize`, `post_max_size`, `max_execution_time`, `max_input_vars`, `display_errors`, zona waktu, dan lain-lain dalam rentang aman.
- **Ekstensi & info PHP**: lihat ekstensi terpasang. **Proses PHP (FPM)** menampilkan pengaturan proses.
- Tips: nilai terlalu tinggi bisa ditolak karena batas paket. Matikan `display_errors` di situs produksi.

## 3.11 Keamanan akun dan 2FA

- **Akun saya > Keamanan > Kata sandi & 2FA**: ganti kata sandi, aktifkan 2FA (kode QR + 10 kode pemulihan), nonaktifkan 2FA (butuh kata sandi dan kode; tidak bisa dimatikan oleh staf bila kebijakan keamanan server mewajibkan 2FA untuk staf).
- **Perangkat & sesi**: lihat dan cabut sesi login. **Riwayat login**: periksa upaya masuk mencurigakan.
- **Akun saya > Pengembang > Token API**: buat token dengan opsi baca-saja, daftar IP yang diizinkan, dan kedaluwarsa; token tampil sekali.
- Di panel hosting: **Keamanan > Blokir IP**, **Akses SSH** (kunci SSH, bila paket mengizinkan), **ModSecurity**, **Blokir Bot AI**, **Pemindai Malware**.

## 3.12 Tiket bantuan

- **Bantuan > Tiket Bantuan**: buat tiket (subjek, departemen, prioritas, akun terkait, lampiran) dan balas. Notifikasi dikirim lewat email dan di dalam panel.
- **Bantuan > Pusat Bantuan**: artikel panduan yang bisa dicari. **Pengumuman**: berita dari penyedia hosting.
- Tips: sertakan pesan galat dan langkah yang sudah dicoba agar cepat ditangani.

## 3.13 Tagihan

- **Akun saya > Tagihan** (atau grup Tagihan di panel hosting): daftar invoice (belum dibayar, lunas, jatuh tempo), detail dan halaman cetak.
- **Cara pembayaran**: rekening bank dan QRIS yang diatur penyedia hosting; unggah bukti transfer.
- **Riwayat pembayaran**: catatan pembayaran. Akun yang ditangguhkan karena tunggakan diaktifkan kembali setelah invoice ditandai lunas oleh staf.
- Bila menu Tagihan tidak muncul, penyedia hosting Anda tidak memakainya.

## 3.14 Statistik

- **Statistik > Pengunjung, Bandwidth, Log Akses & Error, Pemakaian Resource**: pantau lalu lintas, galat, dan penggunaan CPU/memori akun.
