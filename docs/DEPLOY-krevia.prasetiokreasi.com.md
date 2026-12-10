# Runbook deploy: krevia.prasetiokreasi.com

Urutan memasang Krevia Panel di VPS Dewacloud sampai live, dengan nama host `krevia.prasetiokreasi.com`.
Detail teknis tiap langkah ada di [INSTALL.md](INSTALL.md); checklist lengkap ada di [STATUS.md bagian 7](STATUS.md).

| Item | Nilai |
|---|---|
| Nama host server | `krevia.prasetiokreasi.com` |
| Panel (admin, reseller, pelanggan) | `https://krevia.prasetiokreasi.com:2087/` |
| Webmail | `https://krevia.prasetiokreasi.com/webmail/` |
| Server email (IMAP/SMTP pelanggan) | `krevia.prasetiokreasi.com` |
| Nameserver pelanggan (opsional, fase I) | `ns1.prasetiokreasi.com`, `ns2.prasetiokreasi.com` |

**Prinsip:** domain induk `prasetiokreasi.com` (situs dan email perusahaan) tidak dipindah ke VPS. Yang diarahkan ke VPS
hanya subdomain `krevia` (dan nanti `ns1`/`ns2`). Jangan ubah MX atau nameserver `prasetiokreasi.com`.

Kolom **Siapa**: **Anda** = dikerjakan Anda sendiri (dashboard, registrar, kunci SSH); **Claude** = bisa saya kerjakan lewat SSH
setelah fase C selesai.

---

## Fase A. Siapkan VPS (Anda, bisa mulai sekarang)

1. Buat Elastic VPS **Ubuntu 26.04 LTS bersih** (installer menolak rilis lain). Spesifikasi: 4 vCPU, 4 GB RAM, disk SSD 80 GB
   (minimum 2 vCPU / 2 GB / 30 GB).
2. Pasang **1 IPv4 publik** (di dashboard Jelastic/Dewacloud biasanya opsi "Public IP" pada node). Catat IP-nya: di bawah
   ditulis `IP_VPS`.
3. Kirim satu tiket ke support Dewacloud:
   - Apakah Elastic VPS berupa kontainer atau VM penuh (KVM)? Kalau ada pilihan VM, pilih VM (quota disk dan fitur kernel
     lebih lengkap).
   - Minta **port 25 keluar dibuka**.
   - Minta **reverse DNS (PTR)** `IP_VPS` -> `krevia.prasetiokreasi.com`.
   - Pastikan port masuk ini tidak diblokir di firewall Dewacloud: 22, 25, 53 (tcp+udp), 80, 110, 143, 443, 465, 587, 993,
     995, 2087, 21 dan 30000-30100.
4. Buat **snapshot** VPS kosong, sebagai titik kembali.

## Fase B. DNS (Anda, bisa mulai sekarang)

Di penyedia DNS yang sekarang melayani `prasetiokreasi.com` (registrar atau Cloudflare, dsb.):

| Tipe | Nama | Nilai | Catatan |
|---|---|---|---|
| A | `krevia` | `IP_VPS` | wajib; kalau di Cloudflare, set **DNS only** (awan abu-abu), bukan proxied |
| AAAA | `krevia` | IPv6 VPS | hanya bila VPS punya IPv6 |

Cek dari PowerShell (setelah beberapa menit sampai beberapa jam):

```powershell
Resolve-DnsName krevia.prasetiokreasi.com -Type A
```

Hasilnya harus `IP_VPS`. Sertifikat SSL (fase G) gagal kalau record ini belum benar.

## Fase C. Akses SSH (Anda)

1. Buat kunci `krevia_vps`, nyalakan ssh-agent, tempel kunci publik ke Dewacloud (langkah lengkap sudah saya kirim di chat
   sebelumnya).
2. Login pertama Anda lakukan sendiri dan cocokkan sidik jari host, lalu `exit`.
3. Kirim `IP_VPS` ke saya. Saya buat alias `krevia-vps` di `~/.ssh/config`.

Kunci privat dan password tidak pernah dikirim lewat chat.

## Fase D. Kirim kode ke VPS (Claude, setelah kode siap)

Syarat: batch perbaikan yang sedang berjalan selesai, lolos suite + KreviaTest, dan Anda menyetujui commit.

```bash
# di VPS
apt-get update && apt-get install -y git
git clone -b main https://github.com/nicholasprasetio/krevia-panel.git /root/krevia-panel
```

Kode diambil dari repo publik di GitHub. Folder kerja `/root/krevia-panel` bukan folder pemasangan (`/opt/krevia-panel`).
Cadangan tanpa GitHub: `git bundle create krevia.bundle main`, salin ke VPS dengan `scp`, lalu `git clone -b main /root/krevia.bundle /root/krevia-panel`.

## Fase E. Instalasi (Claude)

```bash
cd /root/krevia-panel
sudo bash deploy/install.sh --hostname krevia.prasetiokreasi.com --admin-email <email-admin>
```

