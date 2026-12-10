/**
 * Configuration export / import (settings JSON).
 *   GET  /api/admin/config/export[?download=1]    super admin — settings + hooks, secrets removed, checksummed
 *   POST /api/admin/config/import                  { config, apply?: false }  dry run by default
 * Import only touches the panel's own sections (branding texts, general, security policy, mail transport without
 * password, notification rules, hooks). Settings owned by other modules are listed as skipped.
 */
import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit } from '../../core/audit.ts';
import { requireRole } from '../../core/auth.ts';
import { all, get, insert, scalar, tx, update } from '../../core/db.ts';
import { httpError, parse } from '../../core/http.ts';
import { getSetting, patchSetting, type BrandingSettings, type MailSettings } from '../../core/settings.ts';
import { sys } from '../../core/system.ts';
import { config } from '../../config.ts';
import { brandingSchema } from './branding.ts';
import { m, tr } from './common.ts';
import { assertScript, hookSchema, type HookRow } from './hooks.ts';
import { applyGeneral, applyMail, applyRules, assertNotLockedOut, generalSchema, generalView, mailSchema, mailView, rulesSchema, securitySchema, securityView } from './policy.ts';
import { getRules } from './rules.ts';

const FORMAT = 'krevia-config';
const VERSION = 1;
// runtime state, not configuration; core_server_database marks a real server's database (core/server-marker.ts)
const STATE_KEYS = /^(settings_state|server_reboot|server_sim|server_updates|ssl_state|security_firewall|apps|core_server_database)$/;
const SECRET_KEY = /pass(word)?$|secret|token|private|api[_-]?key|credential/i;

function stripSecrets(value: unknown, removed: string[], path = ''): unknown {
  if (Array.isArray(value)) return value.map((v, i) => stripSecrets(v, removed, `${path}[${i}]`));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (SECRET_KEY.test(k)) {
        removed.push(path ? `${path}.${k}` : k);
        continue;
      }
      out[k] = stripSecrets(v, removed, path ? `${path}.${k}` : k);
    }
    return out;
  }
  return value;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical((value as any)[k])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}
const checksum = (payload: unknown) => createHash('sha256').update(canonical(payload)).digest('hex');

function buildExport() {
  const removed: string[] = [];
  const settings: Record<string, unknown> = {};
  for (const row of all<{ key: string; value: string }>('SELECT key, value FROM settings ORDER BY key')) {
    if (STATE_KEYS.test(row.key)) continue;
    try {
      settings[row.key] = stripSecrets(JSON.parse(row.value), removed, row.key);
    } catch {
      /* unreadable value: skip */
    }
  }
  // effective values of the panel's own sections (defaults merged), so a fresh install can be restored fully
  settings.branding = stripSecrets(getSetting('branding'), removed, 'branding');
  settings.security = stripSecrets(securityView(), removed, 'security');
  settings.panel = getSetting('panel');
  settings.notification_rules = { rules: getRules() };
  const { smtp_pass_set: _a, simulated: _b, ...mail } = mailView() as any;
  settings.mail = mail;
  const hooks = all<HookRow>('SELECT * FROM settings_hooks ORDER BY id').map((h) => ({ name: h.name, event: h.event, script_path: h.script_path, timeout_seconds: h.timeout_seconds, enabled: !!h.enabled }));
  return { settings, hooks, removed };
}

// ---------------------------------------------------------------- import planning
interface Change {
  key: string;
  from: unknown;
  to: unknown;
}
interface Section {
  name: string;
  changes: Change[];
  errors: { field: string; message: string }[];
  apply: () => Promise<void> | void;
}

