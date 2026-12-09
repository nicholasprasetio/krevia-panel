/**
 * General settings, security policy, mail transport (+ outbox) and notification rules.
 *   GET/PUT  /api/admin/settings/general
 *   GET/PUT  /api/admin/settings/security          POST .../security/revoke-sessions
 *   GET/PUT  /api/admin/settings/mail              POST .../mail/test
 *   GET      /api/admin/settings/mail/outbox       GET .../outbox/:id   POST .../outbox/:id/resend   DELETE .../outbox
 *   GET/PUT  /api/admin/settings/notifications     POST .../notifications/test
 * All routes: super admin only.
 */
import { isIP } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit } from '../../core/audit.ts';
import { ipAllowed, requireRole } from '../../core/auth.ts';
import { all, get, insert, run, scalar } from '../../core/db.ts';
import { httpError, likeTerm, parse } from '../../core/http.ts';
import { escapeHtml, mailLayout, sendMail } from '../../core/notify.ts';
import { getSetting, patchSetting, registerSettingDefaults, setSetting, type BrandingSettings, type MailSettings, type SecuritySettings, type ServerSettings } from '../../core/settings.ts';
import { sys } from '../../core/system.ts';
import { sqlDate } from '../../core/util.ts';
import { zEmail, zIpOrCidr } from '../../core/validators.ts';
import { idParam, m, pageMeta, tr, truncate, zPage, zText } from './common.ts';
import { dispatchNotice, getRules, isRuleEvent, RULE_EVENTS, type Rule } from './rules.ts';

export interface PanelSettings {
  panel_url: string;
  retention_audit_days: number;
  retention_command_days: number;
  retention_jobs_days: number;
  retention_outbox_days: number;
}
export const PANEL_DEFAULTS: PanelSettings = {
  panel_url: '',
  retention_audit_days: 365,
  retention_command_days: 30,
  retention_jobs_days: 90,
  retention_outbox_days: 90,
};
registerSettingDefaults<PanelSettings>('panel', PANEL_DEFAULTS);
export const panelSettings = () => getSetting<PanelSettings>('panel');

export type SecurityFull = SecuritySettings & { require_2fa_customers?: boolean };

// ---------------------------------------------------------------- general
function validTimezone(tz: string): boolean {
  if (tz === 'UTC') return true;
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return /^[A-Za-z_]+(\/[A-Za-z0-9_+-]+){0,2}$/.test(tz);
  } catch {
    return false;
  }
}

export const generalSchema = z
  .object({
    default_locale: z.enum(['id', 'en']),
    timezone: z.string().trim().max(64).refine(validTimezone, { message: 'Zona waktu tidak dikenal (contoh: Asia/Jakarta). / Unknown timezone (e.g. Asia/Jakarta).' }),
    admin_email: zEmail,
    panel_url: z
      .string()
      .trim()
      .max(255)
      .transform((v, ctx) => {
        if (v === '') return '';
        try {
          const u = new URL(v);
          if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username || u.password) throw new Error('bad');
          return u.origin;
        } catch {
          ctx.addIssue({ code: 'custom', message: 'URL panel harus berupa alamat lengkap, mis. https://panel.krevia.id. / The panel URL must be a full address such as https://panel.krevia.id.' });
          return z.NEVER;
        }
      }),
    retention_audit_days: z.coerce.number().int().min(0).max(3650),
    retention_command_days: z.coerce.number().int().min(1).max(3650),
    retention_jobs_days: z.coerce.number().int().min(1).max(3650),
    retention_outbox_days: z.coerce.number().int().min(1).max(3650),
  })
  .partial()
  .strict();

export function generalView() {
  const b = getSetting<BrandingSettings>('branding');
  const s = getSetting<ServerSettings>('server');
  const p = panelSettings();
  return {
    default_locale: b.default_locale,
    timezone: s.timezone,
    admin_email: s.admin_email,
    panel_url: p.panel_url,
    retention_audit_days: p.retention_audit_days,
    retention_command_days: p.retention_command_days,
    retention_jobs_days: p.retention_jobs_days,
    retention_outbox_days: p.retention_outbox_days,
  };
}

