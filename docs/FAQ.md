# Tanya Jawab (FAQ) Krevia Panel

Jawaban singkat untuk pertanyaan umum pelanggan dan staf. Panduan langkah lengkap ada di [PANDUAN.md](PANDUAN.md), instalasi di [INSTALL.md](INSTALL.md).

## Umum

**1. Apa itu Krevia Panel (K-Panel)?**
Panel kontrol hosting web gratis dan sumber terbuka dengan fungsi setara cPanel (pelanggan), WHM (admin dan reseller), dan AdminBolt. Biaya lisensinya Rp 0.

**2. Apa bedanya Super Admin, Admin/Reseller, dan Pelanggan?**
Super Admin mengelola seluruh server dan panel. Admin/Reseller mengelola pelanggannya sendiri dalam batas (plafon) dan izin (ACL) yang diberikan Super Admin. Pelanggan mengelola akun hosting miliknya. Detail di README.

**3. Sistem operasi apa yang didukung untuk produksi?**
Ubuntu 26.04 LTS yang bersih. Rilis lain tidak didukung (installer meminta opsi `--force`, dengan risiko Anda sendiri).

**4. Bisakah saya mencoba tanpa server Linux?**
Bisa. Jalankan `npm install` lalu `npm run dev` di Windows atau Linux (data contoh dibuat otomatis bila `data/krevia.db` belum ada), lalu buka `http://localhost:5173`. Panel berjalan dalam mode simulasi: perubahan tidak menyentuh sistem komputer Anda, dan antarmuka menampilkan label kuning "Mode Simulasi" di bilah atas. Akun demo tampil di halaman login (bagian "Akun demo"; satu klik langsung masuk). Bila memakai `npm start` (setelah `npm run build`), jalankan `npm run seed` dulu untuk mengisi data contoh; `npm start` sendiri tidak mengisinya. Perhatian: `npm run seed` menghapus database panel di folder data.

**5. Apakah aman menyalakan mode demo di server nyata?**
Tidak. Pada mode demo, panel membagikan daftar akun demo beserta kata sandinya kepada siapa pun yang membuka halaman login. Di server produksi (`KP_MODE=linux`) mode demo mati secara bawaan; jangan menyalakannya (`KP_DEMO=1`) dan jangan menjalankan `npm run seed` di sana.

## Login dan keamanan

**6. Saya lupa kata sandi. Bagaimana?**
Pakai tautan "Lupa kata sandi?" di halaman login, isi alamat email akun Anda, lalu buka tautan yang dikirim (berlaku 1 jam). Ini membutuhkan email sistem panel berfungsi, dan tautannya hanya tampil bila Super Admin tidak mematikannya di Pengaturan > Kebijakan Keamanan. Bila tidak bisa, minta staf hosting mengatur ulang kata sandi Anda. Untuk admin pertama pada database kosong, lihat INSTALL.md bagian 3.

**7. Bagaimana mengaktifkan 2FA, dan bagaimana bila ponsel hilang?**
Buka Akun saya > Keamanan > Kata sandi & 2FA, pindai kode QR dengan aplikasi autentikator, dan simpan 10 kode pemulihan. Bila ponsel hilang, gunakan salah satu kode pemulihan (tiap kode sekali pakai). Tanpa itu, staf hosting perlu membantu. Bila kebijakan keamanan server mewajibkan 2FA untuk staf, staf tidak bisa mematikannya.

**8. Mengapa browser memperingatkan sertifikat panel tidak aman?**
Setelah instalasi, panel memakai sertifikat self-signed sementara. Super Admin perlu menerbitkan sertifikat asli di menu Keamanan > Sertifikat Layanan setelah DNS hostname panel mengarah ke server.

## Domain, DNS, dan SSL

**9. Domain saya sudah ditambahkan tetapi belum bisa dibuka. Mengapa?**
Domain harus diarahkan ke server hosting: ubah nameserver di registrar ke nameserver penyedia, atau buat record A ke IP server. Penyebaran DNS bisa memakan waktu hingga beberapa jam.

**10. Bagaimana memasang SSL gratis?**
Buka Keamanan > SSL/TLS di panel hosting dan jalankan AutoSSL untuk domain Anda. Syaratnya, DNS domain sudah mengarah ke server dan port 80 terbuka. Setelah itu aktifkan Paksa HTTPS di menu Domain.

**11. Penerbitan SSL gagal. Apa yang diperiksa?**
Pastikan DNS (A record, termasuk `www`) sudah mengarah ke server ini, tidak ada pengalihan yang menghalangi `/.well-known/acme-challenge/`, dan domain tidak di balik proxy lain. Coba lagi setelah DNS menyebar. Lihat Keamanan > SSL/TLS > Riwayat SSL untuk pesan galat.

## Email

**12. Email saya tidak terkirim atau masuk spam. Apa penyebabnya?**
Periksa Email > Keandalan Email (DKIM, SPF, DMARC) dan tekan Perbaiki bila ada yang kurang. Di sisi server, port 25 keluar harus terbuka (sering diblokir penyedia VPS) dan reverse DNS (PTR) harus benar. Pakai Email > Lacak Pengiriman untuk melihat status.

