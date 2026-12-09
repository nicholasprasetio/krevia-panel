/**
 * Panel health check: GET /api/admin/health (super admin).
 * Every check returns { key, group, status: ok|warn|fail, title, detail, hint? } already localised.
 */
import { statSync, statfsSync } from 'node:fs';
import os from 'node:os';
import type { FastifyInstance } from 'fastify';
import { requireRole } from '../../core/auth.ts';
import { all, get, scalar } from '../../core/db.ts';
import { getSetting, type MailSettings, type SecuritySettings, type ServerSettings } from '../../core/settings.ts';
import { sys } from '../../core/system.ts';
import { sqlDate } from '../../core/util.ts';
import { config } from '../../config.ts';
import { m, tableExists, tr } from './common.ts';
import { panelSettings } from './policy.ts';

type Status = 'ok' | 'warn' | 'fail';
export interface HealthCheck {
  key: string;
  group: 'panel' | 'system' | 'services' | 'security' | 'config';
  status: Status;
  title: string;
  detail: string;
  hint?: string;
}

const SERVICES: { unit: string; label: string }[] = [
  { unit: 'nginx', label: 'Nginx (web server)' },
  { unit: 'mariadb', label: 'MariaDB (database)' },
  { unit: 'postfix', label: 'Postfix (email keluar / outgoing mail)' },
  { unit: 'dovecot', label: 'Dovecot (IMAP/POP3)' },
  { unit: 'named', label: 'BIND (DNS)' }, // Ubuntu 26.04: named.service (bind9.service is only an alias)
];

/** PRAGMA quick_check scans the whole database synchronously: run it at most every 10 minutes. */
let integrity: { at: number; result: string } | null = null;
function quickCheck(): string {
  if (!integrity || Date.now() - integrity.at > 10 * 60_000) integrity = { at: Date.now(), result: String(scalar<string>('PRAGMA quick_check')) };
  return integrity.result;
}

