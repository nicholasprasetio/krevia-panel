/** Admin: panel brute-force protection (login guard, IP allow/deny list, unlock IPs and users). */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { audit, auditSystem } from '../../core/audit.ts';
import { requireRole } from '../../core/auth.ts';
import { all, get, insert, paginate, run, scalar } from '../../core/db.ts';
import { httpError, likeTerm, listQuery, parse } from '../../core/http.ts';
import { registerLoginGuard } from '../../core/loginguard.ts';
import { notifyStaff } from '../../core/notify.ts';
import { getSetting, patchSetting, type SecuritySettings } from '../../core/settings.ts';
import { addHours, sqlDate } from '../../core/util.ts';
import { bruteforceSettings, type BruteforceSettings } from './catalog.ts';
import { ipInAny, oneLine, parseIp, formatIp, zIpEntry } from './util.ts';

interface PanelIp {
  id: number;
  ip: string;
  list: 'allow' | 'deny';
  note: string;
  expires_at: string | null;
  created_by: number | null;
  created_at: string;
}
interface BlockRow {
  id: number;
  ip: string;
  reason: string;
  failures: number;
  usernames: string;
  blocked_at: string;
  expires_at: string;
  released_at: string | null;
}

const minutesAgo = (m: number) => sqlDate(new Date(Date.now() - m * 60_000));
const plusMinutes = (m: number) => sqlDate(new Date(Date.now() + m * 60_000));

function plainIp(ip: string): string {
  const p = parseIp(ip);
  return p ? formatIp(p) : ip;
}

/** Every spelling under which modules/auth may have stored this address in login_attempts (raw req.ip, plain, IPv4-mapped). */
export function ipForms(ip: string): string[] {
  const p = parseIp(ip);
  if (!p) return [ip];
  const plain = formatIp(p);
  const forms = new Set([ip, plain]);
  if (p.v === 4) forms.add(`::ffff:${plain}`);
  return [...forms];
}
const inList = (n: number) => `(${new Array(n).fill('?').join(',')})`;

function activeIpLists(): { allow: string[]; deny: string[] } {
  const rows = all<PanelIp>('SELECT * FROM sec_panel_ips WHERE expires_at IS NULL OR expires_at > ?', sqlDate());
  return { allow: rows.filter((r) => r.list === 'allow').map((r) => r.ip), deny: rows.filter((r) => r.list === 'deny').map((r) => r.ip) };
}

/** Installed once at module load: consulted by modules/auth before every password check. */
registerLoginGuard('security', ({ ip }) => {
  const addr = plainIp(ip);
  const lists = activeIpLists();
  if (ipInAny(addr, lists.deny)) {
    throw httpError.forbidden({ id: 'Alamat IP Anda diblokir dari panel ini. Hubungi administrator.', en: 'Your IP address is blocked from this panel. Please contact the administrator.' });
  }
  if (ipInAny(addr, lists.allow)) return { whitelisted: true };
  const cfg = bruteforceSettings();
  if (!cfg.enabled) return;
  const now = sqlDate();
  const block = get<BlockRow>('SELECT * FROM sec_panel_blocks WHERE ip = ? AND released_at IS NULL AND expires_at > ? ORDER BY id DESC LIMIT 1', addr, now);
  if (block) {
    const minutes = Math.max(1, Math.ceil((Date.parse(block.expires_at.replace(' ', 'T') + 'Z') - Date.now()) / 60_000));
    throw httpError.tooMany({ id: `Terlalu banyak percobaan login gagal. Coba lagi dalam ${minutes} menit.`, en: `Too many failed login attempts. Try again in ${minutes} minutes.` });
  }
  // failures since the window start, ignoring those already punished by an earlier (expired/released) block
  const last = get<{ since: string | null }>('SELECT MAX(COALESCE(released_at, expires_at)) AS since FROM sec_panel_blocks WHERE ip = ?', addr);
  const from = last?.since && last.since > minutesAgo(cfg.window_minutes) ? last.since : minutesAgo(cfg.window_minutes);
  const forms = ipForms(ip);
  const fails = all<{ username: string }>(`SELECT username FROM login_attempts WHERE ip IN ${inList(forms.length)} AND success = 0 AND created_at > ?`, ...forms, from);
  if (fails.length >= cfg.ip_max_failures) {
    const usernames = [...new Set(fails.map((f) => f.username))].slice(0, 10);
    insert('sec_panel_blocks', { ip: addr, reason: 'too_many_failures', failures: fails.length, usernames: JSON.stringify(usernames), expires_at: plusMinutes(cfg.block_minutes) });
    auditSystem('security.panel.auto_block', { target: addr, details: { failures: fails.length, minutes: cfg.block_minutes } });
    if (cfg.notify_staff) {
      try {
        notifyStaff({ level: 'warning', title: 'IP diblokir dari login panel', body: `${addr} diblokir ${cfg.block_minutes} menit setelah ${fails.length} percobaan login gagal.`, link: '/admin/security/panel' });
      } catch {
        /* notifications are best-effort */
      }
    }
    throw httpError.tooMany({ id: `Terlalu banyak percobaan login gagal. Coba lagi dalam ${cfg.block_minutes} menit.`, en: `Too many failed login attempts. Try again in ${cfg.block_minutes} minutes.` });
  }
});

