/** Admin: security advisor — a checklist with severity, links to the screen that fixes it and one-click fixes. */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../../config.ts';
import { audit } from '../../core/audit.ts';
import { requireRole } from '../../core/auth.ts';
import { get, run, scalar } from '../../core/db.ts';
import { httpError, parse } from '../../core/http.ts';
import { getSetting, patchSetting, type SecuritySettings } from '../../core/settings.ts';
import { sys } from '../../core/system.ts';
import { bruteforceSettings, malwareSettings, modsecSettings, sshSettings } from './catalog.ts';
import { applyFail2banConfig, ensureJails, fail2banInstalled } from './fail2ban.ts';
import { enableFirewallWithBaseline, firewallStatus, ufwInstalled } from './firewall.ts';
import { clamInstalled } from './malware.ts';
import { renderSshdConf, SSHD_DROPIN } from './sshd.ts';
import { sqlDate } from '../../core/util.ts';

type Severity = 'critical' | 'high' | 'medium' | 'low' | 'info';
type Status = 'ok' | 'warn' | 'fail' | 'info';
interface Msg {
  id: string;
  en: string;
}
export interface AdvisorCheck {
  key: string;
  severity: Severity;
  status: Status;
  title: Msg;
  detail: Msg;
  link: string | null;
  fix: { key: string; label: Msg } | null;
}

const WEIGHT: Record<Severity, number> = { critical: 25, high: 15, medium: 8, low: 4, info: 0 };

/** The slow probes (apt simulation, find over all homes) are cached so the advisor page stays fast. */
const PROBE_TTL = 15 * 60_000;
const probeCache = new Map<string, { at: number; value: Promise<unknown> }>();
function cached<T>(key: string, fresh: boolean, fn: () => Promise<T>): Promise<T> {
  const hit = probeCache.get(key);
  if (!fresh && hit && Date.now() - hit.at < PROBE_TTL) return hit.value as Promise<T>;
  const value = fn().catch((e) => {
    probeCache.delete(key);
    throw e;
  });
  probeCache.set(key, { at: Date.now(), value });
  return value;
}

async function pendingUpdates(): Promise<{ total: number; security: number }> {
  const res = await sys.exec('apt-get', ['-s', '-o', 'Debug::NoLocking=1', 'upgrade'], {
    allowFail: true,
    timeoutMs: 60_000,
    simulate: () => ({ stdout: 'Inst openssl [3.5.0-1ubuntu2] (3.5.0-1ubuntu3 Ubuntu:26.04/resolute-security [amd64])\nInst libc6 [2.42-0ubuntu3] (2.42-0ubuntu4 Ubuntu:26.04/resolute-updates [amd64])\n' }),
  });
  const lines = res.stdout.split('\n').filter((l) => l.startsWith('Inst '));
  return { total: lines.length, security: lines.filter((l) => /-security/.test(l)).length };
}

async function worldWritable(): Promise<string[]> {
  const res = await sys.exec('find', [config.homeBase, '-xdev', '-maxdepth', '8', '-type', 'f', '-perm', '-0002', '-not', '-path', '*/mail/*', '-not', '-path', '*/tmp/*', '-print'], {
    allowFail: true,
    timeoutMs: 90_000,
    simulate: () => ({ stdout: '' }),
  });
  return res.stdout.split('\n').filter(Boolean).slice(0, 50);
}

