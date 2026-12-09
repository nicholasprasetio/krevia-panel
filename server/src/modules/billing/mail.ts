/** Customer / seller notifications of the billing module (in-app + email, in the recipient's language). */
import { get } from '../../core/db.ts';
import { escapeHtml, mailLayout, notify, notifyStaff, sendMail, type Level } from '../../core/notify.ts';
import { getSetting } from '../../core/settings.ts';
import type { UserRow } from '../../core/types.ts';
import { billingSettings, rp } from './util.ts';
import type { InvoiceRow } from './view.ts';

export type MailKind =
  | 'issued'
  | 'reminder_before'
  | 'reminder_after'
  | 'paid'
  | 'cancelled'
  | 'refunded'
  | 'suspended'
  | 'unsuspended'
  | 'terminate_warning'
  | 'proof_rejected';

interface Extra {
  days?: number;
  reason?: string;
  amount?: number;
}

function compose(kind: MailKind, inv: InvoiceRow, locale: 'id' | 'en', x: Extra): { level: Level; title: string; body: string } {
  const p = (id: string, en: string) => (locale === 'en' ? en : id);
  const s = billingSettings();
  const acc = inv.account_username ? `${inv.account_username}${inv.account_domain ? ` (${inv.account_domain})` : ''}` : '';
  const n = inv.number;
  switch (kind) {
    case 'issued':
      return {
        level: 'info',
        title: p(`Tagihan baru ${n}`, `New invoice ${n}`),
        body: p(`Tagihan ${n} sebesar ${rp(inv.total)} akan jatuh tempo pada ${inv.due_date}. Anda bisa membayar lewat transfer bank atau QRIS, lalu unggah bukti pembayaran di panel.`, `Invoice ${n} for ${rp(inv.total)} is due on ${inv.due_date}. Pay by bank transfer or QRIS, then upload the proof of payment in the panel.`),
      };
    case 'reminder_before': {
      const d = x.days ?? 0;
      return {
        level: 'warning',
        title: p(d === 0 ? `Tagihan ${n} jatuh tempo hari ini` : `Tagihan ${n} jatuh tempo ${d} hari lagi`, d === 0 ? `Invoice ${n} is due today` : `Invoice ${n} is due in ${d} days`),
        body: p(`Mohon bayar ${rp(inv.total - inv.amount_paid)} sebelum ${inv.due_date} agar layanan Anda tidak terganggu.`, `Please pay ${rp(inv.total - inv.amount_paid)} before ${inv.due_date} to avoid any interruption.`),
      };
    }
    case 'reminder_after': {
      const d = x.days ?? 1;
      const left = Math.max(0, s.suspend_after_days - d);
      const warn = s.auto_suspend ? p(` Layanan akan ditangguhkan otomatis ${left > 0 ? `dalam ${left} hari` : 'dalam waktu dekat'} jika belum dibayar.`, ` The service will be suspended automatically ${left > 0 ? `in ${left} days` : 'soon'} if it stays unpaid.`) : '';
      return {
        level: 'danger',
        title: p(`Tagihan ${n} terlambat ${d} hari`, `Invoice ${n} is ${d} days overdue`),
        body: p(`Tagihan ${n} sebesar ${rp(inv.total - inv.amount_paid)} sudah lewat jatuh tempo (${inv.due_date}).${warn}`, `Invoice ${n} for ${rp(inv.total - inv.amount_paid)} passed its due date (${inv.due_date}).${warn}`),
      };
    }
    case 'paid':
      return { level: 'success', title: p(`Pembayaran ${n} diterima`, `Payment for ${n} received`), body: p(`Terima kasih! Pembayaran tagihan ${n} sebesar ${rp(inv.total)} sudah kami konfirmasi.`, `Thank you! Your payment of ${rp(inv.total)} for invoice ${n} has been confirmed.`) };
    case 'cancelled':
      return { level: 'info', title: p(`Tagihan ${n} dibatalkan`, `Invoice ${n} cancelled`), body: p(`Tagihan ${n} dibatalkan.${x.reason ? ` Alasan: ${x.reason}` : ''} Anda tidak perlu membayarnya.`, `Invoice ${n} was cancelled.${x.reason ? ` Reason: ${x.reason}` : ''} You do not need to pay it.`) };
    case 'refunded':
      return { level: 'info', title: p(`Pengembalian dana ${n}`, `Refund for ${n}`), body: p(`Dana sebesar ${rp(x.amount ?? 0)} untuk tagihan ${n} dikembalikan.${x.reason ? ` Catatan: ${x.reason}` : ''}`, `A refund of ${rp(x.amount ?? 0)} was issued for invoice ${n}.${x.reason ? ` Note: ${x.reason}` : ''}`) };
    case 'suspended':
      return { level: 'danger', title: p(`Layanan ${acc} ditangguhkan`, `Service ${acc} suspended`), body: p(`Layanan ${acc} ditangguhkan karena tagihan ${n} belum dibayar. Layanan aktif kembali otomatis setelah pembayaran dikonfirmasi.`, `Service ${acc} was suspended because invoice ${n} is unpaid. It will be reactivated automatically once payment is confirmed.`) };
    case 'unsuspended':
      return { level: 'success', title: p(`Layanan ${acc} aktif kembali`, `Service ${acc} reactivated`), body: p(`Pembayaran ${n} sudah dikonfirmasi dan layanan ${acc} sudah aktif kembali.`, `Payment for ${n} was confirmed and service ${acc} is active again.`) };
    case 'terminate_warning':
      return { level: 'danger', title: p(`Akun ${acc} akan dihapus`, `Account ${acc} will be deleted`), body: p(`Tagihan ${n} belum dibayar. Akun ${acc} beserta seluruh datanya akan dihapus permanen dalam ${x.days ?? 0} hari jika tidak dibayar.`, `Invoice ${n} is unpaid. Account ${acc} and all its data will be deleted permanently in ${x.days ?? 0} days unless it is paid.`) };
    case 'proof_rejected':
      return { level: 'warning', title: p(`Bukti pembayaran ${n} ditolak`, `Proof of payment for ${n} rejected`), body: p(`Bukti pembayaran untuk tagihan ${n} belum dapat kami terima.${x.reason ? ` Alasan: ${x.reason}` : ''} Silakan unggah ulang bukti yang benar.`, `We could not accept the proof of payment for invoice ${n}.${x.reason ? ` Reason: ${x.reason}` : ''} Please upload a correct proof.`) };
  }
}