/** Apply a validated general patch (timezone first, because it touches the OS). */
export async function applyGeneral(body: z.infer<typeof generalSchema>) {
  const before = generalView();
  if (body.timezone && body.timezone !== before.timezone) {
    try {
      await sys.exec('timedatectl', ['set-timezone', body.timezone]);
    } catch (err) {
      throw httpError.server(m('Zona waktu server gagal diubah. Pengaturan tidak disimpan.', 'Could not change the server timezone. Nothing was saved.'), { cause: String((err as Error).message).slice(0, 300) });
    }
  }
  if (body.default_locale) patchSetting<BrandingSettings>('branding', { default_locale: body.default_locale });
  if (body.timezone || body.admin_email) {
    patchSetting<ServerSettings>('server', { ...(body.timezone ? { timezone: body.timezone } : {}), ...(body.admin_email ? { admin_email: body.admin_email } : {}) });
  }
  const panelPatch: Record<string, unknown> = {};
  for (const k of ['panel_url', 'retention_audit_days', 'retention_command_days', 'retention_jobs_days', 'retention_outbox_days'] as const) {
    if (body[k] !== undefined) panelPatch[k] = body[k];
  }
  if (Object.keys(panelPatch).length) patchSetting<PanelSettings>('panel', panelPatch as Partial<PanelSettings>);
  const after = generalView();
  const changed = Object.keys(body).filter((k) => (after as any)[k] !== (before as any)[k]);
  return { before, after, changed };
}

// ---------------------------------------------------------------- security
export const securitySchema = z
  .object({
    min_password_length: z.coerce.number().int().min(8).max(64),
    login_max_attempts: z.coerce.number().int().min(3).max(50),
    lockout_minutes: z.coerce.number().int().min(1).max(1440),
    require_2fa_staff: z.boolean(),
    require_2fa_customers: z.boolean(),
    session_ttl_hours: z.coerce.number().int().min(1).max(720),
    admin_ip_allowlist: z.array(zIpOrCidr).max(100),
    allow_password_reset: z.boolean(),
  })
  .partial()
  .strict();

/** Where each security setting is enforced (shown in the UI, documented in docs/api/settings.md). */
export const ENFORCEMENT = {
  min_password_length: 'me.password, accounts.password',
  login_max_attempts: 'auth.login (per user; per IP x4)',
  lockout_minutes: 'auth.login',
  require_2fa_staff: 'core requireUser (403 two_factor_required until enrolled), me.2fa.disable',
  require_2fa_customers: 'core requireUser (403 two_factor_required until enrolled)',
  session_ttl_hours: 'core createSession / sliding expiry',
  admin_ip_allowlist: 'core authenticate (staff sessions and API tokens)',
  allow_password_reset: 'auth.forgot / auth.meta',
};

export function securityView() {
  const s = getSetting<SecurityFull>('security');
  return { ...s, require_2fa_customers: !!s.require_2fa_customers };
}

/** Validate an allowlist against the caller's IP (anti lock-out). */
export function assertNotLockedOut(ip: string, list: string[]) {
  if (list.length > 0 && !ipAllowed(ip, list)) {
    throw httpError.badRequest(
      m(`Alamat IP Anda saat ini (${ip}) tidak ada di daftar. Tambahkan dulu agar Anda tidak terkunci dari panel.`, `Your current IP address (${ip}) is not in the list. Add it first so you do not lock yourself out of the panel.`),
      { fields: { admin_ip_allowlist: 'current_ip_missing' } },
    );
  }
}

