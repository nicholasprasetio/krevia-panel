/**
 * Admin dashboard: GET /api/admin/dashboard (super admin = whole server, reseller = own accounts).
 * Counts of optional modules (email, databases, ssl, ftp) are only included when their tables exist.
 */
import { statfsSync } from 'node:fs';
import os from 'node:os';
import type { FastifyInstance } from 'fastify';
import { accountScope, isStaff, requireUser } from '../../core/auth.ts';
import { all, json, scalar } from '../../core/db.ts';
import { httpError } from '../../core/http.ts';
import { getSetting, type ServerSettings } from '../../core/settings.ts';
import { sys } from '../../core/system.ts';
import type { SessionUser } from '../../core/types.ts';
import { sqlDate } from '../../core/util.ts';
import { config } from '../../config.ts';
import { m, tableExists, tr } from './common.ts';
import { auditScope } from './logs.ts';
import { jobScope } from './jobs.ts';

const MAX_ACCOUNTS_SCANNED = 20_000;

interface Alert {
  key: string;
  level: 'info' | 'warning' | 'danger';
  title: string;
  detail: string;
  count: number;
  link: string;
  items: { id: number | string; label: string; extra?: string }[];
}

type DashAccount = {
  id: number;
  username: string;
  primary_domain: string;
  status: string;
  suspend_reason: string | null;
  package_id: number | null;
  overrides: string | null;
  disk_used_mb: number;
  bandwidth_used_mb: number;
};

/** disk_mb / bandwidth_mb exactly like core accountLimits (package value, per-account override wins; 0 = unlimited),
 *  but with the packages loaded once instead of one query per account. */
function quotaOf(a: DashAccount, packages: Map<number, { disk_mb: number; bandwidth_mb: number }>) {
  const pkg = a.package_id ? packages.get(a.package_id) : undefined;
  const o = json<Record<string, unknown>>(a.overrides, {});
  const val = (k: 'disk_mb' | 'bandwidth_mb') => (o[k] !== null && o[k] !== undefined ? Number(o[k]) || 0 : Number(pkg?.[k] ?? 0));
  return { disk_mb: val('disk_mb'), bandwidth_mb: val('bandwidth_mb') };
}

const pct = (used: number, quota: number) => (quota > 0 ? Math.round((used / quota) * 100) : null);

function optionalCount(table: string, scope: { where: string; params: number[] }): number | null {
  if (!tableExists(table)) return null;
  return Number(scalar(`SELECT COUNT(*) FROM ${table} t JOIN accounts a ON a.id = t.account_id WHERE ${scope.where}`, ...scope.params));
}

function systemSummary() {
  const total = os.totalmem();
  const free = os.freemem();
  let disk: { path: string; total_gb: number; used_gb: number; pct: number } | null = null;
  try {
    const st = statfsSync(config.dataDir);
    const t = st.blocks * st.bsize;
    const f = st.bavail * st.bsize;
    disk = { path: sys.isLinux ? config.dataDir : 'data', total_gb: +(t / 1e9).toFixed(1), used_gb: +((t - f) / 1e9).toFixed(1), pct: t ? Math.round(((t - f) / t) * 100) : 0 };
  } catch {
    /* statfs not available */
  }
  const server = getSetting<ServerSettings>('server');
  return {
    hostname: server.hostname,
    ip_address: server.ip_address,
    mode: config.mode,
    version: config.version,
    node: process.version,
    os: `${os.type()} ${os.release()}`,
    uptime_seconds: Math.round(os.uptime()),
    cpus: os.cpus().length,
    load: os.loadavg().map((n) => +n.toFixed(2)),
    memory: { total_mb: Math.round(total / 1048576), used_mb: Math.round((total - free) / 1048576), pct: Math.round(((total - free) / total) * 100) },
    disk,
    timezone: server.timezone,
  };
}

