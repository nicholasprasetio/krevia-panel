# Instalasi Krevia Panel (K-Panel)

Panduan memasang Krevia Panel di server Ubuntu 26.04 LTS atau 24.04 LTS. Seluruh perangkat lunak yang dipasang gratis dan sumber terbuka.

Ubuntu 24.04: arsip Ubuntu tidak punya PHP 8.5, Dovecot 2.4, dan acme.sh. Installer menambahkan `ppa:ondrej/php`, repositori
Dovecot CE 2.4 (sidik jari kunci dikunci, paket `dovecot-*` di-pin ke repo.dovecot.org) dan rilis acme.sh 3.1.2 (SHA-256
dikunci, `/opt/acme.sh` + `/usr/local/bin/acme.sh`). Konfigurasi dasar Dovecot CE disamakan dengan paket Ubuntu
(`local.conf` dimuat, tanpa login PAM, tanpa ManageSieve). nginx tetap 1.24 dari Ubuntu: installer dan `update.sh` menulis
`KP_NGINX_HTTP2_LISTEN=1` sehingga HTTP/2 ditulis di baris `listen` (nginx < 1.25.1 tidak mengenal `http2 on;`).

## 1. Kebutuhan VPS

| Item | Minimum | Disarankan |
|---|---|---|
| Sistem operasi | Ubuntu 26.04 LTS atau 24.04 LTS (bersih, tanpa panel lain) | 26.04 |
| CPU / RAM | 2 vCPU / 2 GB | 4 vCPU / 4 GB atau lebih |
| Disk | 30 GB | SSD/NVMe 80 GB+, kuota pengguna aktif pada filesystem `/home` (ext4 atau XFS) |
| Jaringan | 1 IPv4 publik, akses keluar HTTPS (443) | + IPv6, reverse DNS (PTR) ke nama host server |
| Akses | root (SSH) | login SSH dengan kunci |
| Nama host | FQDN, misalnya `panel.contoh.com`, dengan A record ke IP server | sama |

Catatan penting:

- Jangan memasang di server yang sudah berisi nginx/Apache, MariaDB, Postfix, atau BIND dengan konfigurasi sendiri: installer mengambil alih konfigurasi layanan-layanan itu.
- Port 25 keluar sering diblokir oleh penyedia VPS. Tanpa port 25 keluar, server tidak dapat mengirim email ke server lain (menerima email tetap bisa bila port 25 masuk terbuka). Minta penyedia membukanya sebelum menjual layanan email.
- Jangan menimpa `/root/.ssh/authorized_keys` atau kunci privat platform di `/root/.ssh` (`id_rsa`, `id_ed25519`, dan sejenisnya). Pada Elastic VPS Dewacloud, SSH Gate dan Web SSH masuk sebagai root dengan kunci yang platform taruh di sana saat VM dibuat. `install.sh` dan `update.sh` tidak menulis berkas itu. Kunci SSH akun hosting hanya ditambahkan (append) ke `~/.ssh/authorized_keys` milik akun itu; kunci yang sudah ada, termasuk yang tidak dipasang panel, dibiarkan.
- Container Virtuozzo/Jelastic (misalnya Dewacloud): firewall platform menulis aturannya sendiri ke iptables container
  (REJECT sebelum rantai ufw), sehingga port yang dibuka ufw/panel tetap tertutup. Matikan firewall platform di dashboard
  (Settings → Firewall) lalu jalankan `ufw --force enable` dan `systemctl restart fail2ban`, karena mematikannya ikut
  mengosongkan iptables. Quota pengguna di container OpenVZ hanya bisa diaktifkan penyedia dari sisi host; tanpa itu batas
  disk per akun hanya dihitung panel. Image Ubuntu VPS-nya juga membawa `rpcbind` (port 111): ufw memblokirnya.
- Port 3306 (MariaDB) dan 5432 (PostgreSQL) sengaja tidak dibuka di firewall. Buka sendiri hanya jika pelanggan memerlukan akses database dari luar (`ufw limit 3306/tcp`).

## 2. Pasang dengan satu perintah