export async function runChecks(opts: { refresh?: boolean } = {}): Promise<AdvisorCheck[]> {
  const out: AdvisorCheck[] = [];
  // start the slow probes right away (in parallel with the quick checks)
  const updP = cached('updates', !!opts.refresh, pendingUpdates);
  const wwP = cached('world_writable', !!opts.refresh, worldWritable);
  const ssh = sshSettings();
  const sec = getSetting<SecuritySettings>('security');
  const add = (c: AdvisorCheck) => out.push(c);

  // --- SSH
  add(
    ssh.permit_root_login === 'yes'
      ? { key: 'ssh_root', severity: 'critical', status: 'fail', title: { id: 'Login root SSH dengan kata sandi', en: 'Root SSH login with a password' }, detail: { id: 'Siapa pun dapat mencoba menebak kata sandi root lewat SSH. Ubah ke "prohibit-password" (hanya kunci SSH).', en: 'Anyone can try to guess the root password over SSH. Switch to "prohibit-password" (SSH keys only).' }, link: '/admin/security/ssh', fix: { key: 'ssh_root_prohibit', label: { id: 'Hanya izinkan root dengan kunci SSH', en: 'Allow root with SSH keys only' } } }
      : { key: 'ssh_root', severity: 'critical', status: 'ok', title: { id: 'Login root SSH dengan kata sandi', en: 'Root SSH login with a password' }, detail: { id: `PermitRootLogin = ${ssh.permit_root_login}.`, en: `PermitRootLogin = ${ssh.permit_root_login}.` }, link: null, fix: null },
  );
  add(
    ssh.password_authentication
      ? { key: 'ssh_password', severity: 'high', status: 'warn', title: { id: 'Login SSH dengan kata sandi', en: 'SSH password login' }, detail: { id: 'Login SSH memakai kata sandi masih aktif. Daftarkan kunci SSH lalu matikan login kata sandi.', en: 'SSH password login is still on. Register an SSH key, then turn password login off.' }, link: '/admin/security/ssh', fix: null }
      : { key: 'ssh_password', severity: 'high', status: 'ok', title: { id: 'Login SSH dengan kata sandi', en: 'SSH password login' }, detail: { id: 'Login SSH hanya dengan kunci.', en: 'SSH login is key-only.' }, link: null, fix: null },
  );
  add({
    key: 'ssh_port', severity: 'low', status: ssh.port === 22 ? 'info' : 'ok',
    title: { id: 'Port SSH', en: 'SSH port' },
    detail: ssh.port === 22 ? { id: 'SSH memakai port 22 (bawaan). Memindahkan port mengurangi kebisingan serangan otomatis.', en: 'SSH uses port 22 (default). Moving it reduces automated attack noise.' } : { id: `SSH memakai port ${ssh.port}.`, en: `SSH uses port ${ssh.port}.` },
    link: ssh.port === 22 ? '/admin/security/ssh' : null, fix: null,
  });

  // --- firewall
  const ufw = await ufwInstalled();
  const fw = ufw ? await firewallStatus() : null;
  add(
    !ufw
      ? { key: 'firewall', severity: 'high', status: 'fail', title: { id: 'Firewall (UFW)', en: 'Firewall (UFW)' }, detail: { id: 'UFW belum terpasang. Jalankan: apt install ufw', en: 'UFW is not installed. Run: apt install ufw' }, link: '/admin/security/firewall', fix: null }
      : fw?.enabled
        ? { key: 'firewall', severity: 'high', status: 'ok', title: { id: 'Firewall (UFW)', en: 'Firewall (UFW)' }, detail: { id: 'Firewall aktif.', en: 'The firewall is active.' }, link: null, fix: null }
        : { key: 'firewall', severity: 'high', status: 'fail', title: { id: 'Firewall (UFW)', en: 'Firewall (UFW)' }, detail: { id: 'Firewall belum aktif sehingga semua port server terbuka. Fix akan membuka SSH, web, dan panel lebih dulu lalu mengaktifkan firewall.', en: 'The firewall is off so every server port is exposed. The fix opens SSH, web and the panel first, then enables the firewall.' }, link: '/admin/security/firewall', fix: { key: 'firewall_enable', label: { id: 'Aktifkan firewall dengan aturan dasar', en: 'Enable the firewall with baseline rules' } } },
  );

  // --- fail2ban
  const f2b = await fail2banInstalled();
  const sshJail = f2b ? (ensureJails(), get<{ enabled: number }>("SELECT enabled FROM sec_f2b_jails WHERE name = 'sshd'")) : null;
  add(
    !f2b
      ? { key: 'fail2ban', severity: 'high', status: 'fail', title: { id: 'Fail2ban', en: 'Fail2ban' }, detail: { id: 'Fail2ban belum terpasang. Jalankan: apt install fail2ban', en: 'Fail2ban is not installed. Run: apt install fail2ban' }, link: '/admin/security/fail2ban', fix: null }
      : !sshJail?.enabled
        ? { key: 'fail2ban', severity: 'high', status: 'warn', title: { id: 'Fail2ban', en: 'Fail2ban' }, detail: { id: 'Jail "sshd" belum aktif sehingga serangan tebak kata sandi SSH tidak diblokir.', en: 'The "sshd" jail is off so SSH password-guessing attacks are not blocked.' }, link: '/admin/security/fail2ban', fix: { key: 'fail2ban_sshd', label: { id: 'Aktifkan jail sshd', en: 'Enable the sshd jail' } } }
        : { key: 'fail2ban', severity: 'high', status: 'ok', title: { id: 'Fail2ban', en: 'Fail2ban' }, detail: { id: 'Fail2ban aktif dan melindungi SSH.', en: 'Fail2ban is active and protecting SSH.' }, link: null, fix: null },
  );

  // --- panel
  const bf = bruteforceSettings();
  add(
    bf.enabled
      ? { key: 'panel_bruteforce', severity: 'medium', status: 'ok', title: { id: 'Proteksi brute-force panel', en: 'Panel brute-force protection' }, detail: { id: `IP diblokir ${bf.block_minutes} menit setelah ${bf.ip_max_failures} login gagal.`, en: `IPs are blocked for ${bf.block_minutes} minutes after ${bf.ip_max_failures} failed logins.` }, link: null, fix: null }
      : { key: 'panel_bruteforce', severity: 'medium', status: 'fail', title: { id: 'Proteksi brute-force panel', en: 'Panel brute-force protection' }, detail: { id: 'Pemblokiran IP otomatis di login panel dimatikan.', en: 'Automatic IP blocking on the panel login is off.' }, link: '/admin/security/panel', fix: { key: 'panel_bruteforce_on', label: { id: 'Aktifkan proteksi brute-force', en: 'Enable brute-force protection' } } },
  );
  const tls = !!(config.tlsCert && config.tlsKey) || config.trustProxy;
  add(
    tls || sys.isSim
      ? { key: 'panel_tls', severity: 'critical', status: tls ? 'ok' : 'info', title: { id: 'HTTPS untuk panel', en: 'HTTPS for the panel' }, detail: tls ? { id: 'Panel dilayani lewat HTTPS.', en: 'The panel is served over HTTPS.' } : { id: 'Mode simulasi: HTTPS tidak diperiksa.', en: 'Simulation mode: HTTPS is not checked.' }, link: null, fix: null }
      : { key: 'panel_tls', severity: 'critical', status: 'fail', title: { id: 'HTTPS untuk panel', en: 'HTTPS for the panel' }, detail: { id: 'Panel dapat diakses tanpa HTTPS sehingga kata sandi bisa disadap. Pasang sertifikat (KP_TLS_CERT/KP_TLS_KEY) atau reverse proxy HTTPS.', en: 'The panel is reachable without HTTPS so passwords can be intercepted. Install a certificate (KP_TLS_CERT/KP_TLS_KEY) or an HTTPS reverse proxy.' }, link: '/admin/ssl', fix: null },
  );
  const staffNo2fa = Number(scalar("SELECT COUNT(*) FROM users WHERE role IN ('super_admin','admin') AND status = 'active' AND totp_enabled = 0") ?? 0);
  add(
    staffNo2fa === 0
      ? { key: 'staff_2fa', severity: 'medium', status: 'ok', title: { id: '2FA untuk staf', en: '2FA for staff' }, detail: { id: 'Semua admin dan reseller memakai 2FA.', en: 'All admins and resellers use 2FA.' }, link: null, fix: null }
      : { key: 'staff_2fa', severity: 'medium', status: 'warn', title: { id: '2FA untuk staf', en: '2FA for staff' }, detail: { id: `${staffNo2fa} admin/reseller belum mengaktifkan 2FA.`, en: `${staffNo2fa} admins/resellers have not enabled 2FA.` }, link: '/admin/settings/security', fix: null },
  );
  add(
    sec.admin_ip_allowlist.length
      ? { key: 'admin_allowlist', severity: 'low', status: 'ok', title: { id: 'Batasi IP admin', en: 'Restrict admin IPs' }, detail: { id: `${sec.admin_ip_allowlist.length} IP/CIDR diizinkan mengakses area admin.`, en: `${sec.admin_ip_allowlist.length} IPs/CIDRs may access the admin area.` }, link: null, fix: null }
      : { key: 'admin_allowlist', severity: 'low', status: 'info', title: { id: 'Batasi IP admin', en: 'Restrict admin IPs' }, detail: { id: 'Area admin dapat diakses dari IP mana pun. Pertimbangkan daftar IP yang diizinkan.', en: 'The admin area is reachable from any IP. Consider an IP allow-list.' }, link: '/admin/settings/security', fix: null },
  );

  // --- system
  const upd = await updP;
  add(
    upd.security > 0
      ? { key: 'updates', severity: 'high', status: 'fail', title: { id: 'Pembaruan sistem', en: 'System updates' }, detail: { id: `${upd.security} pembaruan keamanan dan ${upd.total - upd.security} pembaruan lain menunggu dipasang.`, en: `${upd.security} security updates and ${upd.total - upd.security} other updates are waiting.` }, link: '/admin/server/updates', fix: null }
      : upd.total > 0
        ? { key: 'updates', severity: 'high', status: 'warn', title: { id: 'Pembaruan sistem', en: 'System updates' }, detail: { id: `${upd.total} pembaruan paket menunggu dipasang.`, en: `${upd.total} package updates are waiting.` }, link: '/admin/server/updates', fix: null }
        : { key: 'updates', severity: 'high', status: 'ok', title: { id: 'Pembaruan sistem', en: 'System updates' }, detail: { id: 'Sistem sudah yang terbaru.', en: 'The system is up to date.' }, link: null, fix: null },
  );
  const ww = await wwP;
  add(
    ww.length
      ? { key: 'world_writable', severity: 'medium', status: 'warn', title: { id: 'File yang bisa ditulis siapa saja', en: 'World-writable files' }, detail: { id: `${ww.length}${ww.length >= 50 ? '+' : ''} file di folder home dapat diubah oleh pengguna mana pun (contoh: ${ww[0]}).`, en: `${ww.length}${ww.length >= 50 ? '+' : ''} files in home folders can be modified by any user (e.g. ${ww[0]}).` }, link: null, fix: null }
      : { key: 'world_writable', severity: 'medium', status: 'ok', title: { id: 'File yang bisa ditulis siapa saja', en: 'World-writable files' }, detail: { id: 'Tidak ada file world-writable di folder home.', en: 'No world-writable files in home folders.' }, link: null, fix: null },
  );

  // --- web / malware
  const ms = modsecSettings();
  add({
    key: 'modsecurity', severity: 'low', status: ms.enabled ? 'ok' : 'info', title: { id: 'Firewall aplikasi web (ModSecurity)', en: 'Web application firewall (ModSecurity)' },
    detail: ms.enabled ? { id: `ModSecurity aktif (mode ${ms.mode}${ms.crs ? ', OWASP CRS' : ''}).`, en: `ModSecurity is on (${ms.mode} mode${ms.crs ? ', OWASP CRS' : ''}).` } : { id: 'ModSecurity belum diaktifkan. Pelanggan tidak dapat memakainya.', en: 'ModSecurity is not enabled. Customers cannot use it.' },
    link: ms.enabled ? null : '/admin/security/modsecurity', fix: null,
  });
  const clam = await clamInstalled();
  const mal = malwareSettings();
  const threats = Number(scalar("SELECT COUNT(*) FROM sec_threats WHERE status = 'found'") ?? 0);
  const last = get<{ finished_at: string }>("SELECT finished_at FROM sec_scans WHERE status = 'done' ORDER BY id DESC LIMIT 1");
  const lastAge = last ? Date.now() - Date.parse(last.finished_at.replace(' ', 'T') + 'Z') : Infinity;
  add(
    threats > 0
      ? { key: 'malware', severity: 'high', status: 'fail', title: { id: 'Malware', en: 'Malware' }, detail: { id: `${threats} file berbahaya belum ditangani.`, en: `${threats} malicious files are not handled yet.` }, link: '/admin/security/malware', fix: null }
      : !clam
        ? { key: 'malware', severity: 'medium', status: 'warn', title: { id: 'Pemindai malware', en: 'Malware scanner' }, detail: { id: 'ClamAV belum terpasang. Jalankan: apt install clamav clamav-freshclam', en: 'ClamAV is not installed. Run: apt install clamav clamav-freshclam' }, link: '/admin/security/malware', fix: null }
        : lastAge > 8 * 86400_000 && mal.schedule === 'off'
          ? { key: 'malware', severity: 'medium', status: 'warn', title: { id: 'Pemindai malware', en: 'Malware scanner' }, detail: { id: 'Belum ada pemindaian dalam 7 hari dan jadwal otomatis mati.', en: 'No scan in the last 7 days and the schedule is off.' }, link: '/admin/security/malware', fix: { key: 'malware_schedule', label: { id: 'Jadwalkan pemindaian mingguan', en: 'Schedule a weekly scan' } } }
          : { key: 'malware', severity: 'medium', status: 'ok', title: { id: 'Pemindai malware', en: 'Malware scanner' }, detail: { id: 'Tidak ada ancaman terbuka.', en: 'No open threats.' }, link: null, fix: null },
  );
  return out;
}