- Lama: sekitar 15-30 menit. Log: `/var/log/krevia-install.log`. Kalau berhenti, perbaiki penyebabnya dan jalankan ulang
  (aman).
- Installer mengatur hostname, memasang semua layanan, firewall ufw, super admin pertama (kata sandi di
  `/root/krevia-initial-admin.txt`), dan mengisi nameserver `ns1/ns2.prasetiokreasi.com` di pengaturan.
- Periksa sesudahnya:

```bash
systemctl status krevia-panel --no-pager
grep -c KP_DEMO /etc/krevia/krevia.env   # harus 0
sudo bash deploy/smoke-test.sh           # harus semua lulus
```

Kalau Dewacloud ternyata kontainer, beberapa langkah (quota, AppArmor, hidepid) bisa memberi peringatan. Saya laporkan
mana yang berpengaruh sebelum lanjut.

## Fase F. Login pertama (Anda)

1. Buka `https://krevia.prasetiokreasi.com:2087/`. Peringatan sertifikat self-signed itu normal sampai fase G.
2. Login dengan kredensial di `/root/krevia-initial-admin.txt` (tampilkan sendiri lewat SSH: `cat /root/krevia-initial-admin.txt`).
3. Ganti kata sandi, aktifkan **2FA** (Akun > Keamanan), buat **super admin cadangan**.
4. Hapus berkas kredensial: `shred -u /root/krevia-initial-admin.txt`.

## Fase G. SSL panel dan email (Anda di panel, Claude memeriksa)

1. Menu SSL > pengaturan: `panel_hostname` dan `mail_hostname` = `krevia.prasetiokreasi.com`.
2. Terbitkan sertifikat layanan **panel** dan **mail** (Let's Encrypt, butuh port 80 terbuka dan record A fase B).
3. Isi URL panel di Pengaturan (dipakai tautan reset kata sandi).
4. Cek: buka ulang `https://krevia.prasetiokreasi.com:2087/`, harus tanpa peringatan; webmail juga.

## Fase H. Email keluar (Claude)

```bash
nc -vz smtp.gmail.com 25          # harus "succeeded"; kalau timeout, port 25 masih diblokir Dewacloud
dig -x IP_VPS +short              # harus krevia.prasetiokreasi.com.
```

Lalu buat mailbox uji, kirim ke Gmail dan Outlook, dan periksa header: SPF, DKIM, DMARC harus `pass`. Tanpa port 25 dan
PTR, email pelanggan ke luar akan ditolak atau masuk spam.

## Fase I. Nameserver untuk pelanggan (Anda, opsional)

Hanya perlu kalau pelanggan akan mengarahkan **nameserver** domainnya ke server ini. Tanpa ini, pelanggan cukup membuat
record A ke `IP_VPS` di DNS mereka sendiri.

1. Di DNS `prasetiokreasi.com`: A `ns1` -> `IP_VPS`, A `ns2` -> `IP_VPS`.
2. Di registrar `prasetiokreasi.com`: daftarkan **child nameserver / glue** `ns1.prasetiokreasi.com` dan
   `ns2.prasetiokreasi.com` -> `IP_VPS`.
3. Catatan: sebagian registrar menolak dua nameserver dengan IP yang sama. Kalau ditolak, perlu IP kedua atau server DNS
   sekunder (bisa ditambah nanti).
4. Cek: `dig @IP_VPS prasetiokreasi.com NS` dan zona domain uji pelanggan menjawab.

## Fase J. Pengamanan dan cadangan (Anda + Claude)

1. Batasi port 22 dan 2087 ke IP kantor bila memungkinkan; matikan login SSH dengan password.
2. Siapkan tujuan cadangan di luar server (SFTP atau S3), jalankan **satu cadangan dan satu pemulihan** sebelum menerima
   pelanggan (jalur ini belum diuji di KreviaTest).
3. Cadangkan juga `/etc/krevia/` dan `/var/lib/krevia/` ke luar server. Tanpa `krevia.env`, data terenkripsi tidak bisa
   dibaca.
4. Jadwalkan snapshot VPS rutin di Dewacloud.
5. Pasang versi PHP yang akan dijual (Software > Versi PHP).

## Fase K. Uji akhir lalu live (Anda + Claude)

1. Buat paket hosting, satu reseller, dan satu pelanggan percobaan dengan domain uji.
2. Uji: situs PHP, WordPress 1-klik, SSL otomatis, email kirim/terima, FTP, database, cadangan akun.
3. Hapus akun uji.
4. Snapshot VPS dalam keadaan bersih dan siap.
5. Buka untuk pelanggan. Sebelum pendaftaran publik: uji penetrasi independen dan prosedur penanganan penyalahgunaan
   (STATUS.md bagian 7 poin 14).

## Update rilis berikutnya

```bash
# laptop: push perubahan ke GitHub
git push origin main
# VPS
cd /root/krevia-panel && git pull origin main
sudo bash deploy/update.sh
```

`update.sh` mencadangkan database dulu dan mengembalikan kode lama otomatis kalau panel baru gagal naik.
Pemecahan masalah: [INSTALL.md bagian 10](INSTALL.md).
