/**
 * In-app notifications and outgoing system email.
 *
 *   notify(userId, { level: 'warning', title: 'Disk hampir penuh', body: '...', link: '/hosting/3/disk' })
 *   notifyStaff({ ... })                      // every super admin
 *   await sendMail({ to, subject, text, html })
 *
 * Email goes through the transport configured in Settings > Email. With the default
 * "outbox" transport messages are stored (and visible to the super admin) but not sent.
 */
import nodemailer from 'nodemailer';
import { all, insert, run } from './db.ts';
import { getSetting, type MailSettings } from './settings.ts';
import { sqlDate } from './util.ts';

export type Level = 'info' | 'success' | 'warning' | 'danger';

export interface NotificationInput {
  level?: Level;
  title: string;
  body?: string;
  link?: string | null;
}

export function notify(userId: number, n: NotificationInput) {
  insert('notifications', {
    user_id: userId,
    level: n.level ?? 'info',
    title: n.title,
    body: n.body ?? '',
    link: n.link ?? null,
  });
}

export function notifyStaff(n: NotificationInput, roles: ('super_admin' | 'admin')[] = ['super_admin']) {
  const users = all<{ id: number }>(
    `SELECT id FROM users WHERE role IN (${roles.map(() => '?').join(',')}) AND status = 'active'`,
    ...roles,
  );
  for (const u of users) notify(u.id, n);
}

export interface MailInput {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

export async function sendMail(mail: MailInput): Promise<{ id: number; status: string }> {
  const settings = getSetting<MailSettings>('mail');
  const id = insert('mail_outbox', {
    to_address: mail.to,
    subject: mail.subject,
    body_text: mail.text,
    body_html: mail.html ?? null,
    status: 'queued',
  });
  if (settings.transport === 'outbox') {
    run(`UPDATE mail_outbox SET status = 'simulated', sent_at = ? WHERE id = ?`, sqlDate(), id);
    return { id, status: 'simulated' };
  }
  try {
    const transport =
      settings.transport === 'sendmail'
        ? nodemailer.createTransport({ sendmail: true, newline: 'unix', path: '/usr/sbin/sendmail' })
        : nodemailer.createTransport({
            host: settings.smtp_host,
            port: settings.smtp_port,
            secure: settings.smtp_secure,
            auth: settings.smtp_user ? { user: settings.smtp_user, pass: settings.smtp_pass } : undefined,
          });
    await transport.sendMail({
      from: `"${settings.from_name}" <${settings.from_address}>`,
      to: mail.to,
      subject: mail.subject,
      text: mail.text,
      html: mail.html,
    });
    run(`UPDATE mail_outbox SET status = 'sent', sent_at = ? WHERE id = ?`, sqlDate(), id);
    return { id, status: 'sent' };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    run(`UPDATE mail_outbox SET status = 'failed', error = ? WHERE id = ?`, message, id);
    return { id, status: 'failed' };
  }
}

/** Minimal branded HTML wrapper for system emails. */
export function mailLayout(title: string, bodyHtml: string): string {
  const b = getSetting('branding');
  return `<!doctype html><html><body style="margin:0;background:#f4f6fa;font-family:Segoe UI,Arial,sans-serif;color:#17263a">
<div style="max-width:560px;margin:24px auto;background:#fff;border-radius:12px;overflow:hidden;border:1px solid #dce3eb">
<div style="background:#14263e;color:#fff;padding:18px 24px;font-size:18px;font-weight:700">${escapeHtml(b.panel_name)}</div>
<div style="padding:24px"><h2 style="margin:0 0 12px;font-size:20px">${escapeHtml(title)}</h2>${bodyHtml}</div>
<div style="padding:16px 24px;font-size:12px;color:#5b6b7f;border-top:1px solid #eef2f6">${escapeHtml(b.company_name)}</div>
</div></body></html>`;
}

export function escapeHtml(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