function diff(current: Record<string, any>, next: Record<string, any>): Change[] {
  const out: Change[] = [];
  for (const [k, v] of Object.entries(next)) if (canonical(current[k]) !== canonical(v)) out.push({ key: k, from: current[k] ?? null, to: v });
  return out;
}
const pick = (src: any, keys: string[]) => Object.fromEntries(keys.filter((k) => src && src[k] !== undefined).map((k) => [k, src[k]]));
const zerr = (e: z.ZodError) => e.issues.map((i) => ({ field: i.path.join('.') || '(root)', message: i.message }));

function planImport(req: Parameters<typeof tr>[0], settings: Record<string, any>, hooks: unknown[] | undefined): { sections: Section[]; skipped: { key: string; reason: string }[] } {
  const sections: Section[] = [];
  const handled = new Set<string>();

  // branding (texts only; images are never part of an export)
  if (settings.branding) {
    handled.add('branding');
    const r = brandingSchema.safeParse(pick(settings.branding, ['company_name', 'panel_name', 'short_name', 'tagline', 'primary_color', 'support_email', 'support_url', 'footer_text', 'login_message']));
    const cur = getSetting<Record<string, any>>('branding');
    sections.push({
      name: 'branding',
      changes: r.success ? diff(cur, r.data) : [],
      errors: r.success ? [] : zerr(r.error),
      apply: () => void patchSetting('branding', r.data as Partial<BrandingSettings>),
    });
  }

  // general (default_locale from branding, timezone/admin_email from server, panel_* from panel)
  {
    const raw = { ...pick(settings.branding, ['default_locale']), ...pick(settings.server, ['timezone', 'admin_email']), ...pick(settings.panel, ['panel_url', 'retention_audit_days', 'retention_command_days', 'retention_jobs_days', 'retention_outbox_days']) };
    if (Object.keys(raw).length) {
      handled.add('panel');
      const r = generalSchema.safeParse(raw);
      sections.push({
        name: 'general',
        changes: r.success ? diff(generalView(), r.data) : [],
        errors: r.success ? [] : zerr(r.error),
        apply: async () => {
          if (r.success) await applyGeneral(r.data);
        },
      });
    }
  }

  if (settings.security) {
    handled.add('security');
    const r = securitySchema.safeParse(pick(settings.security, ['min_password_length', 'login_max_attempts', 'lockout_minutes', 'require_2fa_staff', 'require_2fa_customers', 'session_ttl_hours', 'admin_ip_allowlist', 'allow_password_reset']));
    const errors = r.success ? [] : zerr(r.error);
    if (r.success && r.data.admin_ip_allowlist) {
      try {
        assertNotLockedOut((req as any).ip, r.data.admin_ip_allowlist);
      } catch {
        errors.push({ field: 'admin_ip_allowlist', message: tr(req, m('Daftar IP tidak memuat IP Anda saat ini; mengimpornya akan mengunci Anda.', 'The IP list does not include your current IP; importing it would lock you out.')) });
      }
    }
    sections.push({
      name: 'security',
      changes: r.success ? diff(securityView(), r.data) : [],
      errors,
      apply: () => void patchSetting('security', r.success ? (r.data as any) : {}),
    });
  }

  if (settings.mail) {
    handled.add('mail');
    const r = mailSchema.safeParse(pick(settings.mail, ['transport', 'smtp_host', 'smtp_port', 'smtp_secure', 'smtp_user', 'from_address', 'from_name']));
    const errors = r.success ? [] : zerr(r.error);
    if (r.success) {
      // the same cross-field rules applyMail enforces, checked up front so an import never stops half-way
      const next = { ...getSetting<MailSettings>('mail'), ...r.data };
      if (next.transport === 'smtp' && !next.smtp_host) errors.push({ field: 'smtp_host', message: tr(req, m('Isi host SMTP terlebih dahulu.', 'Enter the SMTP host first.')) });
      if (next.transport === 'smtp' && next.smtp_user && !next.smtp_pass) {
        errors.push({ field: 'smtp_pass', message: tr(req, m('Ekspor tidak memuat kata sandi SMTP. Isi kata sandi di Pengaturan > Email dulu, atau kosongkan smtp_user di berkas.', 'Exports never contain the SMTP password. Set the password under Settings > Mail first, or clear smtp_user in the file.')) });
      }
    }
    sections.push({
      name: 'mail',
      changes: r.success ? diff(mailView(), r.data) : [],
      errors,
      apply: () => {
        if (r.success) applyMail(r.data);
      },
    });
  }

  if (settings.notification_rules) {
    handled.add('notification_rules');
    const ruleInput = { rules: Object.fromEntries(Object.entries<any>(settings.notification_rules.rules ?? {}).map(([k, v]) => [k, pick(v, ['enabled', 'panel', 'email', 'super_admin', 'reseller', 'owner'])])) };
    const r = rulesSchema.safeParse(ruleInput);
    const errors = r.success ? [] : zerr(r.error);
    const cur = getRules();
    sections.push({
      name: 'notification_rules',
      changes: r.success ? Object.entries(r.data.rules).filter(([k, v]) => canonical({ ...cur[k], ...v }) !== canonical(cur[k])).map(([k, v]) => ({ key: k, from: cur[k] ?? null, to: { ...cur[k], ...v } })) : [],
      errors,
      apply: () => {
        if (r.success) applyRules(r.data.rules);
      },
    });
  }

  if (Array.isArray(hooks)) {
    const errors: Section['errors'] = [];
    const parsed: z.infer<typeof hookSchema>[] = [];
    hooks.forEach((h, i) => {
      const r = hookSchema.safeParse(h);
      if (!r.success) {
        for (const e of zerr(r.error)) errors.push({ field: `hooks[${i}].${e.field}`, message: e.message });
        return;
      }
      try {
        assertScript(r.data.script_path);
        parsed.push(r.data);
      } catch (err) {
        errors.push({ field: `hooks[${i}].script_path`, message: tr(req, (err as any).msg ?? m('Skrip tidak valid.', 'Invalid script.')) });
      }
    });
    const changes: Change[] = [];
    const newHooks = parsed.filter((h) => !get('SELECT id FROM settings_hooks WHERE event = ? AND script_path = ?', h.event, h.script_path)).length;
    if (Number(scalar('SELECT COUNT(*) FROM settings_hooks')) + newHooks > 100) errors.push({ field: 'hooks', message: tr(req, m('Jumlah hook maksimal 100.', 'You can have at most 100 hooks.')) });
    for (const h of parsed) {
      const existing = get<HookRow>('SELECT * FROM settings_hooks WHERE event = ? AND script_path = ?', h.event, h.script_path);
      if (!existing) changes.push({ key: `${h.event} ${h.script_path}`, from: null, to: h });
      else if (existing.name !== h.name || existing.timeout_seconds !== h.timeout_seconds || !!existing.enabled !== h.enabled) changes.push({ key: `${h.event} ${h.script_path}`, from: { name: existing.name, timeout_seconds: existing.timeout_seconds, enabled: !!existing.enabled }, to: h });
    }
    sections.push({
      name: 'hooks',
      changes,
      errors,
      apply: () => {
        for (const h of parsed) {
          const existing = get<HookRow>('SELECT * FROM settings_hooks WHERE event = ? AND script_path = ?', h.event, h.script_path);
          if (existing) update('settings_hooks', existing.id, { name: h.name, timeout_seconds: h.timeout_seconds, enabled: h.enabled, updated_at: new Date().toISOString().slice(0, 19).replace('T', ' ') });
          else insert('settings_hooks', h);
        }
      },
    });
  }

  const skipped = Object.keys(settings)
    .filter((k) => !handled.has(k) && !(k === 'server' || k === 'branding'))
    .map((k) => ({ key: k, reason: tr(req, m('Dikelola oleh modul lain; ekspor ini hanya untuk arsip.', 'Managed by another module; kept for archive only.')) }));
  if (settings.server) skipped.push({ key: 'server', reason: tr(req, m('Hanya zona waktu dan email admin yang diimpor (lewat bagian pengaturan umum).', 'Only timezone and admin_email are imported (via the general section).')) });
  return { sections, skipped };
}

