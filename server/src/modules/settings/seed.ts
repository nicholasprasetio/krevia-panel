/** Realistic Indonesian demo data: activity log, command log, finished jobs, outbox, hooks, notifications. */
import { all, insert, scalar } from '../../core/db.ts';
import type { SeedContext } from '../../core/modules.ts';
import { notify } from '../../core/notify.ts';
import { patchSetting, setSetting } from '../../core/settings.ts';
import { sqlDate } from '../../core/util.ts';

const ago = (minutes: number) => sqlDate(new Date(Date.now() - minutes * 60_000));

export function seedSettings(ctx: SeedContext) {
  const demo = ctx.accounts[0];
  if (!demo) return;
  const owner = demo.owner_id;
  const other = ctx.accounts[1] ?? demo;
  const admin = ctx.superAdmin;
  const rand = ctx.rand;
  const pickOne = <T>(list: T[]): T => list[Math.floor(rand() * list.length)];

  patchSetting('branding', {
    tagline: 'Hosting cepat, aman, dan mudah dipahami',
    support_url: 'https://krevia.id/bantuan',
    support_email: 'support@krevia.id',
    footer_text: '© PT Prasetio Kreasi Digital. Layanan hosting Indonesia.',
  } as any);
  patchSetting('branding', { login_message: 'Selamat datang! Masuk untuk mengelola website, email, dan database Anda.' } as any);
  patchSetting('panel' as any, { panel_url: 'https://panel.krevia.id' });

  // ---- audit log (≈ 60 entries over 30 days)
  const ips = ['198.51.100.74', '198.51.100.160', '198.51.100.127', '198.51.100.140']; // customers (RFC 5737)
  const events: { user: string; uid: number | null; account: number | null; action: string; target: string; details?: object; ip?: string }[] = [
    { user: 'demo', uid: owner, account: demo.id, action: 'auth.login', target: 'demo' },
    { user: 'demo', uid: owner, account: demo.id, action: 'email.account.create', target: 'info@krevia-demo.id', details: { quota_mb: 1024 } },
    { user: 'demo', uid: owner, account: demo.id, action: 'email.account.create', target: 'cs@krevia-demo.id', details: { quota_mb: 512 } },
    { user: 'demo', uid: owner, account: demo.id, action: 'databases.create', target: 'kreviademo_toko' },
    { user: 'demo', uid: owner, account: demo.id, action: 'domains.create', target: 'blog.krevia-demo.id', details: { type: 'subdomain' } },
    { user: 'demo', uid: owner, account: demo.id, action: 'ssl.issue', target: 'krevia-demo.id', details: { provider: 'letsencrypt' } },
    { user: 'demo', uid: owner, account: demo.id, action: 'files.upload', target: 'public_html/logo-baru.png' },
    { user: 'demo', uid: owner, account: demo.id, action: 'apps.install', target: 'WordPress', details: { domain: 'krevia-demo.id' } },
    { user: 'demo', uid: owner, account: demo.id, action: 'php.version', target: 'krevia-demo.id', details: { version: '8.4' } },
    { user: 'demo', uid: owner, account: demo.id, action: 'backups.create', target: 'kreviademo-penuh' },
    { user: 'demo', uid: owner, account: demo.id, action: 'devtools.cron.create', target: 'php artisan schedule:run' },
    { user: 'superadmin', uid: admin.id, account: demo.id, action: 'accounts.update', target: demo.username, details: { changed: ['notes'] } },
    { user: 'superadmin', uid: admin.id, account: other.id, action: 'accounts.package', target: other.username, details: { to: 'Pro' } },
    { user: 'superadmin', uid: admin.id, account: null, action: 'settings.branding.update', target: 'branding', details: { changed: ['tagline', 'footer_text'] } },
    { user: 'superadmin', uid: admin.id, account: null, action: 'settings.security.update', target: 'security', details: { changed: ['login_max_attempts'] } },
    { user: 'superadmin', uid: admin.id, account: null, action: 'auth.login', target: null as any },
    { user: 'superadmin', uid: admin.id, account: null, action: 'server.service.restart', target: 'nginx' },
    { user: 'superadmin', uid: admin.id, account: other.id, action: 'accounts.suspend', target: other.username, details: { reason: 'Tagihan belum dibayar' } },
    { user: 'superadmin', uid: admin.id, account: other.id, action: 'accounts.unsuspend', target: other.username },
    { user: 'superadmin', uid: admin.id, account: null, action: 'users.create', target: 'toko' },
  ];
  for (let i = 0; i < 60; i++) {
    const ev = events[i % events.length];
    insert('audit_log', {
      user_id: ev.uid,
      username: ev.user,
      impersonator_id: null,
      account_id: ev.account,
      action: ev.action,
      target: ev.target,
      details: ev.details ?? {},
      ip: ev.user === 'superadmin' ? '203.0.113.5' : pickOne(ips),
      created_at: ago(Math.floor(i * 11.5 * 60 + rand() * 300)),
    });
  }

  // ---- command log
  const commands: [string, string[], number, string][] = [
    ['nginx', ['-t'], 0, 'nginx: configuration file /etc/nginx/nginx.conf test is successful'],
    ['systemctl', ['reload', 'nginx'], 0, ''],
    ['systemctl', ['reload', 'php8.4-fpm'], 0, ''],
    ['named-checkzone', ['krevia-demo.id', '/etc/bind/krevia/krevia-demo.id.zone'], 0, 'zone krevia-demo.id/IN: loaded serial 2026120801\nOK'],
    ['rndc', ['reload', 'krevia-demo.id'], 0, 'zone reload up-to-date'],
    ['postfix', ['check'], 0, ''],
    ['doveadm', ['reload'], 0, ''],
    ['mysql', ['-e', 'CREATE DATABASE IF NOT EXISTS kreviademo_toko'], 0, ''],
    ['useradd', ['--create-home', demo.username], 0, ''],
    ['setquota', ['-u', demo.username, '10485760', '10485760', '0', '0', '/'], 0, ''],
    ['certbot', ['certonly', '--webroot', '-d', 'krevia-demo.id'], 0, 'Successfully received certificate.'],
    ['nginx', ['-t'], 1, 'nginx: [emerg] unknown directive "fastcgi_passs" in /etc/nginx/sites-enabled/percobaan.conf:12'],
    ['tar', ['-czf', '/var/backups/krevia/kreviademo.tar.gz', demo.home_dir], 0, ''],
    ['ufw', ['allow', '587/tcp'], 0, 'Rule added'],
  ];
  for (let i = 0; i < 28; i++) {
    const [cmd, args, code, out] = commands[i % commands.length];
    insert('system_commands', { account_id: i % 3 === 0 ? demo.id : null, command: cmd, args, exit_code: code, output: out, simulated: 1, duration_ms: Math.floor(20 + rand() * 900), created_at: ago(i * 95 + Math.floor(rand() * 60)) });
  }

  // ---- finished background jobs
  const jobRows: { type: string; title: string; status: string; error?: string; log: string; account: number | null; user: number | null }[] = [
    { type: 'apps.install', title: 'Pasang WordPress di krevia-demo.id', status: 'done', log: 'Mengunduh WordPress 6.8…\nMembuat database…\nMenulis wp-config.php…\nSelesai.', account: demo.id, user: owner },
    { type: 'backups.create', title: 'Backup penuh kreviademo', status: 'done', log: 'Mengarsipkan file…\nMengekspor database…\nBackup selesai (214 MB).', account: demo.id, user: owner },
    { type: 'ssl.issue', title: 'Terbitkan SSL krevia-demo.id', status: 'done', log: 'Memvalidasi domain…\nSertifikat Let\'s Encrypt diterbitkan.', account: demo.id, user: owner },
    { type: 'apps.upgrade', title: 'Perbarui WordPress ke 6.8.1', status: 'failed', error: 'Ruang disk tidak cukup untuk memperbarui (butuh 120 MB).', log: 'Memeriksa ruang disk…\nERROR: Ruang disk tidak cukup untuk memperbarui (butuh 120 MB).', account: other.id, user: ctx.superAdmin.id },
    { type: 'backups.restore', title: 'Pulihkan backup 2026-11-30', status: 'failed', error: 'Berkas backup rusak (checksum tidak cocok).', log: 'Memverifikasi arsip…\nERROR: Berkas backup rusak (checksum tidak cocok).', account: demo.id, user: owner },
    { type: 'php.install', title: 'Pasang PHP 8.5', status: 'done', log: 'apt-get update…\napt-get install php8.5-fpm…\nSelesai.', account: null, user: ctx.superAdmin.id },
    { type: 'backups.create', title: 'Backup terjadwal harian', status: 'done', log: 'Membuat backup untuk 6 akun…\nSelesai.', account: null, user: null },
    { type: 'apps.install', title: 'Pasang Joomla (dibatalkan)', status: 'cancelled', log: 'Dibatalkan oleh admin.', account: other.id, user: ctx.superAdmin.id },
  ];
  const failedJobIds: number[] = [];
  jobRows.forEach((j, i) => {
    const created = ago(60 * (i * 9 + 3));
    const finished = ago(60 * (i * 9 + 3) - 2);
    const id = insert('jobs', {
      type: j.type,
      title: j.title,
      payload: {},
      status: j.status,
      progress: j.status === 'done' ? 100 : j.status === 'failed' ? 40 : 0,
      message: j.error ?? (j.status === 'done' ? 'Selesai' : null),
      log: j.log,
      result: j.status === 'done' ? { ok: true } : null,
      error: j.error ?? null,
      account_id: j.account,
      user_id: j.user,
      run_after: created,
      created_at: created,
      started_at: created,
      finished_at: finished,
    });
    if (j.status === 'failed') failedJobIds.push(id);
  });

  // ---- panel e-mail outbox
  const mails: [string, string, string, string, string | null][] = [
    ['demo@krevia.id', 'Hosting krevia-demo.id sudah aktif', 'Halo Andi, hosting Anda sudah aktif dan siap dipakai.', 'simulated', null],
    ['demo@krevia.id', 'Sertifikat SSL krevia-demo.id berhasil diterbitkan', 'Situs Anda sekarang dapat diakses lewat HTTPS.', 'simulated', null],
    ['sari@krevia.id', 'Reset kata sandi panel', 'Klik tautan berikut untuk membuat kata sandi baru.', 'simulated', null],
    ['admin@krevia.id', 'Tugas gagal: Perbarui WordPress ke 6.8.1', 'Ruang disk tidak cukup untuk memperbarui.', 'simulated', null],
    ['pelanggan@contoh.example', 'Tagihan hosting Desember 2026', 'Tagihan Anda jatuh tempo pada 20 Desember 2026.', 'failed', 'connect ECONNREFUSED 127.0.0.1:587'],
    ['info@toko-maju.example', 'Selamat datang di Krevia Hosting', 'Akun hosting Anda sudah dibuat.', 'sent', null],
  ];
  const failedMailIds: number[] = [];
  mails.forEach(([to, subject, body, status, error], i) => {
    const id = insert('mail_outbox', { to_address: to, subject, body_text: body, body_html: null, status, error, created_at: ago(i * 400 + 20), sent_at: status === 'failed' ? null : ago(i * 400 + 19) });
    if (status === 'failed') failedMailIds.push(id);
  });

  // ---- operation hooks (disabled / sample)
  const h1 = insert('settings_hooks', { name: 'Kirim notifikasi akun baru', event: 'account.created', script_path: '/usr/local/sbin/krevia-hooks/akun-baru.sh', timeout_seconds: 30, enabled: 1, created_by: admin.id, last_run_at: ago(1500), last_status: 'simulated', last_exit_code: 0 });
  const h2 = insert('settings_hooks', { name: 'Bersihkan cache CDN saat akun dihapus', event: 'account.deleting', script_path: '/usr/local/sbin/krevia-hooks/bersihkan-cdn.sh', timeout_seconds: 60, enabled: 0, created_by: admin.id });
  insert('settings_hook_runs', { hook_id: h1, event: 'account.created', status: 'simulated', exit_code: 0, duration_ms: 12, output: '[simulasi] /usr/local/sbin/krevia-hooks/akun-baru.sh dijalankan untuk account.created.', simulated: 1, is_test: 0, context: { account_username: demo.username }, created_at: ago(1500) });
  void h2;

  // ---- notifications
  notify(admin.id, { level: 'warning', title: 'Akun hampir melebihi kuota', body: `${other.username} sudah memakai lebih dari 90% disk.`, link: '/admin/accounts' });
  notify(admin.id, { level: 'danger', title: 'Tugas gagal: Perbarui WordPress ke 6.8.1', body: 'Ruang disk tidak cukup untuk memperbarui (butuh 120 MB).', link: '/admin/jobs?status=failed' });
  notify(admin.id, { level: 'info', title: 'Pembaruan keamanan tersedia', body: '4 paket sistem dapat diperbarui.', link: '/admin/server/updates' });
  notify(owner, { level: 'success', title: 'Backup selesai', body: 'Backup penuh kreviademo (214 MB) berhasil dibuat.', link: `/hosting/${demo.id}/backups` });
  notify(owner, { level: 'info', title: 'Sertifikat SSL terpasang', body: 'krevia-demo.id kini memakai HTTPS.', link: `/hosting/${demo.id}/ssl` });

  // Failures above are history: do not alert about them when the watcher starts.
  void all;
  void scalar;
  setSetting('settings_state', { baselined: true, jobs: failedJobIds, mail: failedMailIds });
}
