/**
 * Helpers of the `me` module that other modules may import.
 *
 *   import { shouldEmail } from '../me/service.ts';
 *   if (shouldEmail(userId, 'billing')) await sendMail(...)
 */
import { get } from '../../core/db.ts';
import type { Msg } from '../../core/http.ts';

export const NOTIFICATION_CATEGORIES = ['security', 'billing', 'tickets', 'account', 'system'] as const;
export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];

export const CATEGORY_LABELS: Record<NotificationCategory, { label: Msg; description: Msg }> = {
  security: {
    label: { id: 'Keamanan', en: 'Security' },
    description: { id: 'Login baru, perubahan kata sandi, 2FA, dan token API. Selalu dikirim.', en: 'New sign-ins, password, 2FA and API token changes. Always sent.' },
  },
  billing: {
    label: { id: 'Tagihan', en: 'Billing' },
    description: { id: 'Invoice baru, pengingat jatuh tempo, dan bukti pembayaran.', en: 'New invoices, due-date reminders and payment receipts.' },
  },
  tickets: {
    label: { id: 'Tiket bantuan', en: 'Support tickets' },
    description: { id: 'Balasan dan perubahan status tiket bantuan Anda.', en: 'Replies and status changes on your support tickets.' },
  },
  account: {
    label: { id: 'Akun hosting', en: 'Hosting account' },
    description: { id: 'Penangguhan, pembaruan paket, kuota hampir penuh, dan sertifikat SSL.', en: 'Suspension, package changes, quota warnings and SSL certificates.' },
  },
  system: {
    label: { id: 'Sistem & pengumuman', en: 'System & announcements' },
    description: { id: 'Pemeliharaan terjadwal, gangguan layanan, dan pengumuman penyedia.', en: 'Scheduled maintenance, incidents and provider announcements.' },
  },
};

/** The security category cannot be switched off. */
export const LOCKED_CATEGORIES: ReadonlySet<string> = new Set(['security']);

/** Does this user want an e-mail for this notification category? (default: yes) */
export function shouldEmail(userId: number, category: NotificationCategory | string): boolean {
  if (LOCKED_CATEGORIES.has(category)) return true;
  const row = get<{ email: number }>('SELECT email FROM me_notification_prefs WHERE user_id = ? AND category = ?', userId, category);
  return row ? !!row.email : true;
}

export interface DeviceInfo {
  browser: string;
  os: string;
  device: 'desktop' | 'mobile' | 'tablet' | 'api' | 'unknown';
  label: string;
}

/** Tiny user-agent parser — good enough for a "Chrome on Windows" label. */
export function parseUserAgent(ua: string | null | undefined): DeviceInfo {
  const s = String(ua ?? '');
  if (!s) return { browser: '', os: '', device: 'unknown', label: '' };
  if (/^(curl|wget|python|postman|insomnia|go-http|node|axios|okhttp|php|guzzle|java)/i.test(s) || /x-kp-client/i.test(s)) {
    const name = s.split(/[\/ ]/)[0].slice(0, 30);
    return { browser: name, os: '', device: 'api', label: name };
  }
  let browser = 'Browser';
  if (/Edg(e|A|iOS)?\//.test(s)) browser = 'Edge';
  else if (/OPR\/|Opera/.test(s)) browser = 'Opera';
  else if (/SamsungBrowser/.test(s)) browser = 'Samsung Internet';
  else if (/Firefox|FxiOS/.test(s)) browser = 'Firefox';
  else if (/Chrome|CriOS/.test(s)) browser = 'Chrome';
  else if (/Safari/.test(s)) browser = 'Safari';
  let os = '';
  if (/Windows NT/.test(s)) os = 'Windows';
  else if (/Android/.test(s)) os = 'Android';
  else if (/iPhone|iPad|iPod/.test(s)) os = 'iOS';
  else if (/Mac OS X|Macintosh/.test(s)) os = 'macOS';
  else if (/CrOS/.test(s)) os = 'ChromeOS';
  else if (/Linux|X11/.test(s)) os = 'Linux';
  const device: DeviceInfo['device'] = /iPad|Tablet/.test(s) ? 'tablet' : /Mobile|iPhone|Android/.test(s) ? 'mobile' : 'desktop';
  return { browser, os, device, label: os ? `${browser} · ${os}` : browser };
}