const importSchema = z.object({ config: z.record(z.string(), z.unknown()), apply: z.boolean().default(false) }).strict();

export function registerConfig(app: FastifyInstance) {
  app.get('/admin/config/export', async (req, reply) => {
    requireRole(req, 'super_admin');
    const { settings, hooks, removed } = buildExport();
    const doc = {
      format: FORMAT,
      version: VERSION,
      exported_at: new Date().toISOString(),
      panel_version: config.version,
      mode: sys.isSim ? 'sim' : 'linux',
      settings,
      hooks,
      secrets_omitted: removed,
      checksum: checksum({ settings, hooks }),
    };
    audit(req, 'settings.config.export', { target: 'config', details: { keys: Object.keys(settings).length, hooks: hooks.length } });
    const q = parse(z.object({ download: z.enum(['0', '1', 'true', 'false']).optional() }).strict(), req.query ?? {}, req);
    if (q.download === '1' || q.download === 'true') reply.header('content-disposition', `attachment; filename="krevia-config-${doc.exported_at.slice(0, 10)}.json"`);
    reply.header('cache-control', 'no-store');
    return doc;
  });

  app.post('/admin/config/import', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req) => {
    requireRole(req, 'super_admin');
    const body = parse(importSchema, req.body, req);
    const doc = body.config as Record<string, any>;
    if (doc.format !== FORMAT || typeof doc.version !== 'number') {
      throw httpError.badRequest(m('Berkas ini bukan ekspor konfigurasi Krevia Panel.', 'This file is not a Krevia Panel configuration export.'));
    }
    if (doc.version > VERSION) throw httpError.badRequest(m('Versi berkas lebih baru daripada panel ini. Perbarui panel terlebih dahulu.', 'The file is newer than this panel. Update the panel first.'));
    if (!doc.settings || typeof doc.settings !== 'object' || Array.isArray(doc.settings)) throw httpError.badRequest(m('Bagian "settings" tidak ditemukan.', 'The "settings" section is missing.'));
    if (doc.checksum && doc.checksum !== checksum({ settings: doc.settings, hooks: doc.hooks ?? [] })) {
      throw httpError.badRequest(m('Checksum tidak cocok: berkas berubah atau rusak.', 'Checksum mismatch: the file was modified or is corrupted.'));
    }
    const { sections, skipped } = planImport(req, doc.settings, doc.hooks);
    const errors = sections.flatMap((s) => s.errors.map((e) => ({ section: s.name, ...e })));
    const result = {
      applied: false,
      dry_run: !body.apply,
      sections: sections.map((s) => ({ name: s.name, changes: s.changes, errors: s.errors })),
      skipped,
      total_changes: sections.reduce((n, s) => n + s.changes.length, 0),
      errors,
    };
    if (errors.length) {
      if (body.apply) throw httpError.badRequest(m('Impor dibatalkan: ada nilai yang tidak valid. Tidak ada yang diubah.', 'Import cancelled: some values are invalid. Nothing was changed.'), { fields: Object.fromEntries(errors.map((e) => [`${e.section}.${e.field}`, e.message])) });
      return result;
    }
    if (!body.apply) return result;
    // The OS step (timezone) runs first; every database change is then applied in one transaction.
    const general = sections.find((s) => s.name === 'general');
    if (general?.changes.length) await general.apply();
    tx(() => {
      for (const s of sections) if (s !== general && s.changes.length) void s.apply();
    });
    audit(req, 'settings.config.import', { target: 'config', details: { sections: sections.filter((s) => s.changes.length).map((s) => s.name), changes: result.total_changes } });
    return { ...result, applied: true, dry_run: false };
  });
}