**13. Bagaimana mengatur email di ponsel atau Outlook?**
Buka Email > Akun Email, lalu di menu baris akun pilih "Hubungkan perangkat". Panel menampilkan host, port, dan keamanan IMAP/POP3/SMTP, dan menyediakan unduhan konfigurasi otomatis: Thunderbird (autoconfig XML), Outlook (autodiscover), dan iPhone/Mac (berkas `.mobileconfig`). Nama pengguna adalah alamat email lengkap.

## File, database, dan aplikasi

**14. Di folder mana saya menaruh file situs?**
Situs utama di `public_html`. Domain tambahan dan subdomain memakai folder dokumen sendiri yang ditampilkan di menu Domain.

**15. Mengapa nama database saya diawali nama pengguna?**
Panel menambahkan awalan `<username>_` agar nama unik di server bersama. Pakai nama lengkap itu pada konfigurasi aplikasi.

**16. Bagaimana memasang WordPress?**
Software > Pemasang Aplikasi > WordPress, pilih domain dan folder, isi judul dan akun admin. Database dibuat otomatis dan pemasangan berjalan di latar belakang; hasilnya muncul di Aplikasi Terpasang. Server perlu akses keluar HTTPS ke wordpress.org. Untuk mengelola plugin, tema, login admin sekali klik, dan staging, paket hosting Anda harus menyertakan fitur "Manajer WordPress".

**17. Unggahan saya ditolak karena terlalu besar.**
Naikkan `upload_max_filesize` dan `post_max_size` di Software > Pengaturan PHP (dalam batas paket). Batas Nginx global diatur Super Admin di Server > Pengaturan Nginx.

## Cadangan, paket, dan tagihan

**18. Apakah cadangan otomatis dibuat?**
Hanya bila Super Admin mengaktifkan jadwal di Cadangan > Jadwal Cadangan. Anda juga bisa membuat cadangan sendiri di File > Cadangan dan sebaiknya mengunduh salinan penting.

**19. Apa yang tidak tercakup modul Cadangan?**
Modul Cadangan menyimpan akun pelanggan (berkas, database, email, DNS). Konfigurasi panel dan server (`/var/lib/krevia`, `/etc/krevia`, data DNS/email server) harus dicadangkan administrator server secara terpisah.

**20. Mengapa ada fitur yang tidak muncul di menu saya?**
Ada tiga kemungkinan: paket hosting Anda tidak menyertakannya, hak akses (ACL) peran Anda tidak mengizinkan, atau peran Anda memang tidak memilikinya (misalnya Branding hanya untuk Super Admin).

**21. Akun saya ditangguhkan. Apa yang harus dilakukan?**
Lihat alasan di pesan penangguhan atau tiket/email dari penyedia. Bila karena tunggakan, bayar invoice di Tagihan lalu unggah bukti; akun diaktifkan kembali setelah staf menandai invoice lunas. Penangguhan bisa dibatalkan, berbeda dengan terminasi.

**22. Apa bedanya suspend dan terminate?**
Suspend menonaktifkan sementara dan datanya tetap ada, bisa diaktifkan lagi. Terminate menghapus akun dan datanya secara permanen (butuh mengetik username untuk konfirmasi), jadi buat cadangan dulu.

## Untuk staf

**23. Kenapa reseller tidak bisa membuat akun baru?**
Biasanya plafonnya habis: jumlah akun, atau total disk/bandwidth (kecuali *overselling* aktif). Super Admin dapat menaikkan plafon di Pengguna > Reseller > detail reseller.

**24. Tugas pembuatan akun atau instalasi tampak macet. Di mana cek?**
Log & Audit > Tugas Latar Belakang (detail dan log, ulangi atau batalkan) dan, khusus Super Admin, Log & Audit > Log Perintah untuk perintah sistem yang dijalankan panel. Di server: `journalctl -u krevia-panel -n 100`.

**25. Apa status kematangan panel ini?**
Lihat [STATUS.md](STATUS.md) untuk fitur yang selesai, batasan, dan hal yang belum diuji di server nyata.

**26. Bagaimana cara masuk ke admin WordPress tanpa kata sandi, dan apa itu staging?**
Di Software > Aplikasi Terpasang, buka detail instalasi WordPress lalu tekan tombol masuk. Panel membuat tautan masuk yang hanya berlaku sekitar 60 detik dan sekali pakai. Staging membuat salinan situs (berkas dan database) ke subdomain baru untuk bereksperimen; salinan ini memakai jatah subdomain dan database paket, dan belum ada tombol untuk mendorong hasilnya kembali ke situs utama.

**27. Bisakah reseller membuat paket sendiri atau mengganti branding?**
Paket: bisa, bila Super Admin memberi izin `packages.manage`; reseller mengelola paket miliknya sendiri dan hanya bisa melihat paket global. Batas CPU, memori, proses, inode, dan laju email tidak boleh tak terbatas atau melewati "Batas atas reseller" yang ditetapkan Super Admin. Branding: tidak, hanya Super Admin yang bisa mengubah branding panel.
