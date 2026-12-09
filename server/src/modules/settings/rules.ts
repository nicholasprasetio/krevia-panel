/** Notification rules: which events notify whom (in-panel bell and/or e-mail). Stored in settings key `notification_rules`. */
import { all, get } from '../../core/db.ts';
import { pickMsg, type Msg } from '../../core/http.ts';
import { escapeHtml, mailLayout, notify, sendMail, type Level } from '../../core/notify.ts';
import { getSetting, registerSettingDefaults } from '../../core/settings.ts';
import type { UserRow } from '../../core/types.ts';
import { m } from './common.ts';

export interface Rule {
  enabled: boolean;
  panel: boolean;
  email: boolean;
  super_admin: boolean;
  reseller: boolean;
  owner: boolean;
}
export interface RuleEvent {
  key: string;
  group: 'account' | 'domain' | 'user' | 'system';
  label: Msg;
  description: Msg;
  /** which recipient kinds make sense for this event */
  recipients: ('super_admin' | 'reseller' | 'owner')[];
  default: Rule;
}

const rule = (r: Partial<Rule>): Rule => ({ enabled: true, panel: true, email: false, super_admin: true, reseller: false, owner: false, ...r });

export const RULE_EVENTS: RuleEvent[] = [
  { key: 'account.created', group: 'account', label: m('Akun hosting baru dibuat', 'Hosting account created'), description: m('Pemilik akun sudah menerima email selamat datang dari modul akun.', 'The owner already gets a welcome email from the accounts module.'), recipients: ['super_admin', 'reseller'], default: rule({}) },
  { key: 'account.suspended', group: 'account', label: m('Akun hosting ditangguhkan', 'Hosting account suspended'), description: m('Pemilik akun sudah diberi tahu oleh modul akun.', 'The owner is already informed by the accounts module.'), recipients: ['super_admin', 'reseller'], default: rule({ reseller: true }) },
  { key: 'account.unsuspended', group: 'account', label: m('Penangguhan akun dicabut', 'Account unsuspended'), description: m('Akun hosting aktif kembali.', 'A hosting account is active again.'), recipients: ['super_admin', 'reseller'], default: rule({ enabled: false }) },
  { key: 'account.deleted', group: 'account', label: m('Akun hosting dihapus', 'Hosting account deleted'), description: m('Akun beserta datanya telah dihapus permanen.', 'An account and its data were permanently removed.'), recipients: ['super_admin', 'reseller'], default: rule({ email: true, reseller: true }) },
  { key: 'account.package_changed', group: 'account', label: m('Paket akun diubah', 'Account package changed'), description: m('Paket hosting sebuah akun berganti (upgrade/downgrade).', 'The hosting package of an account changed (upgrade/downgrade).'), recipients: ['super_admin', 'reseller', 'owner'], default: rule({ reseller: true, owner: true }) },
  { key: 'domain.created', group: 'domain', label: m('Domain baru ditambahkan', 'Domain added'), description: m('Domain tambahan, subdomain, atau alias dibuat.', 'An addon domain, subdomain or alias was created.'), recipients: ['super_admin', 'reseller'], default: rule({ enabled: false }) },
  { key: 'domain.deleted', group: 'domain', label: m('Domain dihapus', 'Domain deleted'), description: m('Sebuah domain dilepas dari akun hosting.', 'A domain was removed from a hosting account.'), recipients: ['super_admin', 'reseller'], default: rule({ enabled: false }) },
  { key: 'user.created', group: 'user', label: m('Pengguna panel baru', 'New panel user'), description: m('Admin, reseller, atau pelanggan baru dibuat.', 'A new admin, reseller or customer was created.'), recipients: ['super_admin', 'reseller'], default: rule({}) },
  { key: 'job.failed', group: 'system', label: m('Tugas latar belakang gagal', 'Background job failed'), description: m('Instalasi, backup, atau tugas lain berhenti karena error.', 'An install, backup or other task stopped with an error.'), recipients: ['super_admin', 'reseller', 'owner'], default: rule({ owner: true, reseller: true }) },
  { key: 'mail.failed', group: 'system', label: m('Pengiriman email panel gagal', 'Panel email delivery failed'), description: m('Email sistem (reset kata sandi, notifikasi) tidak terkirim.', 'A system email (password reset, notification) could not be delivered.'), recipients: ['super_admin'], default: rule({}) },
];

registerSettingDefaults('notification_rules', { rules: {} as Record<string, Partial<Rule>> });

export const isRuleEvent = (key: string) => RULE_EVENTS.some((e) => e.key === key);

export function getRules(): Record<string, Rule> {
  const stored = getSetting<{ rules?: Record<string, Partial<Rule>> }>('notification_rules').rules ?? {};
  const out: Record<string, Rule> = {};
  for (const ev of RULE_EVENTS) out[ev.key] = { ...ev.default, ...(stored[ev.key] ?? {}) };
  return out;
}

export interface EventNotice {
  level: Level;
  title: Msg;
  body: Msg;
  link?: string;
  resellerId?: number | null;
  ownerId?: number | null;
}

/** Deliver a notice according to the stored rule of `event` (optionally overridden). Never throws. */
export async function dispatchNotice(event: string, notice: EventNotice, override?: Partial<Rule>): Promise<{ users: number; panel: number; email: number }> {
  const stats = { users: 0, panel: 0, email: 0 };
  try {
    const r = { ...getRules()[event], ...(override ?? {}) };
    if (!r || !r.enabled || (!r.panel && !r.email)) return stats;
    const ids = new Set<number>();
    if (r.super_admin) for (const u of all<{ id: number }>("SELECT id FROM users WHERE role = 'super_admin' AND status = 'active'")) ids.add(u.id);
    if (r.reseller && notice.resellerId) ids.add(notice.resellerId);
    if (r.owner && notice.ownerId) ids.add(notice.ownerId);
    for (const id of ids) {
      const user = get<UserRow>("SELECT * FROM users WHERE id = ? AND status = 'active'", id);
      if (!user) continue;
      stats.users++;
      const title = pickMsg(notice.title, user.locale);
      const body = pickMsg(notice.body, user.locale);
      if (r.panel) {
        notify(user.id, { level: notice.level, title, body, link: notice.link ?? null });
        stats.panel++;
      }
      if (r.email && user.email) {
        const res = await sendMail({
          to: user.email,
          subject: title,
          text: `${body}${notice.link ? `\n\n${notice.link}` : ''}`,
          html: mailLayout(title, `<p>${escapeHtml(body)}</p>`),
        });
        if (res.status !== 'failed') stats.email++;
      }
    }
  } catch (err) {
    console.error('[settings] notification dispatch failed', err);
  }
  return stats;
}