export async function runHealth(req: Parameters<typeof tr>[0]): Promise<{ status: Status; summary: Record<Status, number>; checks: HealthCheck[]; generated_at: string; mode: string }> {
  const checks: HealthCheck[] = [];
  const add = (key: string, group: HealthCheck['group'], status: Status, title: ReturnType<typeof m>, detail: ReturnType<typeof m>, hint?: ReturnType<typeof m>) =>
    checks.push({ key, group, status, title: tr(req, title), detail: tr(req, detail), ...(hint ? { hint: tr(req, hint) } : {}) });
  const now = sqlDate();
  const dayAgo = sqlDate(new Date(Date.now() - 86400_000));

  // ---- database
  try {
    const qc = quickCheck();
    let size = 0;
    try {
      size = statSync(config.dbPath).size;
    } catch {
      /* in-memory or missing */
    }
    if (qc === 'ok') add('database', 'panel', 'ok', m('Database panel', 'Panel database'), m(`Sehat (${(size / 1048576).toFixed(1)} MB).`, `Healthy (${(size / 1048576).toFixed(1)} MB).`));
    else add('database', 'panel', 'fail', m('Database panel', 'Panel database'), m(`Pemeriksaan integritas gagal: ${qc.slice(0, 120)}`, `Integrity check failed: ${qc.slice(0, 120)}`), m('Pulihkan dari backup terbaru.', 'Restore from the latest backup.'));
  } catch (err) {
    add('database', 'panel', 'fail', m('Database panel', 'Panel database'), m(`Tidak dapat dibaca: ${(err as Error).message}`, `Cannot be read: ${(err as Error).message}`));
  }

  // ---- disk space
  try {
    const st = statfsSync(config.dataDir);
    const total = st.blocks * st.bsize;
    const free = st.bavail * st.bsize;
    const freePct = total ? Math.round((free / total) * 100) : 100;
    const status: Status = freePct < 8 ? 'fail' : freePct < 15 ? 'warn' : 'ok';
    add('disk', 'system', status, m('Ruang disk', 'Disk space'), m(`Sisa ${(free / 1e9).toFixed(1)} GB dari ${(total / 1e9).toFixed(1)} GB (${freePct}% kosong).`, `${(free / 1e9).toFixed(1)} GB free of ${(total / 1e9).toFixed(1)} GB (${freePct}% free).`), status === 'ok' ? undefined : m('Hapus backup/log lama atau tambah kapasitas disk.', 'Remove old backups/logs or add disk capacity.'));
  } catch {
    add('disk', 'system', 'warn', m('Ruang disk', 'Disk space'), m('Tidak dapat membaca kapasitas disk.', 'Disk capacity could not be read.'));
  }

  // ---- memory + load
  const memPct = Math.round(((os.totalmem() - os.freemem()) / os.totalmem()) * 100);
  add('memory', 'system', memPct >= 95 ? 'fail' : memPct >= 88 ? 'warn' : 'ok', m('Memori', 'Memory'), m(`${memPct}% terpakai.`, `${memPct}% in use.`), memPct >= 88 ? m('Pertimbangkan menambah RAM atau menurunkan jumlah PHP-FPM worker.', 'Consider adding RAM or lowering the PHP-FPM worker count.') : undefined);
  const cpus = Math.max(1, os.cpus().length);
  const load1 = os.loadavg()[0];
  const loadRatio = load1 / cpus;
  add('load', 'system', loadRatio >= 4 ? 'fail' : loadRatio >= 2 ? 'warn' : 'ok', m('Beban CPU', 'CPU load'), m(`Load rata-rata 1 menit ${load1.toFixed(2)} pada ${cpus} core.`, `1-minute load average ${load1.toFixed(2)} on ${cpus} core(s).`));

  // ---- jobs
  const stuck = Number(scalar("SELECT COUNT(*) FROM jobs WHERE status = 'queued' AND run_after <= ? AND created_at <= ?", now, sqlDate(new Date(Date.now() - 10 * 60_000))));
  const stuckRunning = Number(scalar("SELECT COUNT(*) FROM jobs WHERE status = 'running' AND started_at <= ?", sqlDate(new Date(Date.now() - 60 * 60_000))));
  add('job_queue', 'panel', stuck || stuckRunning ? 'warn' : 'ok', m('Antrean tugas', 'Job queue'), stuck || stuckRunning ? m(`${stuck} tugas menunggu >10 menit, ${stuckRunning} berjalan >1 jam.`, `${stuck} job(s) waiting >10 min, ${stuckRunning} running >1 h.`) : m('Tidak ada tugas yang tertahan.', 'No stuck jobs.'), stuck || stuckRunning ? m('Restart layanan panel jika antrean tidak bergerak.', 'Restart the panel service if the queue does not move.') : undefined);
  const failed24 = Number(scalar("SELECT COUNT(*) FROM jobs WHERE status = 'failed' AND COALESCE(finished_at, created_at) >= ?", dayAgo));
  add('job_failures', 'panel', failed24 >= 10 ? 'fail' : failed24 > 0 ? 'warn' : 'ok', m('Kegagalan tugas (24 jam)', 'Job failures (24h)'), m(`${failed24} tugas gagal.`, `${failed24} job(s) failed.`), failed24 ? m('Buka Tugas Latar Belakang untuk membaca log.', 'Open Background Jobs to read the log.') : undefined);
  const cmdFailed = Number(scalar('SELECT COUNT(*) FROM system_commands WHERE simulated = 0 AND exit_code != 0 AND created_at >= ?', dayAgo));
  add('commands', 'system', cmdFailed >= 20 ? 'fail' : cmdFailed > 0 ? 'warn' : 'ok', m('Perintah sistem (24 jam)', 'System commands (24h)'), m(`${cmdFailed} perintah sungguhan gagal.`, `${cmdFailed} real command(s) failed.`), cmdFailed ? m('Periksa Log Perintah.', 'Check the Command Log.') : undefined);

  // ---- mail transport
  const mail = getSetting<MailSettings>('mail');
  const mailFailed = Number(scalar("SELECT COUNT(*) FROM mail_outbox WHERE status = 'failed' AND created_at >= ?", dayAgo));
  if (mail.transport === 'outbox' && sys.isLinux) {
    add('mail_transport', 'config', 'warn', m('Pengiriman email panel', 'Panel email delivery'), m('Masih memakai "kotak keluar" (tidak benar-benar terkirim). Email reset kata sandi tidak akan sampai.', 'Still using the "outbox" transport (nothing is really sent). Password reset emails will not arrive.'), m('Pilih SMTP atau sendmail di Pengaturan > Email.', 'Choose SMTP or sendmail under Settings > Mail.'));
  } else {
    add('mail_transport', 'config', mailFailed ? 'warn' : 'ok', m('Pengiriman email panel', 'Panel email delivery'), mailFailed ? m(`${mailFailed} email gagal dalam 24 jam terakhir.`, `${mailFailed} email(s) failed in the last 24h.`) : m(`Transport: ${mail.transport}.`, `Transport: ${mail.transport}.`), mailFailed ? m('Kirim email uji coba untuk melihat pesan error.', 'Send a test email to see the error.') : undefined);
  }

  // ---- services
  const unitList = [...SERVICES];
  const php = getSetting<ServerSettings>('server').default_php;
  if (/^\d\.\d$/.test(php)) unitList.push({ unit: `php${php}-fpm`, label: `PHP-FPM ${php}` });
  const results = await Promise.all(
    unitList.map(async (s) => {
      try {
        const r = await sys.service(s.unit, 'is-active', { allowFail: true });
        return { ...s, active: r.code === 0 && r.stdout.trim() === 'active' };
      } catch {
        return { ...s, active: false };
      }
    }),
  );
  for (const r of results) {
    add(`service_${r.unit}`, 'services', r.active ? 'ok' : 'fail', m(r.label, r.label), r.active ? m(sys.isSim ? 'Aktif (simulasi).' : 'Aktif.', sys.isSim ? 'Active (simulated).' : 'Active.') : m('Tidak aktif atau belum terpasang.', 'Inactive or not installed.'), r.active ? undefined : m(`Jalankan: systemctl status ${r.unit}`, `Run: systemctl status ${r.unit}`));
  }

  // ---- certificates of the panel itself
  if (tableExists('ssl_certs')) {
    const cert = get<{ name: string; not_after: string }>("SELECT name, not_after FROM ssl_certs WHERE scope = 'service' AND service = 'panel'");
    if (cert) {
      const days = Math.floor((Date.parse(`${cert.not_after.replace(' ', 'T')}Z`) - Date.now()) / 86400_000);
      add('panel_cert', 'security', days < 0 ? 'fail' : days < 14 ? 'warn' : 'ok', m('Sertifikat SSL panel', 'Panel SSL certificate'), m(days < 0 ? `Kedaluwarsa ${-days} hari lalu.` : `Berlaku ${days} hari lagi (${cert.name}).`, days < 0 ? `Expired ${-days} day(s) ago.` : `Valid for ${days} more day(s) (${cert.name}).`));
    }
  }

  // ---- security policy
  const sec = getSetting<SecuritySettings & { require_2fa_customers?: boolean }>('security');
  const staffNo2fa = Number(scalar("SELECT COUNT(*) FROM users WHERE role != 'customer' AND status = 'active' AND totp_enabled = 0"));
  add('staff_2fa', 'security', staffNo2fa && sys.isLinux ? 'warn' : 'ok', m('2FA untuk admin', '2FA for staff'), staffNo2fa ? m(`${staffNo2fa} admin/reseller belum memakai 2FA${sec.require_2fa_staff ? ' (akan diminta mengaktifkan saat login berikutnya)' : ''}.`, `${staffNo2fa} admin/reseller account(s) without 2FA${sec.require_2fa_staff ? ' (they must enrol on next use)' : ''}.`) : m('Semua admin memakai 2FA.', 'All staff use 2FA.'), staffNo2fa && !sec.require_2fa_staff ? m('Aktifkan "Wajibkan 2FA untuk admin" di Pengaturan > Keamanan.', 'Enable "Require 2FA for staff" under Settings > Security.') : undefined);
  add('ip_allowlist', 'security', 'ok', m('Pembatasan IP admin', 'Admin IP restriction'), sec.admin_ip_allowlist?.length ? m(`Aktif (${sec.admin_ip_allowlist.length} entri).`, `Active (${sec.admin_ip_allowlist.length} entries).`) : m('Tidak aktif — admin dapat masuk dari IP mana pun.', 'Off — staff can sign in from any IP.'));
  const weak = Number(scalar("SELECT COUNT(*) FROM users WHERE status = 'active' AND failed_logins >= 3"));
  if (weak) add('failed_logins', 'security', 'warn', m('Percobaan login gagal', 'Failed sign-ins'), m(`${weak} pengguna memiliki percobaan login gagal berulang.`, `${weak} user(s) have repeated failed sign-ins.`));

  // ---- configuration sanity
  const server = getSetting<ServerSettings>('server');
  if (sys.isLinux) {
    const defaultish = server.hostname === 'server1.krevia.id' || !server.hostname.includes('.');
    add('hostname', 'config', defaultish ? 'warn' : 'ok', m('Hostname server', 'Server hostname'), m(`Hostname: ${server.hostname}`, `Hostname: ${server.hostname}`), defaultish ? m('Atur hostname FQDN yang benar di Server > Hostname.', 'Set a proper FQDN hostname under Server > Hostname.') : undefined);
    const badIp = !server.ip_address || server.ip_address.startsWith('127.');
    add('server_ip', 'config', badIp ? 'fail' : 'ok', m('IP utama server', 'Server main IP'), m(`IP: ${server.ip_address || '-'}`, `IP: ${server.ip_address || '-'}`), badIp ? m('Isi IP publik server agar DNS dan vhost memakai alamat yang benar.', 'Set the public server IP so DNS and vhosts use the right address.') : undefined);
    const panel = panelSettings();
    add('panel_url', 'config', panel.panel_url ? 'ok' : 'warn', m('URL panel', 'Panel URL'), panel.panel_url ? m(panel.panel_url, panel.panel_url) : m('Belum diisi.', 'Not set.'), panel.panel_url ? undefined : m('Isi URL panel di Pengaturan > Umum (dipakai di email).', 'Set the panel URL under Settings > General (used in emails).'));
  }
  const auditRows = Number(scalar('SELECT COUNT(*) FROM audit_log'));
  add('audit_size', 'panel', auditRows > 2_000_000 ? 'warn' : 'ok', m('Ukuran log aktivitas', 'Audit log size'), m(`${auditRows.toLocaleString('id-ID')} baris; retensi ${panelSettings().retention_audit_days || 'tanpa batas'} hari.`, `${auditRows.toLocaleString('en-US')} rows; retention ${panelSettings().retention_audit_days || 'unlimited'} days.`), auditRows > 2_000_000 ? m('Atur retensi di Pengaturan > Umum.', 'Set a retention period under Settings > General.') : undefined);
  void all;

  const summary: Record<Status, number> = { ok: 0, warn: 0, fail: 0 };
  for (const c of checks) summary[c.status]++;
  return { status: summary.fail ? 'fail' : summary.warn ? 'warn' : 'ok', summary, checks, generated_at: now, mode: config.mode };
}

export function registerHealth(app: FastifyInstance) {
  app.get('/admin/health', async (req) => {
    requireRole(req, 'super_admin');
    return runHealth(req);
  });
}