/** Housekeeping (timer): drop expired list entries and old block rows. */
export function pruneBlocks() {
  run('DELETE FROM sec_panel_ips WHERE expires_at IS NOT NULL AND expires_at < ?', sqlDate());
  run('DELETE FROM sec_panel_blocks WHERE expires_at < ?', sqlDate(new Date(Date.now() - 30 * 86400_000)));
}

function releaseIp(ip: string): { blocks: number; attempts: number } {
  const sec = getSetting<SecuritySettings>('security');
  const blocks = run('UPDATE sec_panel_blocks SET released_at = ? WHERE ip = ? AND released_at IS NULL AND expires_at > ?', sqlDate(), ip, sqlDate()).changes;
  const forms = ipForms(ip);
  const attempts = run(`DELETE FROM login_attempts WHERE ip IN ${inList(forms.length)} AND success = 0 AND created_at > ?`, ...forms, sqlDate(addHours(new Date(), -Math.max(sec.lockout_minutes / 60, 1) * 24))).changes;
  return { blocks, attempts };
}

export function registerPanelRoutes(app: FastifyInstance) {
  const P = '/admin/security/panel';

  function overview() {
    const sec = getSetting<SecuritySettings>('security');
    const day = sqlDate(new Date(Date.now() - 86400_000));
    return {
      settings: bruteforceSettings(),
      builtin: { login_max_attempts: sec.login_max_attempts, lockout_minutes: sec.lockout_minutes },
      stats: {
        blocked_ips: Number(scalar('SELECT COUNT(*) FROM sec_panel_blocks WHERE released_at IS NULL AND expires_at > ?', sqlDate())),
        locked_users: Number(scalar('SELECT COUNT(*) FROM users WHERE locked_until > ?', sqlDate())),
        failures_24h: Number(scalar('SELECT COUNT(*) FROM login_attempts WHERE success = 0 AND created_at > ?', day)),
        successes_24h: Number(scalar('SELECT COUNT(*) FROM login_attempts WHERE success = 1 AND created_at > ?', day)),
        allow_entries: Number(scalar("SELECT COUNT(*) FROM sec_panel_ips WHERE list = 'allow'")),
        deny_entries: Number(scalar("SELECT COUNT(*) FROM sec_panel_ips WHERE list = 'deny'")),
      },
    };
  }

  app.get(P, async (req) => {
    requireRole(req, 'super_admin');
    return { ...overview(), your_ip: plainIp(req.ip) };
  });

  app.put(`${P}/settings`, async (req) => {
    requireRole(req, 'super_admin');
    const body = parse(
      z.object({
        enabled: z.boolean().optional(),
        ip_max_failures: z.number().int().min(3).max(1000).optional(),
        window_minutes: z.number().int().min(1).max(1440).optional(),
        block_minutes: z.number().int().min(1).max(10_080).optional(),
        notify_staff: z.boolean().optional(),
      }),
      req.body,
      req,
    );
    const next = patchSetting<BruteforceSettings>('security_bruteforce', body);
    audit(req, 'security.panel.settings', { target: 'bruteforce', details: { ...body } });
    return next;
  });

  app.get(`${P}/blocks`, async (req) => {
    requireRole(req, 'super_admin');
    const sec = getSetting<SecuritySettings>('security');
    const now = sqlDate();
    const auto = all<BlockRow>('SELECT * FROM sec_panel_blocks WHERE released_at IS NULL AND expires_at > ? ORDER BY id DESC', now).map((b) => ({
      ip: b.ip, source: 'auto' as const, failures: b.failures, usernames: JSON.parse(b.usernames || '[]') as string[], blocked_at: b.blocked_at, expires_at: b.expires_at,
    }));
    const builtin = all<{ ip: string; c: number; last: string }>(
      'SELECT ip, COUNT(*) c, MAX(created_at) last FROM login_attempts WHERE success = 0 AND created_at > ? GROUP BY ip HAVING c >= ?',
      minutesAgo(sec.lockout_minutes), sec.login_max_attempts * 4,
    )
      .filter((r) => !auto.some((a) => a.ip === plainIp(r.ip)))
      .map((r) => ({ ip: r.ip, source: 'builtin' as const, failures: r.c, usernames: [] as string[], blocked_at: r.last, expires_at: null as string | null }));
    return { items: [...auto, ...builtin] };
  });

  app.post(`${P}/unlock-ip`, async (req) => {
    requireRole(req, 'super_admin');
    const body = parse(z.object({ ip: z.string().trim().min(2).max(64) }), req.body, req);
    if (!parseIp(body.ip)) throw httpError.badRequest({ id: 'Alamat IP tidak valid.', en: 'Invalid IP address.' });
    const res = releaseIp(plainIp(body.ip));
    audit(req, 'security.panel.unlock_ip', { target: body.ip, details: res });
    return { ok: true, ...res };
  });

  app.get(`${P}/locked-users`, async (req) => {
    requireRole(req, 'super_admin');
    return { items: all('SELECT id, username, name, role, locked_until, failed_logins FROM users WHERE locked_until > ? ORDER BY locked_until DESC', sqlDate()) };
  });

  app.post(`${P}/unlock-user`, async (req) => {
    requireRole(req, 'super_admin');
    const body = parse(z.object({ userId: z.number().int().positive() }), req.body, req);
    const u = get<{ id: number; username: string }>('SELECT id, username FROM users WHERE id = ?', body.userId);
    if (!u) throw httpError.notFound();
    run('UPDATE users SET locked_until = NULL, failed_logins = 0 WHERE id = ?', u.id);
    audit(req, 'security.panel.unlock_user', { target: u.username });
    return { ok: true };
  });

  app.get(`${P}/ips`, async (req) => {
    requireRole(req, 'super_admin');
    const q = listQuery(req);
    const where = ['1=1'];
    const params: string[] = [];
    if (q.status === 'allow' || q.status === 'deny') {
      where.push('list = ?');
      params.push(q.status);
    }
    if (q.search) {
      where.push("(ip LIKE ? ESCAPE '\\' OR note LIKE ? ESCAPE '\\')");
      params.push(`%${likeTerm(q.search)}%`, `%${likeTerm(q.search)}%`);
    }
    return paginate<PanelIp>(`SELECT * FROM sec_panel_ips WHERE ${where.join(' AND ')}`, params, { page: q.page, perPage: q.perPage, orderBy: 'id DESC' });
  });

  app.post(`${P}/ips`, async (req: FastifyRequest, reply) => {
    const user = requireRole(req, 'super_admin');
    const body = parse(
      z.object({ ip: zIpEntry, list: z.enum(['allow', 'deny']), note: z.string().trim().max(200).default(''), expires_in_minutes: z.number().int().min(1).max(525_600).optional(), force: z.boolean().default(false) }),
      req.body,
      req,
    );
    if (body.list === 'deny' && ipInAny(plainIp(req.ip), [body.ip]) && !body.force) {
      throw httpError.conflict({ id: 'Aturan ini akan memblokir alamat IP Anda sendiri dari panel. Kirim ulang dengan force bila Anda yakin.', en: 'This rule would block your own IP from the panel. Resend with force if you are sure.' });
    }
    if (get('SELECT 1 FROM sec_panel_ips WHERE ip = ?', body.ip)) throw httpError.conflict({ id: 'IP ini sudah ada di daftar. Hapus dulu entri lamanya.', en: 'This IP is already in a list. Remove the existing entry first.' });
    const id = insert('sec_panel_ips', { ip: body.ip, list: body.list, note: oneLine(body.note), expires_at: body.expires_in_minutes ? plusMinutes(body.expires_in_minutes) : null, created_by: user.id });
    if (body.list === 'allow') releaseIp(body.ip);
    audit(req, 'security.panel.ip_add', { target: body.ip, details: { list: body.list } });
    reply.code(201);
    return get('SELECT * FROM sec_panel_ips WHERE id = ?', id);
  });

  app.delete(`${P}/ips/:id`, async (req) => {
    requireRole(req, 'super_admin');
    const row = get<PanelIp>('SELECT * FROM sec_panel_ips WHERE id = ?', Number((req.params as any).id));
    if (!row) throw httpError.notFound();
    run('DELETE FROM sec_panel_ips WHERE id = ?', row.id);
    audit(req, 'security.panel.ip_remove', { target: row.ip, details: { list: row.list } });
    return { ok: true };
  });

  app.get(`${P}/attempts`, async (req) => {
    requireRole(req, 'super_admin');
    const q = listQuery(req);
    const where = ['1=1'];
    const params: (string | number)[] = [];
    if (q.status === 'success' || q.status === 'failed') {
      where.push('success = ?');
      params.push(q.status === 'success' ? 1 : 0);
    }
    if (q.search) {
      where.push("(ip LIKE ? ESCAPE '\\' OR username LIKE ? ESCAPE '\\')");
      params.push(`%${likeTerm(q.search)}%`, `%${likeTerm(q.search)}%`);
    }
    const page = paginate<Record<string, any>>(`SELECT id, username, user_id, ip, success, reason, user_agent, created_at FROM login_attempts WHERE ${where.join(' AND ')}`, params, { page: q.page, perPage: q.perPage, orderBy: 'id DESC' });
    return { ...page, items: page.items.map((r) => ({ ...r, success: !!r.success })) };
  });

  app.get(`${P}/offenders`, async (req) => {
    requireRole(req, 'super_admin');
    const rows = all<{ ip: string; failures: number; users: number; last_at: string }>(
      'SELECT ip, COUNT(*) failures, COUNT(DISTINCT username) users, MAX(created_at) last_at FROM login_attempts WHERE success = 0 AND created_at > ? GROUP BY ip ORDER BY failures DESC LIMIT 20',
      sqlDate(new Date(Date.now() - 86400_000)),
    );
    const blocked = new Set(all<{ ip: string }>('SELECT ip FROM sec_panel_blocks WHERE released_at IS NULL AND expires_at > ?', sqlDate()).map((b) => b.ip));
    return { items: rows.map((r) => ({ ...r, blocked: blocked.has(plainIp(r.ip)) })) };
  });
}
