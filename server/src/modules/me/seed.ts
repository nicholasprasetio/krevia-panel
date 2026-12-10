/** Demo data for the personal area: notifications, sessions, API tokens, login history, activity. */
import { get, insert, run, scalar } from '../../core/db.ts';
import type { SeedContext } from '../../core/modules.ts';
import { addDays, addHours, randomToken, sha256, sqlDate } from '../../core/util.ts';

const UA = {
  chromeWin: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36',
  safariIphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1',
  firefoxLinux: 'Mozilla/5.0 (X11; Linux x86_64; rv:141.0) Gecko/20100101 Firefox/141.0',
  chromeAndroid: 'Mozilla/5.0 (Linux; Android 15; SM-A556E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Mobile Safari/537.36',
  edgeWin: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36 Edg/139.0.0.0',
};

const ago = (hours: number) => sqlDate(addHours(new Date(), -hours));

function tableRow(sql: string, ...p: any[]) {
  return get(sql, ...p);
}

export async function seedMe(ctx: SeedContext) {
  const demo = ctx.customers[0];
  if (!demo) return;
  const demoAccount = ctx.accounts[0];

  // ---- notifications for the demo customer ------------------------------------------------
  if (!Number(scalar('SELECT COUNT(*) FROM notifications WHERE user_id = ?', demo.id))) {
    const items: [number, string, string, string, string | null, boolean][] = [
      [2, 'success', 'Sertifikat SSL aktif', 'Sertifikat Let\'s Encrypt untuk krevia-demo.id berhasil diterbitkan dan berlaku sampai 90 hari ke depan.', '/hosting/ssl', false],
      [5, 'warning', 'Penggunaan disk 82%', `Akun ${demoAccount?.username ?? 'kreviademo'} memakai 82% kuota disk. Hapus berkas lama atau tingkatkan paket sebelum penuh.`, '/hosting', false],
      [20, 'info', 'Login baru terdeteksi', 'Akun Anda masuk dari Chrome di Windows (IP 198.51.100.18, Jakarta).', '/account/security', false],
      [30, 'info', 'Pemeliharaan terjadwal', 'Server akan dipelihara Minggu 02.00–03.00 WIB. Situs web tetap berjalan, email mungkin tertunda beberapa menit.', null, true],
      [52, 'success', 'Pembayaran diterima', 'Pembayaran invoice INV-2026-0142 sebesar Rp 450.000 telah kami terima. Terima kasih!', '/billing', true],
      [74, 'warning', 'Invoice segera jatuh tempo', 'Invoice INV-2026-0155 jatuh tempo dalam 5 hari. Lakukan pembayaran agar layanan tidak ditangguhkan.', '/billing', true],
      [120, 'success', 'Backup harian selesai', 'Backup otomatis akun Anda selesai (1,2 GB). Anda dapat memulihkannya kapan saja.', '/hosting/backups', true],
      [168, 'danger', 'Percobaan login gagal berulang', '3 kali percobaan login gagal dari IP 198.51.100.9 sebelum akhirnya berhasil. Jika bukan Anda, segera ganti kata sandi.', '/account/security', true],
      [240, 'info', 'Selamat datang di Krevia Panel', 'Akun hosting Anda sudah siap. Mulai dengan menambahkan domain, membuat email, atau memasang WordPress.', '/hosting', true],
    ];
    for (const [h, level, title, body, link, read] of items) {
      insert('notifications', { user_id: demo.id, level, title, body, link, read_at: read ? ago(h - 1) : null, created_at: ago(h) });
    }
  }
  for (const u of [ctx.superAdmin, ctx.admins[0]].filter(Boolean)) {
    if (Number(scalar('SELECT COUNT(*) FROM notifications WHERE user_id = ?', u.id))) continue;
    insert('notifications', { user_id: u.id, level: 'warning', title: 'Pembaruan keamanan tersedia', body: '12 paket sistem memiliki pembaruan keamanan. Jalankan pembaruan dari menu Server.', link: '/admin/server', read_at: null, created_at: ago(6) });
    insert('notifications', { user_id: u.id, level: 'info', title: 'Tiket baru dari pelanggan', body: 'Pelanggan "demo" membuka tiket: Email tidak bisa terkirim ke Gmail.', link: '/admin/support', read_at: null, created_at: ago(14) });
    insert('notifications', { user_id: u.id, level: 'success', title: 'Backup server selesai', body: 'Backup malam selesai tanpa error (43 akun).', link: '/admin/backups', read_at: ago(30), created_at: ago(31) });
  }

  // ---- e-mail preferences: demo has muted system/announcement e-mails ----------------------
  run(
    `INSERT OR IGNORE INTO me_notification_prefs (user_id, category, email) VALUES (?, 'system', 0)`,
    demo.id,
  );

  // ---- extra sessions (other devices) for demo + super admin ------------------------------
  const extraSessions: [number, string, string, number, number][] = [
    [demo.id, '198.51.100.18', UA.chromeWin, 3, 1],
    [demo.id, '198.51.100.77', UA.chromeAndroid, 26, 20],
    [demo.id, '198.51.100.4', UA.safariIphone, 90, 70],
    [ctx.superAdmin.id, '203.0.113.5', UA.firefoxLinux, 8, 2],
    [ctx.superAdmin.id, '203.0.113.6', UA.edgeWin, 50, 30],
  ];
  for (const [userId, ip, ua, createdH, seenH] of extraSessions) {
    if (tableRow('SELECT 1 FROM sessions WHERE user_id = ? AND ip = ? AND user_agent = ?', userId, ip, ua)) continue;
    insert('sessions', {
      id: sha256(`seed-${userId}-${ip}-${randomToken(8)}`),
      user_id: userId,
      mfa_pending: 0,
      ip,
      user_agent: ua,
      created_at: ago(createdH),
      last_seen_at: ago(seenH),
      expires_at: sqlDate(addDays(new Date(), 7)),
    });
  }

  // ---- API tokens (the secrets are random and intentionally unknown) ----------------------
  if (!Number(scalar('SELECT COUNT(*) FROM api_tokens WHERE user_id = ?', demo.id))) {
    const mk = (name: string, readOnly: boolean, ips: string[], accountId: number | null, expires: string | null, lastUsedH: number | null) => {
      const token = `kp_${randomToken(32)}`;
      insert('api_tokens', {
        user_id: demo.id,
        name,
        token_hash: sha256(token),
        token_prefix: token.slice(0, 11),
        account_id: accountId,
        read_only: readOnly,
        ip_allowlist: ips,
        last_used_at: lastUsedH === null ? null : ago(lastUsedH),
        expires_at: expires,
        created_at: ago(24 * 20),
      });
    };
    mk('Deploy GitHub Actions', false, ['140.82.112.0/20', '185.199.108.0/22'], demoAccount?.id ?? null, sqlDate(addDays(new Date(), 90)), 5);
    mk('Monitoring Uptime', true, ['203.0.113.0/24'], null, null, 1);
    mk('Skrip backup lama', false, [], null, sqlDate(addDays(new Date(), -10)), 24 * 40);
  }

  // ---- login history ---------------------------------------------------------------------
  if (!Number(scalar('SELECT COUNT(*) FROM login_attempts WHERE user_id = ?', demo.id))) {
    const rows: [number, string, number, string, string][] = [
      [1, '198.51.100.18', 1, 'ok', UA.chromeWin],
      [26, '198.51.100.77', 1, 'ok', UA.chromeAndroid],
      [49, '198.51.100.18', 1, 'ok', UA.chromeWin],
      [74, '198.51.100.4', 1, 'ok', UA.safariIphone],
      [169, '198.51.100.9', 1, 'ok', UA.firefoxLinux],
      [169.1, '198.51.100.9', 0, 'bad_password', UA.firefoxLinux],
      [169.2, '198.51.100.9', 0, 'bad_password', UA.firefoxLinux],
      [169.3, '198.51.100.9', 0, 'bad_password', UA.firefoxLinux],
      [240, '198.51.100.18', 1, 'ok', UA.chromeWin],
    ];
    for (const [h, ip, success, reason, ua] of rows) {
      insert('login_attempts', { username: demo.username, user_id: demo.id, ip, success, reason, user_agent: ua, created_at: ago(h) });
    }
  }

  // ---- activity log (what the demo customer did) ------------------------------------------
  if (!Number(scalar(`SELECT COUNT(*) FROM audit_log WHERE user_id = ? AND action LIKE 'me.%'`, demo.id))) {
    const acts: [number, string, string, object][] = [
      [3, 'me.preferences', demo.username, { theme: 'dark' }],
      [48, 'me.token.create', 'Deploy GitHub Actions', { read_only: false, ips: 2 }],
      [60, 'me.profile.update', demo.username, { fields: ['phone', 'company'] }],
      [200, 'me.notification_prefs', demo.username, { system: false }],
      [480, 'me.password.change', demo.username, { signed_out_sessions: 1 }],
    ];
    for (const [h, action, target, details] of acts) {
      insert('audit_log', { user_id: demo.id, username: demo.username, action, target, details, ip: '198.51.100.18', created_at: ago(h) });
    }
  }
}