Salin repositori ke folder kerja tersendiri di server (misalnya `git clone <alamat-repo> /root/krevia-panel`, atau `rsync`). Jangan langsung ke `/opt/krevia-panel`, karena itu folder tujuan pemasangan. Lalu dari folder tersebut jalankan sebagai root:

```bash
sudo bash deploy/install.sh --hostname panel.contoh.com --admin-email anda@contoh.com
```

Opsi (semuanya opsional, semuanya bisa dipakai tanpa interaksi):

| Opsi | Bawaan | Keterangan |
|---|---|---|
| `--hostname <fqdn>` | FQDN server saat ini | Nama host server, dipakai untuk panel, email, dan sertifikat sementara |
| `--admin-email <email>` | `admin@<hostname>` | Email super admin pertama |
| `--admin-user <nama>` | `admin` | Nama login super admin pertama |
| `--panel-port <port>` | `2087` | Port HTTPS publik panel |
| `--internal-port <port>` | `12087` | Port loopback listener webhook push-to-deploy (hanya rute `POST /api/hooks/devtools/git/<token>`, URI upstream dibangun ulang dari token sehingga trik `..`/`%2e`/`;` selalu 404, nginx menimpa `X-Forwarded-For` dengan 127.0.0.1); panel sendiri mendengarkan di unix socket `/run/krevia/panel.sock` (grup `www-data`), tidak bisa dibuka tenant |
| `--source <dir>` | repositori tempat `install.sh` berada | Sumber kode panel |
| `--node-major <n>` | `26` | Versi utama Node.js dari nodejs.org (minimum 24) |
| `--skip-firewall` | (mati) | Jangan ubah ufw |
| `--force` | (mati) | Lanjut di rilis Ubuntu selain 26.04/24.04 (tidak didukung) |

Yang dilakukan installer (aman dijalankan ulang, hasil yang sama):

1. Memasang paket apt: nginx, PHP 8.5-FPM, MariaDB, PostgreSQL, BIND, Postfix, Dovecot 2.4, rspamd, Roundcube, Pure-FTPd, fail2ban, ClamAV, ufw, quota, acme.sh, dan alat pendukung.
2. Memasang Node.js dari tarball resmi nodejs.org (checksum SHA-256 diverifikasi) di `/opt/node`.
3. Menyalin kode ke `/opt/krevia-panel`, menjalankan `npm ci`, membangun antarmuka web, lalu membuang dependensi dev.
4. Membuat `/etc/krevia/krevia.env` (0600, `KP_MODE=linux`, `KP_SECRET` acak yang dipertahankan saat dijalankan ulang) dan `/var/lib/krevia` (0700).
5. Membuat super admin pertama lewat CLI (tanpa jendela setup terbuka). Kata sandi acak disimpan di `/root/krevia-initial-admin.txt` (0600) dan ditampilkan sekali di akhir instalasi.
6. Memasang service systemd `krevia-panel`, nginx (panel di port 2087 dengan TLS self-signed, terpisah dari vhost pelanggan), dan konfigurasi dasar semua modul (direktori include nginx, pool PHP-FPM, include BIND + AppArmor, peta virtual Postfix dengan pemeriksaan `reject_sender_login_mismatch` (pengirim amplop harus alamat milik login SMTP) ditambah kebijakan pengirim rspamd `/etc/rspamd/local.d/rspamd.lua` (header From kiriman ber-login di 587/465/webmail harus sama dengan login SMTP, juga untuk pengirim kosong `<>`; Roundcube tidak bisa memilih alamat identitas lain; juga diterapkan oleh `update.sh`), Dovecot, rspamd + Redis khusus rspamd, Roundcube di `https://<hostname>/webmail/`, Pure-FTPd PureDB, MariaDB root via `unix_socket`, peer map PostgreSQL, quota, `/proc` dengan `hidepid=2`, wp-cli, composer, jail fail2ban, ClamAV, ufw).
7. Menampilkan ringkasan: URL panel, lokasi kredensial, status layanan, dan langkah berikutnya.