/** In-app notification + (optional) email to the invoice's customer. Never throws. */
export async function notifyCustomer(inv: InvoiceRow, kind: MailKind, extra: Extra = {}): Promise<void> {
  try {
    if (!inv.customer_id) return;
    const user = get<UserRow>('SELECT * FROM users WHERE id = ?', inv.customer_id);
    if (!user) return;
    const msg = compose(kind, inv, user.locale === 'en' ? 'en' : 'id', extra);
    notify(user.id, { level: msg.level, title: msg.title, body: msg.body, link: `/account/billing/${inv.id}` });
    if (billingSettings().send_emails && user.email) {
      const host = getSetting<{ hostname?: string }>('server', {}).hostname;
      const link = host ? `https://${host}/account/billing/${inv.id}` : '';
      const html = mailLayout(msg.title, `<p>${escapeHtml(msg.body)}</p>${link ? `<p><a href="${escapeHtml(link)}">${escapeHtml(link)}</a></p>` : ''}`);
      await sendMail({ to: user.email, subject: msg.title, text: `${msg.body}${link ? `\n\n${link}` : ''}`, html });
    }
  } catch {
    /* notifications must never break billing */
  }
}

/** Tell the seller (reseller, or the super admins for the server owner's own customers). */
export function notifySeller(inv: InvoiceRow, title: string, body: string, level: Level = 'info') {
  try {
    const link = `/admin/billing/invoices/${inv.id}`;
    if (inv.reseller_id) notify(inv.reseller_id, { level, title, body, link });
    else notifyStaff({ level, title, body, link });
  } catch {
    /* ignore */
  }
}