// ---------------------------------------------------------------- mail
const HOST_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/i;
export const mailSchema = z
  .object({
    transport: z.enum(['outbox', 'smtp', 'sendmail']),
    smtp_host: z.string().trim().max(253).refine((v) => v === '' || isIP(v) !== 0 || HOST_RE.test(v), { message: 'Host SMTP tidak valid. / Invalid SMTP host.' }),
    smtp_port: z.coerce.number().int().min(1).max(65535),
    smtp_secure: z.boolean(),
    smtp_user: z.string().trim().max(254).refine((v) => !/[\r\n]/.test(v), { message: 'Tidak valid. / Invalid.' }),
    smtp_pass: z.string().max(256).refine((v) => !/[\r\n]/.test(v), { message: 'Tidak valid. / Invalid.' }),
    clear_smtp_pass: z.boolean(),
    from_address: zEmail,
    from_name: zText(80).refine((v) => !/["<>]/.test(v), { message: 'Nama pengirim tidak boleh berisi tanda kutip atau < >. / The sender name must not contain quotes or < >.' }),
  })
  .partial()
  .strict();

export function mailView() {
  const { smtp_pass, ...rest } = getSetting<MailSettings>('mail');
  return { ...rest, smtp_pass_set: !!smtp_pass, simulated: sys.isSim };
}

/** Apply a validated mail patch; returns the new settings. */
export function applyMail(parsed: z.infer<typeof mailSchema>): MailSettings {
  const { clear_smtp_pass, smtp_pass, ...body } = parsed;
  const current = getSetting<MailSettings>('mail');
  const next: MailSettings = { ...current, ...body };
  if (clear_smtp_pass) next.smtp_pass = '';
  else if (smtp_pass !== undefined && smtp_pass !== '') next.smtp_pass = smtp_pass;
  if (next.transport === 'smtp' && !next.smtp_host) throw httpError.badRequest(m('Isi host SMTP terlebih dahulu.', 'Enter the SMTP host first.'), { fields: { smtp_host: 'required' } });
  if (next.transport === 'smtp' && next.smtp_user && !next.smtp_pass) {
    throw httpError.badRequest(m('Kata sandi SMTP wajib diisi jika memakai nama pengguna.', 'An SMTP password is required when a username is set.'), { fields: { smtp_pass: 'required' } });
  }
  setSetting('mail', next);
  return next;
}

export async function sendTestMail(to: string) {
  const mailCfg = getSetting<MailSettings>('mail');
  const branding = getSetting<BrandingSettings>('branding');
  const subject = `${branding.panel_name}: email uji coba / test email`;
  const text =
    'Ini adalah email uji coba dari panel hosting Anda. Jika Anda membaca ini, pengaturan pengiriman email sudah benar.\n\nThis is a test email from your hosting panel. If you can read this, outgoing mail works.';
  const html = mailLayout('Email uji coba', `<p>${escapeHtml(text).replace(/\n\n/g, '</p><p>')}</p>`);
  if (sys.isSim && mailCfg.transport !== 'outbox') {
    // the sim/demo sandbox never opens real SMTP connections
    const id = insert('mail_outbox', { to_address: to, subject, body_text: text, body_html: html, status: 'simulated', sent_at: sqlDate() });
    return { id, status: 'simulated', error: null as string | null };
  }
  const res = await sendMail({ to, subject, text, html });
  const row = get<{ error: string | null }>('SELECT error FROM mail_outbox WHERE id = ?', res.id);
  return { id: res.id, status: res.status, error: row?.error ?? null };
}

// ---------------------------------------------------------------- notification rules
const ruleSchema = z.object({ enabled: z.boolean(), panel: z.boolean(), email: z.boolean(), super_admin: z.boolean(), reseller: z.boolean(), owner: z.boolean() }).partial().strict();
export const rulesSchema = z.object({ rules: z.record(z.string(), ruleSchema) }).strict();

/** Merge validated rule patches into the stored rules. Returns the changed event keys. */
export function applyRules(rules: Record<string, Partial<Rule>>): string[] {
  const stored = getSetting<{ rules: Record<string, Partial<Rule>> }>('notification_rules').rules ?? {};
  const changed: string[] = [];
  for (const [key, patch] of Object.entries(rules)) {
    if (!isRuleEvent(key)) throw httpError.badRequest(m(`Kejadian "${key}" tidak dikenal.`, `Unknown event "${key}".`), { fields: { [`rules.${key}`]: 'unknown_event' } });
    const ev = RULE_EVENTS.find((e) => e.key === key)!;
    for (const rk of ['super_admin', 'reseller', 'owner'] as const) {
      if (patch[rk] && !ev.recipients.includes(rk)) {
        throw httpError.badRequest(m(`Penerima "${rk}" tidak berlaku untuk kejadian ini.`, `Recipient "${rk}" does not apply to this event.`), { fields: { [`rules.${key}.${rk}`]: 'not_applicable' } });
      }
    }
    stored[key] = { ...(stored[key] ?? {}), ...patch };
    changed.push(key);
  }
  setSetting('notification_rules', { rules: stored });
  return changed;
}

function rulesView(req: Parameters<typeof tr>[0]) {
  const rules = getRules();
  return {
    items: RULE_EVENTS.map((e) => ({ key: e.key, group: e.group, label: tr(req, e.label), description: tr(req, e.description), recipients: e.recipients, default: e.default, rule: rules[e.key] })),
  };
}

export function registerPolicy(app: FastifyInstance) {
  const S = '/admin/settings';

  // ------------------------------------------------------------ general
  app.get(`${S}/general`, async (req) => {
    requireRole(req, 'super_admin');
    const zones: string[] = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : ['Asia/Jakarta', 'Asia/Makassar', 'Asia/Jayapura'];
    return { ...generalView(), locales: ['id', 'en'], timezones: ['UTC', ...zones] };
  });

  app.put(`${S}/general`, async (req) => {
    requireRole(req, 'super_admin');
    const body = parse(generalSchema, req.body, req);
    const { after, changed } = await applyGeneral(body);
    audit(req, 'settings.general.update', { target: 'general', details: { changed } });
    return after;
  });

  // ------------------------------------------------------------ security policy
  app.get(`${S}/security`, async (req) => {
    requireRole(req, 'super_admin');
    return { ...securityView(), current_ip: req.ip, enforcement: ENFORCEMENT };
  });

  app.put(`${S}/security`, async (req) => {
    const admin = requireRole(req, 'super_admin');
    const body = parse(securitySchema, req.body, req);
    const before = securityView();
    const warnings: string[] = [];
    if (body.admin_ip_allowlist) {
      body.admin_ip_allowlist = [...new Set(body.admin_ip_allowlist.map((v) => v.trim().toLowerCase()))];
      assertNotLockedOut(req.ip, body.admin_ip_allowlist);
    }
    if (body.require_2fa_staff && !admin.totp_enabled) {
      warnings.push(tr(req, m('Anda sendiri belum mengaktifkan 2FA; Anda akan diminta mengaktifkannya sebelum bisa membuka menu lain.', 'You have not enabled 2FA yourself; you will be asked to enable it before using other pages.')));
    }
    if (body.min_password_length && body.min_password_length > before.min_password_length) {
      warnings.push(tr(req, m('Panjang minimum baru berlaku untuk kata sandi yang dibuat/diubah mulai sekarang; kata sandi lama tetap berlaku.', 'The new minimum applies to passwords set from now on; existing passwords keep working.')));
    }
    patchSetting('security', body as Partial<SecuritySettings>);
    const after = securityView();
    const changed = Object.keys(body).filter((k) => JSON.stringify((after as any)[k]) !== JSON.stringify((before as any)[k]));
    audit(req, 'settings.security.update', { target: 'security', details: { changed } });
    const staffNo2fa = Number(scalar("SELECT COUNT(*) FROM users WHERE role != 'customer' AND status = 'active' AND totp_enabled = 0"));
    const customersNo2fa = Number(scalar("SELECT COUNT(*) FROM users WHERE role = 'customer' AND status = 'active' AND totp_enabled = 0"));
    return { ...after, current_ip: req.ip, enforcement: ENFORCEMENT, impact: { staff_without_2fa: staffNo2fa, customers_without_2fa: customersNo2fa }, warnings };
  });

  app.post(`${S}/security/revoke-sessions`, async (req) => {
    requireRole(req, 'super_admin');
    const body = parse(z.object({ include_self: z.boolean().default(false), user_id: z.coerce.number().int().positive().optional() }).strict(), req.body ?? {}, req);
    const keep = req.session?.id ?? '';
    let res;
    if (body.user_id) {
      if (!get('SELECT id FROM users WHERE id = ?', body.user_id)) throw httpError.notFound(m('Pengguna tidak ditemukan.', 'User not found.'));
      res = body.include_self ? run('DELETE FROM sessions WHERE user_id = ?', body.user_id) : run('DELETE FROM sessions WHERE user_id = ? AND id != ?', body.user_id, keep);
    } else {
      res = body.include_self ? run('DELETE FROM sessions') : run('DELETE FROM sessions WHERE id != ?', keep);
    }
    audit(req, 'settings.security.revoke_sessions', { target: body.user_id ? `user:${body.user_id}` : 'sessions', details: { revoked: res.changes, include_self: body.include_self, user_id: body.user_id ?? null } });
    return { ok: true, revoked: res.changes };
  });

  // ------------------------------------------------------------ mail transport
  /** Outbox counters per status; every documented status is present (0 when there are no rows). */
  const outboxCounts = () => {
    const counts: Record<'queued' | 'sent' | 'failed' | 'simulated', number> = { queued: 0, sent: 0, failed: 0, simulated: 0 };
    for (const r of all<{ status: string; n: number }>('SELECT status, COUNT(*) n FROM mail_outbox GROUP BY status')) {
      if (r.status in counts) counts[r.status as keyof typeof counts] = Number(r.n);
    }
    return counts;
  };

  app.get(`${S}/mail`, async (req) => {
    requireRole(req, 'super_admin');
    return { ...mailView(), outbox: outboxCounts() };
  });

  app.put(`${S}/mail`, async (req) => {
    requireRole(req, 'super_admin');
    const parsed = parse(mailSchema, req.body, req);
    const next = applyMail(parsed);
    audit(req, 'settings.mail.update', { target: 'mail', details: { transport: next.transport, smtp_host: next.smtp_host, password_changed: !!parsed.smtp_pass || !!parsed.clear_smtp_pass } });
    return { ...mailView(), outbox: outboxCounts() };
  });

  app.post(`${S}/mail/test`, { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const user = requireRole(req, 'super_admin');
    const body = parse(z.object({ to: zEmail.optional() }).strict(), req.body ?? {}, req);
    const to = body.to ?? user.email;
    const res = await sendTestMail(to);
    audit(req, 'settings.mail.test', { target: to, details: { status: res.status } });
    const ok = res.status !== 'failed';
    return {
      ok,
      to,
      status: res.status,
      outbox_id: res.id,
      simulated: res.status === 'simulated',
      error: res.error ? truncate(res.error, 300) : null,
      message: tr(
        req,
        ok
          ? res.status === 'simulated'
            ? m(`Email uji coba untuk ${to} disimpan di kotak keluar (mode simulasi).`, `The test email for ${to} was stored in the outbox (simulation mode).`)
            : m(`Email uji coba terkirim ke ${to}.`, `The test email was sent to ${to}.`)
          : m('Email uji coba gagal dikirim. Periksa host, port, dan kata sandi SMTP.', 'The test email could not be sent. Check the SMTP host, port and password.'),
      ),
    };
  });

  app.get(`${S}/mail/outbox`, async (req) => {
    requireRole(req, 'super_admin');
    const q = parse(z.object({ ...zPage, search: z.string().trim().max(100).optional(), q: z.string().trim().max(100).optional(), status: z.enum(['queued', 'sent', 'failed', 'simulated']).optional() }), req.query, req);
    const where: string[] = ['1=1'];
    const params: (string | number)[] = [];
    const term = q.search || q.q;
    if (term) {
      where.push("(to_address LIKE ? ESCAPE '\\' OR subject LIKE ? ESCAPE '\\')");
      params.push(likeTerm(term), likeTerm(term));
    }
    if (q.status) {
      where.push('status = ?');
      params.push(q.status);
    }
    const w = where.join(' AND ');
    const total = Number(scalar(`SELECT COUNT(*) FROM mail_outbox WHERE ${w}`, ...params));
    const items = all(`SELECT id, to_address, subject, status, error, created_at, sent_at FROM mail_outbox WHERE ${w} ORDER BY id DESC LIMIT ? OFFSET ?`, ...params, q.perPage, (q.page - 1) * q.perPage);
    return { items, ...pageMeta(total, q.page, q.perPage) };
  });

  app.get(`${S}/mail/outbox/:id`, async (req) => {
    requireRole(req, 'super_admin');
    const row = get('SELECT * FROM mail_outbox WHERE id = ?', idParam(req));
    if (!row) throw httpError.notFound();
    return row;
  });

  app.post(`${S}/mail/outbox/:id/resend`, { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
    requireRole(req, 'super_admin');
    const row = get<{ id: number; to_address: string; subject: string; body_text: string; body_html: string | null }>('SELECT * FROM mail_outbox WHERE id = ?', idParam(req));
    if (!row) throw httpError.notFound();
    const res = await sendMail({ to: row.to_address, subject: row.subject, text: row.body_text, html: row.body_html ?? undefined });
    audit(req, 'settings.mail.resend', { target: row.to_address, details: { original: row.id, new: res.id, status: res.status } });
    return { ok: res.status !== 'failed', outbox_id: res.id, status: res.status };
  });

  app.delete(`${S}/mail/outbox`, async (req) => {
    requireRole(req, 'super_admin');
    const q = parse(z.object({ olderThanDays: z.coerce.number().int().min(0).max(3650).default(30), status: z.enum(['sent', 'failed', 'simulated']).optional() }), req.query, req);
    const cutoff = sqlDate(new Date(Date.now() - q.olderThanDays * 86400_000));
    const res = q.status ? run('DELETE FROM mail_outbox WHERE created_at <= ? AND status = ?', cutoff, q.status) : run("DELETE FROM mail_outbox WHERE created_at <= ? AND status != 'queued'", cutoff);
    audit(req, 'settings.mail.outbox_purge', { target: 'mail_outbox', details: { deleted: res.changes, older_than_days: q.olderThanDays, status: q.status ?? 'all' } });
    return { ok: true, deleted: res.changes };
  });

  // ------------------------------------------------------------ notification rules
  app.get(`${S}/notifications`, async (req) => {
    requireRole(req, 'super_admin');
    return rulesView(req);
  });

  app.put(`${S}/notifications`, async (req) => {
    requireRole(req, 'super_admin');
    const body = parse(rulesSchema, req.body, req);
    const changed = applyRules(body.rules);
    audit(req, 'settings.notifications.update', { target: 'notification_rules', details: { events: changed } });
    return rulesView(req);
  });

  app.post(`${S}/notifications/test`, { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const user = requireRole(req, 'super_admin');
    const body = parse(z.object({ event: z.string().default('job.failed') }).strict(), req.body ?? {}, req);
    if (!isRuleEvent(body.event)) throw httpError.badRequest(m('Kejadian tidak dikenal.', 'Unknown event.'), { fields: { event: 'unknown_event' } });
    const rule = getRules()[body.event];
    const sent = await dispatchNotice(
      body.event,
      { level: 'info', title: m('Uji coba notifikasi', 'Notification test'), body: m(`Ini contoh notifikasi untuk kejadian "${body.event}".`, `This is a sample notification for the "${body.event}" event.`), link: '/admin/settings', ownerId: user.id },
      { enabled: true, super_admin: false, reseller: false, owner: true, panel: rule.panel || !rule.email, email: rule.email },
    );
    audit(req, 'settings.notifications.test', { target: body.event });
    return { ok: true, sent: { panel: sent.panel, email: sent.email } };
  });
}