**NicholAI SSO (opsional).** Installer tidak mengisi `KREVIA_SSO_SECRET`. Agar menu "NicholAI Tools" berjalan, tambahkan di `/etc/krevia/krevia.env` satu baris `KREVIA_SSO_SECRET=` diikuti rahasia acak minimal 32 karakter (misalnya keluaran `openssl rand -hex 32`), lalu `systemctl restart krevia-panel`. Opsional: `NICHOLAI_ORIGIN` (bawaan `https://nichol.ai.id`). Nilai rahasia tidak pernah ditulis di repositori. `update.sh` tidak mengubah `/etc/krevia`, jadi baris yang sudah ada tetap ada saat pembaruan kode.

Log lengkap instalasi: `/var/log/krevia-install.log` (kata sandi admin tidak ditulis ke log).

Mode file yang dijaga oleh `install.sh` dan `update.sh` (`harden_file_modes`, idempoten): kode panel `/opt/krevia-panel` milik root dan tidak bisa ditulis grup/lainnya (rsync `--chmod=go-w`, salinan rollback `/opt/krevia-panel.prev` 0700), `/etc/krevia` 0700, `krevia.env` 0600, `/var/lib/krevia` 0700, `/root/krevia-initial-admin.txt` 0600, `/var/log/krevia` root:adm (bukan www-data), `panel.log` 0640 root:adm (bisa memuat URL webhook bertoken), `/var/log/krevia/domains` 0750 root:adm (log akses tiap domain tidak terbaca tenant lain). `smoke-test.sh` memeriksa semuanya. Untuk memeriksa hasil instalasi dengan akun uji nyata (membuat dan menghapus akun hosting, email, database, FTP), jalankan `sudo bash deploy/smoke-test.sh`.

## 3. Login pertama

1. Buka `https://<hostname>:2087/` (atau `https://<IP-server>:2087/`). Browser akan memperingatkan sertifikat self-signed: itu normal sampai Anda menerbitkan sertifikat asli (bagian 5).
2. Login dengan akun dan kata sandi di `/root/krevia-initial-admin.txt`.
3. Segera ganti kata sandi, aktifkan 2FA di menu Akun > Keamanan, lalu hapus berkas kredensial: `shred -u /root/krevia-initial-admin.txt`.
4. Jendela setup web (`/api/auth/setup`) ditutup di server Linux. Jika suatu saat perlu membuat admin pertama secara manual (database kosong), isi `KP_SETUP_TOKEN` (minimal 16 karakter acak) di `/etc/krevia/krevia.env`, restart panel, kirim token itu di header `x-kp-setup-token`, lalu hapus barisnya setelah selesai. Cara lain, sebagai root: `cd /opt/krevia-panel && KP_ENV_FILE=/etc/krevia/krevia.env node server/src/cli/create-admin.ts --username admin --email anda@example.com --password-file /root/krevia-initial-admin.txt` (kata sandi acak hanya ditulis ke berkas itu). Tanpa `KP_ENV_FILE` perintah ini ditolak, karena akan memakai database simulasi, bukan database panel.

## 4. DNS dan nameserver

1. Di registrar domain `contoh.com`, buat A record `panel.contoh.com` ke IP server (dan AAAA bila ada IPv6).
2. Agar server menjadi nameserver pelanggan, daftarkan glue record (child nameserver) `ns1.contoh.com` dan `ns2.contoh.com` ke IP server di registrar domain induknya. Installer mengisi pengaturan Server > `ns1`/`ns2` dari nama host (`ns1.<domain>` dan `ns2.<domain>`); sesuaikan di menu Pengaturan bila berbeda.
3. Untuk setiap domain pelanggan, arahkan nameserver di registrar ke `ns1`/`ns2` tadi. Zona dibuat otomatis oleh panel saat akun/domain dibuat.
4. Minta penyedia VPS mengatur reverse DNS (PTR) IP server ke nama host server, dan tambahkan record SPF/DKIM/DMARC (dibuat panel di zona domain pelanggan).

## 5. SSL untuk panel

Installer memasang sertifikat self-signed sementara di `/etc/krevia/ssl/_service/panel/` dan `/etc/krevia/ssl/_service/mail/`. Setelah A record `panel.contoh.com` mengarah ke server:

1. Buka menu SSL di panel, isi `panel_hostname` dan `mail_hostname` pada pengaturan SSL.
2. Terbitkan sertifikat layanan `panel` dan `mail` (Let's Encrypt lewat acme.sh, tantangan HTTP-01 lewat port 80).
3. Panel mengganti berkas sertifikat di lokasi yang sama dan me-reload nginx, Postfix, dan Dovecot. Pembaruan berjalan otomatis.

## 6. Port firewall (ufw)

Installer mengizinkan port berikut (kecuali dengan `--skip-firewall`), lalu mengaktifkan ufw:

| Port | Fungsi |
|---|---|
| 22/tcp (atau port sshd saat ini) | SSH |
| 80, 443/tcp | situs web, tantangan ACME, webmail |
| 2087/tcp (`--panel-port`) | panel |
| 21/tcp, 30000-30100/tcp | FTP + rentang pasif |
| 25, 465, 587/tcp | SMTP (masuk, smtps, submission) |
| 110, 995, 143, 993/tcp | POP3/IMAP |
| 53/tcp+udp | DNS |

3306 dan 5432 tertutup. Port aplikasi pelanggan (20000-29999) hanya mendengarkan di `127.0.0.1`.

## 7. Update

```bash
# di server, dari folder kerja hasil git clone (bukan /opt/krevia-panel)
cd /root/krevia-panel && git pull
sudo bash deploy/update.sh
```

`update.sh` mencadangkan database ke `/var/backups/krevia/updates/<waktu>/`, menyalin kode baru, menjalankan `npm ci`, membangun web, lalu me-restart panel. `/etc/krevia` dan `/var/lib/krevia` tidak diubah. Berkas `.env`/`*.env`, `secret.key`, dan database dari folder kerja tidak ikut disalin, dan sisa berkas env lama di `/opt/krevia-panel` dihapus (berkas env juga tidak ikut ke salinan rollback `/opt/krevia-panel.prev`): konfigurasi server hanya di `/etc/krevia/krevia.env`. Jika panel baru tidak naik, kode lama dikembalikan otomatis. `update.sh` juga memigrasikan instalasi lama secara idempoten: panel pindah dari TCP loopback (yang bisa dijangkau semua tenant dan memercayai `X-Forwarded-For` dari siapa pun) ke unix socket `/run/krevia/panel.sock`, listener webhook loopback dipasang, dan drop-in sshd `20-krevia-hosting.conf` (grup `kp-noshell`: tanpa tunnel/port forwarding untuk akun tanpa shell) diterapkan. Untuk menerapkan perubahan konfigurasi sistem dari installer (jarang), jalankan ulang `install.sh` dengan opsi yang sama.

Langkah migrasi idempoten tambahan di `update.sh` (aman dijalankan berulang): (1) pool PHP-FPM Roundcube `krevia-system` dijalankan sebagai user sistem `kp-webmail` (bukan `www-data`, yang dipakai nginx dan bisa menjangkau socket panel serta docroot tenant; nginx tetap bisa menjangkau socket FPM-nya), file Roundcube (config, temp, log, sqlite) diserahkan ke `kp-webmail` oleh `/usr/local/sbin/krevia-webmail-perms` (juga dipanggil setelah setiap `dpkg`); (2) peta Postfix `/etc/postfix/krevia/*` dan file `.db` menjadi `0640 root:postfix` (direktori `0750`) agar tenant tidak bisa mendaftar semua mailbox; (3) unit `kp-app-*`/`kp-redis-*` lama yang menunjuk `/etc/krevia/apps|redis` dipindah ke `/etc/krevia-run/` dan unit yang gagal dijalankan ulang; (4) semua vhost nginx dirender ulang dengan kode baru (`server/src/cli/rerender-vhosts.ts`, root ACME `/var/lib/krevia-acme`); (5) `KP_PANEL_PORT` (port HTTPS publik, dipakai tautan di email) selalu ditulis `install.sh` dan, untuk instalasi lama, diambil dari vhost nginx panel; (6) versi PHP bawaan (`default_php`) diselaraskan dengan versi yang benar-benar terpasang saat panel start.

## 8. Cadangan

Yang perlu dicadangkan di luar server:

- `/var/lib/krevia/` (database panel `krevia.db`, `secret.key`/kunci, lampiran tiket, bukti pembayaran, kunci DNSSEC tidak termasuk).
- `/etc/krevia/` (termasuk `krevia.env` yang berisi `KP_SECRET` dan, bila menu NicholAI Tools dipakai, `KREVIA_SSO_SECRET`; tanpa `KP_SECRET` sesi dan data terenkripsi tidak bisa dibaca).
- `/var/cache/bind/` dan `/etc/bind/krevia/` (zona DNS dan kunci DNSSEC).
- `/etc/dovecot/krevia/`, `/etc/postfix/krevia/`, `/var/lib/rspamd/dkim/` (data email dan kunci DKIM).
- `/var/backups/krevia/` (arsip akun dari modul Backup; idealnya di disk terpisah).

Modul Backup di panel mencadangkan akun pelanggan (berkas, database, email). Cadangan konfigurasi panel di atas tetap tanggung jawab administrator server.

## 9. Fitur dan syarat sistem

| Fitur | Syarat |
|---|---|
| Kirim email ke luar | port 25 keluar terbuka, PTR, SPF/DKIM/DMARC; tanpa itu email sering ditolak |
| Terima email | A record `mail.<domain>`/MX ke server, port 25 masuk terbuka |
| Sertifikat SSL gratis | DNS domain mengarah ke server, port 80 terbuka |
| Quota disk akun | filesystem `/home` ext4/XFS dengan opsi `usrquota`/`uquota` (installer mengaktifkan bila ada di `/etc/fstab`). Tanpa quota, batas disk dihitung panel dengan `du` |
| Aplikasi 1-klik (WordPress dll.) | akses keluar HTTPS ke wordpress.org, github.com, packagist.org, dll. |
| DNSSEC | jam server sinkron (systemd-timesyncd) dan DS dipasang di registrar |
| Aplikasi Node/Python/Ruby pelanggan | build-essential dan akses keluar ke npm/PyPI |
| Akses database dari luar | buka 3306/5432 manual di ufw (lihat bagian 6) |
| Backup jarak jauh | akses keluar SSH/HTTPS ke tujuan SFTP/S3 |

## 10. Pemecahan masalah

| Gejala | Periksa |
|---|---|
| Installer berhenti | pesan `INSTALL FAILED in step "..."`, lalu `/var/log/krevia-install.log`. Perbaiki penyebabnya dan jalankan ulang `install.sh` (aman) |
| Panel tidak terbuka | `systemctl status krevia-panel`, `journalctl -u krevia-panel -n 100`, `tail -n 100 /var/log/krevia/panel.log` |
| 502 Bad Gateway di port 2087 | panel mati: `systemctl restart krevia-panel`; cek `curl --unix-socket /run/krevia/panel.sock http://localhost/api/auth/meta` |
| nginx menolak konfigurasi | `nginx -t`; berkas panel ada di `/etc/nginx/conf.d/10-krevia-panel.conf`, vhost pelanggan di `/etc/nginx/sites-enabled/kp-*.conf` |
| Email tidak terkirim | `postqueue -p`, `tail /var/log/mail.log`, uji port 25 keluar: `nc -vz smtp.gmail.com 25` |
| Webmail (`/webmail/`) error 500 | `tail /var/log/nginx/error.log`; Roundcube 1.6.11 butuh patch untuk PHP 8.5, dijalankan installer: `/usr/local/sbin/krevia-roundcube-patch` |
| Login IMAP gagal | `doveadm auth test user@domain`, `doveconf -n`, `journalctl -u dovecot` |
| DNS tidak menjawab | `dig @127.0.0.1 domain SOA`, `named-checkconf`, `journalctl -u named` |
| Lupa kata sandi admin | buat ulang lewat menu "Lupa kata sandi" (butuh email berfungsi) atau, bila database kosong, lihat bagian 3 poin 4 |
| Layanan tidak aktif | `systemctl --failed`, lalu `journalctl -u <layanan> -n 50` |
| Terkunci ufw | dari konsol penyedia VPS: `ufw disable`, perbaiki aturan, `ufw enable` |
| Quota tidak aktif | `quotaon -p /`, `findmnt -T /home`; pastikan baris `/home` (atau `/`) di `/etc/fstab` memuat `usrquota` |

Setelah perbaikan manual pada konfigurasi layanan, jalankan `POST /api/admin/email/rebuild` (atau restart panel) agar berkas yang dikelola panel dirender ulang.