export function buildDashboard(req: Parameters<typeof tr>[0], user: SessionUser) {
  const scope = accountScope(user, 'a');
  const isSuper = user.role === 'super_admin';
  const now = sqlDate();
  const dayAgo = sqlDate(new Date(Date.now() - 86400_000));

  const statusRows = all<{ status: string; n: number }>(`SELECT a.status, COUNT(*) n FROM accounts a WHERE ${scope.where} GROUP BY a.status`, ...scope.params);
  const accounts = { total: 0, active: 0, suspended: 0, provisioning: 0, error: 0 };
  for (const r of statusRows) {
    accounts.total += r.n;
    if (r.status in accounts) (accounts as any)[r.status] = r.n;
  }

  const rows = all<DashAccount>(
    `SELECT a.id, a.username, a.primary_domain, a.status, a.suspend_reason, a.package_id, a.overrides, a.disk_used_mb, a.bandwidth_used_mb
       FROM accounts a WHERE ${scope.where} ORDER BY a.id LIMIT ${MAX_ACCOUNTS_SCANNED}`,
    ...scope.params,
  );
  const packages = new Map(all<{ id: number; disk_mb: number; bandwidth_mb: number }>('SELECT id, disk_mb, bandwidth_mb FROM packages').map((p) => [p.id, p]));
  let diskUsed = 0;
  let diskQuota = 0;
  let bwUsed = 0;
  let bwQuota = 0;
  let unlimitedDisk = 0;
  const near: { account: DashAccount; pct: number; what: 'disk' | 'bandwidth' }[] = [];
  for (const a of rows) {
    const lim = quotaOf(a, packages);
    diskUsed += a.disk_used_mb;
    bwUsed += a.bandwidth_used_mb;
    if (lim.disk_mb > 0) diskQuota += lim.disk_mb;
    else unlimitedDisk++;
    if (lim.bandwidth_mb > 0) bwQuota += lim.bandwidth_mb;
    const d = pct(a.disk_used_mb, lim.disk_mb);
    const b = pct(a.bandwidth_used_mb, lim.bandwidth_mb);
    if (d !== null && d >= 90) near.push({ account: a, pct: d, what: 'disk' });
    if (b !== null && b >= 90) near.push({ account: a, pct: b, what: 'bandwidth' });
  }
  near.sort((x, y) => y.pct - x.pct);

  const domainsTotal = Number(scalar(`SELECT COUNT(*) FROM domains d JOIN accounts a ON a.id = d.account_id WHERE ${scope.where}`, ...scope.params));
  const counts = {
    accounts,
    domains: domainsTotal,
    customers: Number(isSuper ? scalar("SELECT COUNT(*) FROM users WHERE role = 'customer'") : scalar("SELECT COUNT(*) FROM users WHERE role = 'customer' AND parent_id = ?", user.id)),
    resellers: isSuper ? Number(scalar("SELECT COUNT(*) FROM users WHERE role = 'admin'")) : null,
    packages: Number(isSuper ? scalar('SELECT COUNT(*) FROM packages') : scalar('SELECT COUNT(*) FROM packages WHERE owner_id IS NULL OR owner_id = ?', user.id)),
    email_accounts: optionalCount('email_mailboxes', scope),
    databases: optionalCount('db_databases', scope),
    ftp_accounts: optionalCount('files_ftp_accounts', scope),
    ssl_certificates: optionalCount('ssl_certs', scope),
  };

  const recentAccounts = all(
    `SELECT a.id, a.username, a.primary_domain, a.status, a.created_at, u.username AS owner_username, u.name AS owner_name, p.name AS package_name
       FROM accounts a LEFT JOIN users u ON u.id = a.owner_id LEFT JOIN packages p ON p.id = a.package_id
      WHERE ${scope.where} ORDER BY a.id DESC LIMIT 8`,
    ...scope.params,
  );

  const aScope = auditScope(user);
  // Sign-ins/outs (auth.*) stay in the audit log but would drown the dashboard feed.
  const recentActivity = all<Record<string, any>>(
    `SELECT l.id, l.username, l.account_id, a.username AS account_username, l.action, l.target, l.ip, l.created_at
       FROM audit_log l LEFT JOIN accounts a ON a.id = l.account_id WHERE (${aScope.where}) AND l.action NOT LIKE 'auth.%' ORDER BY l.id DESC LIMIT 8`,
    ...aScope.params,
  );

  const since = sqlDate(new Date(Date.now() - 29 * 86400_000)).slice(0, 10);
  const perDay = new Map(all<{ d: string; n: number }>(`SELECT date(a.created_at) d, COUNT(*) n FROM accounts a WHERE ${scope.where} AND date(a.created_at) >= ? GROUP BY d`, ...scope.params, since).map((r) => [r.d, r.n]));
  const newAccounts30d: { date: string; count: number }[] = [];
  for (let i = 29; i >= 0; i--) {
    const day = new Date(Date.now() - i * 86400_000).toISOString().slice(0, 10);
    newAccounts30d.push({ date: day, count: perDay.get(day) ?? 0 });
  }

  const byPackage = all(`SELECT COALESCE(p.name, '-') AS package, COUNT(*) AS count FROM accounts a LEFT JOIN packages p ON p.id = a.package_id WHERE ${scope.where} GROUP BY a.package_id ORDER BY count DESC LIMIT 12`, ...scope.params);

  // ---- alerts
  const alerts: Alert[] = [];
  const accLink = (id: number) => `/admin/accounts/${id}`;
  const suspended = rows.filter((a) => a.status === 'suspended');
  if (suspended.length) {
    alerts.push({
      key: 'suspended_accounts',
      level: 'warning',
      title: tr(req, m(`${suspended.length} akun sedang ditangguhkan`, `${suspended.length} account(s) suspended`)),
      detail: tr(req, m('Periksa apakah penangguhan masih diperlukan.', 'Check whether the suspension is still needed.')),
      count: suspended.length,
      link: '/admin/accounts?status=suspended',
      items: suspended.slice(0, 5).map((a) => ({ id: a.id, label: `${a.username} (${a.primary_domain})`, extra: a.suspend_reason ?? undefined })),
    });
  }
  const errored = rows.filter((a) => a.status === 'error');
  if (errored.length) {
    alerts.push({
      key: 'account_errors',
      level: 'danger',
      title: tr(req, m(`${errored.length} akun gagal diproses`, `${errored.length} account(s) in error state`)),
      detail: tr(req, m('Pembuatan atau perubahan akun berhenti karena error. Buka akun lalu bangun ulang konfigurasinya.', 'Provisioning stopped with an error. Open the account and rebuild its configuration.')),
      count: errored.length,
      link: '/admin/accounts?status=error',
      items: errored.slice(0, 5).map((a) => ({ id: a.id, label: `${a.username} (${a.primary_domain})` })),
    });
  }
  if (near.length) {
    const over = near.filter((n) => n.pct >= 100).length;
    alerts.push({
      key: 'near_quota',
      level: over ? 'danger' : 'warning',
      title: tr(req, m(`${near.length} akun hampir/melebihi kuota`, `${near.length} account(s) near or over quota`)),
      detail: tr(req, m('Disk atau bandwidth sudah terpakai 90% atau lebih.', 'Disk or bandwidth usage is at 90% or more.')),
      count: near.length,
      link: '/admin/accounts?sort=usage',
      items: near.slice(0, 5).map((n) => ({ id: n.account.id, label: `${n.account.username} · ${n.what === 'disk' ? 'disk' : 'bandwidth'}`, extra: `${n.pct}%` })),
    });
  }
  if (tableExists('ssl_certs')) {
    const soon = sqlDate(new Date(Date.now() + 14 * 86400_000));
    const certScope = isSuper ? { where: '1=1', params: [] as number[] } : { where: `c.account_id IS NOT NULL AND ${scope.where}`, params: scope.params };
    const exp = all<{ id: number; name: string; not_after: string; account_id: number | null }>(
      `SELECT c.id, c.name, c.not_after, c.account_id FROM ssl_certs c LEFT JOIN accounts a ON a.id = c.account_id WHERE ${certScope.where} AND c.not_after < ? ORDER BY c.not_after LIMIT 50`,
      ...certScope.params,
      soon,
    );
    if (exp.length) {
      const expired = exp.filter((c) => c.not_after < now).length;
      alerts.push({
        key: 'ssl_expiring',
        level: expired ? 'danger' : 'warning',
        title: tr(req, m(`${exp.length} sertifikat SSL akan/sudah kedaluwarsa`, `${exp.length} SSL certificate(s) expiring or expired`)),
        detail: tr(req, m('Sertifikat berakhir dalam 14 hari. Perpanjang atau periksa AutoSSL.', 'Certificates end within 14 days. Renew them or check AutoSSL.')),
        count: exp.length,
        link: '/admin/ssl',
        items: exp.slice(0, 5).map((c) => ({ id: c.id, label: c.name, extra: c.not_after.slice(0, 10) })),
      });
    }
  }
  const jScope = jobScope(user);
  const failedJobs = all<{ id: number; type: string; title: string | null; error: string | null }>(`SELECT j.id, j.type, j.title, j.error FROM jobs j WHERE ${jScope.where} AND j.status = 'failed' AND COALESCE(j.finished_at, j.created_at) >= ? ORDER BY j.id DESC LIMIT 50`, ...jScope.params, dayAgo);
  if (failedJobs.length) {
    alerts.push({
      key: 'failed_jobs',
      level: 'danger',
      title: tr(req, m(`${failedJobs.length} tugas latar belakang gagal (24 jam)`, `${failedJobs.length} background job(s) failed (24h)`)),
      detail: tr(req, m('Buka daftar tugas untuk melihat log dan mencoba ulang.', 'Open the job list to read the log and retry.')),
      count: failedJobs.length,
      link: '/admin/jobs?status=failed',
      items: failedJobs.slice(0, 5).map((j) => ({ id: j.id, label: j.title ?? j.type, extra: (j.error ?? '').slice(0, 80) })),
    });
  }
  if (isSuper) {
    const mailFailed = Number(scalar("SELECT COUNT(*) FROM mail_outbox WHERE status = 'failed' AND created_at >= ?", dayAgo));
    if (mailFailed) {
      alerts.push({
        key: 'mail_failed',
        level: 'warning',
        title: tr(req, m(`${mailFailed} email panel gagal terkirim (24 jam)`, `${mailFailed} panel email(s) failed to send (24h)`)),
        detail: tr(req, m('Periksa pengaturan SMTP di Pengaturan > Email.', 'Check the SMTP settings under Settings > Mail.')),
        count: mailFailed,
        link: '/admin/settings/mail?tab=outbox&status=failed',
        items: [],
      });
    }
  }
  const order = { danger: 0, warning: 1, info: 2 } as const;
  alerts.sort((a, b) => order[a.level] - order[b.level]);
  void accLink;

  const jobsPending = all<{ status: string; n: number }>(`SELECT j.status, COUNT(*) n FROM jobs j WHERE ${jScope.where} AND j.status IN ('queued','running') GROUP BY j.status`, ...jScope.params);

  return {
    generated_at: now,
    scope: isSuper ? 'server' : 'reseller',
    counts,
    usage: {
      disk_used_mb: diskUsed,
      disk_quota_mb: diskQuota,
      disk_pct: pct(diskUsed, diskQuota),
      bandwidth_used_mb: bwUsed,
      bandwidth_quota_mb: bwQuota,
      bandwidth_pct: pct(bwUsed, bwQuota),
      accounts_with_unlimited_disk: unlimitedDisk,
      truncated: rows.length >= MAX_ACCOUNTS_SCANNED,
    },
    recent_accounts: recentAccounts,
    recent_activity: recentActivity,
    new_accounts_30d: newAccounts30d,
    accounts_by_package: byPackage,
    jobs: { queued: jobsPending.find((r) => r.status === 'queued')?.n ?? 0, running: jobsPending.find((r) => r.status === 'running')?.n ?? 0, failed_24h: failedJobs.length },
    alerts,
    system: isSuper ? systemSummary() : null,
  };
}

export function registerDashboard(app: FastifyInstance) {
  app.get('/admin/dashboard', async (req) => {
    const user = requireUser(req);
    if (!isStaff(user)) throw httpError.forbidden();
    return buildDashboard(req, user);
  });
}

export { json };