export function scoreOf(checks: AdvisorCheck[]) {
  const scored = checks.filter((c) => c.status !== 'info');
  const total = scored.reduce((s, c) => s + WEIGHT[c.severity], 0);
  const earned = scored.reduce((s, c) => s + (c.status === 'ok' ? WEIGHT[c.severity] : c.status === 'warn' ? WEIGHT[c.severity] / 2 : 0), 0);
  const score = total ? Math.round((earned / total) * 100) : 100;
  return { score, grade: score >= 90 ? 'A' : score >= 75 ? 'B' : score >= 60 ? 'C' : score >= 40 ? 'D' : 'E' };
}

export function registerAdvisorRoutes(app: FastifyInstance) {
  const A = '/admin/security/advisor';

  app.get(A, async (req) => {
    requireRole(req, 'super_admin');
    const q = parse(z.object({ refresh: z.enum(['0', '1', 'true', 'false']).optional() }).passthrough(), req.query ?? {}, req);
    const checks = await runChecks({ refresh: q.refresh === '1' || q.refresh === 'true' });
    const counts = { fail: 0, warn: 0, ok: 0, info: 0 };
    for (const c of checks) counts[c.status]++;
    return { ...scoreOf(checks), counts, checks, generated_at: sqlDate() };
  });

  app.post(`${A}/fix`, async (req) => {
    const user = requireRole(req, 'super_admin');
    const body = parse(z.object({ fix: z.string().min(1).max(40) }), req.body, req);
    switch (body.fix) {
      case 'ssh_root_prohibit': {
        const prev = sshSettings();
        const next = { ...prev, permit_root_login: 'prohibit-password' as const };
        const old = await sys.readFile(SSHD_DROPIN);
        await sys.writeFile(SSHD_DROPIN, renderSshdConf(next), { mode: 0o644, mkdir: true });
        const test = await sys.exec('sshd', ['-t'], { allowFail: true, simulate: () => ({ stdout: '' }) });
        if (test.code !== 0) {
          if (old === null) await sys.remove(SSHD_DROPIN).catch(() => undefined);
          else await sys.writeFile(SSHD_DROPIN, old, { mode: 0o644 });
          throw httpError.badRequest({ id: 'Konfigurasi SSH ditolak, perubahan dibatalkan.', en: 'The SSH configuration was rejected; the change was rolled back.' });
        }
        try {
          await sys.service('ssh', 'reload');
        } catch (e) {
          if (old === null) await sys.remove(SSHD_DROPIN).catch(() => undefined);
          else await sys.writeFile(SSHD_DROPIN, old, { mode: 0o644 });
          throw e;
        }
        patchSetting('security_ssh', next);
        break;
      }
      case 'firewall_enable':
        if (!(await ufwInstalled())) throw httpError.conflict({ id: 'UFW belum terpasang.', en: 'UFW is not installed.' });
        await enableFirewallWithBaseline(user.id);
        break;
      case 'fail2ban_sshd':
        if (!(await fail2banInstalled())) throw httpError.conflict({ id: 'Fail2ban belum terpasang.', en: 'Fail2ban is not installed.' });
        ensureJails();
        {
          const was = get<{ enabled: number }>("SELECT enabled FROM sec_f2b_jails WHERE name = 'sshd'")?.enabled ?? 0;
          run("UPDATE sec_f2b_jails SET enabled = 1, updated_at = datetime('now') WHERE name = 'sshd'");
          try {
            await applyFail2banConfig();
          } catch (e) {
            run("UPDATE sec_f2b_jails SET enabled = ? WHERE name = 'sshd'", was);
            throw e;
          }
        }
        break;
      case 'panel_bruteforce_on':
        patchSetting('security_bruteforce', { enabled: true });
        break;
      case 'malware_schedule':
        patchSetting('security_malware', { schedule: 'weekly' });
        break;
      default:
        throw httpError.badRequest({ id: 'Perbaikan tidak dikenal.', en: 'Unknown fix.' });
    }
    audit(req, 'security.advisor.fix', { target: body.fix });
    const checks = await runChecks();
    return { ok: true, ...scoreOf(checks), checks };
  });
}

