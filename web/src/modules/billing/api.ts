import { formatDate, formatIDR } from '@/lib/format';
import { t } from '@/lib/i18n';
import type { Tone } from '@/components/ui';

export type DisplayStatus = 'draft' | 'unpaid' | 'partial' | 'overdue' | 'paid' | 'cancelled' | 'refunded';

export interface Party {
  name?: string;
  username?: string;
  email?: string;
  company?: string;
  address?: string;
  phone?: string;
  company_name?: string;
  legal_address?: string;
  npwp?: string;
}

export interface InvoiceItem {
  id?: number;
  description: string;
  quantity: number;
  unit_price: number;
  amount?: number;
}

export interface BankAccount {
  id?: number;
  bank: string;
  account_number: string;
  account_name: string;
  branch?: string | null;
  note?: string | null;
  active?: boolean;
}

export interface PaymentInfo {
  company_name: string;
  email: string;
  phone: string;
  instructions: string;
  bank_accounts: BankAccount[];
  has_qris: boolean;
  qris_url?: string | null;
  methods?: string[];
}

export interface Payment {
  id: number;
  invoice_id: number;
  invoice_number?: string;
  invoice_total?: number;
  customer_name?: string;
  account_id?: number | null;
  kind: 'payment' | 'refund';
  status: 'pending' | 'confirmed' | 'rejected' | 'cancelled';
  amount: number;
  method: string;
  reference?: string | null;
  sender_name?: string | null;
  bank?: string | null;
  paid_date?: string | null;
  note?: string | null;
  has_proof: boolean;
  proof_name?: string | null;
  proof_mime?: string | null;
  proof_size?: number | null;
  reject_reason?: string | null;
  reviewed_at?: string | null;
  created_at: string;
}

export interface Invoice {
  id: number;
  number: string;
  kind: 'manual' | 'renewal';
  status: string;
  display_status: DisplayStatus;
  customer: { id: number; name: string; username: string; email?: string };
  account: { id: number; username: string; primary_domain: string } | null;
  reseller_id: number | null;
  subtotal: number;
  discount: number;
  tax_rate: number;
  tax_inclusive: boolean;
  tax_label: string;
  tax: number;
  total: number;
  amount_paid: number;
  refunded: number;
  balance: number;
  issue_date: string;
  due_date: string;
  days_overdue: number;
  paid_at: string | null;
  cancelled_at: string | null;
  cancel_reason: string | null;
  period_start: string | null;
  period_end: string | null;
  billing_cycle: string | null;
  notes: string | null;
  bill_from: Party;
  bill_to: Party;
  pending_proofs: number;
  created_at: string;
  items?: InvoiceItem[];
  payments?: Payment[];
  payment_info?: PaymentInfo;
  print_url?: string;
  internal_notes?: string | null;
  suspend_exempt?: boolean;
  applied?: boolean;
  reminders?: { kind: string; threshold: number; sent_at: string }[];
  log?: { action: string; message: string; created_at: string }[];
}

export interface Summary {
  unpaid_count: number;
  unpaid_total: number;
  overdue_count: number;
  overdue_total: number;
  outstanding_total: number;
  paid_count: number;
  paid_total: number;
  pending_proofs: number;
  next_invoice: Invoice | null;
}

export interface MonthRow {
  month: string;
  invoiced_count: number;
  invoiced_total: number;
  paid_total: number;
  refunded_total: number;
  net_total: number;
  tax_total: number;
}

export interface AutomationReport {
  today: string;
  dry_run: boolean;
  renewals: { account_id: number; username: string; period_start: string; period_end: string; total: number; invoice_number: string }[];
  reminders: { invoice_id: number; number: string; kind: string; days: number }[];
  suspended: { account_id: number; username: string; invoice_number: string; days_overdue: number }[];
  terminated: { account_id: number; username: string; invoice_number: string; days_overdue: number }[];
  warnings: string[];
}

export const STATUS_META: Record<DisplayStatus, { tone: Tone; label: () => string }> = {
  draft: { tone: 'neutral', label: () => t('Draf', 'Draft') },
  unpaid: { tone: 'info', label: () => t('Belum dibayar', 'Unpaid') },
  partial: { tone: 'warning', label: () => t('Dibayar sebagian', 'Partly paid') },
  overdue: { tone: 'danger', label: () => t('Lewat jatuh tempo', 'Overdue') },
  paid: { tone: 'success', label: () => t('Lunas', 'Paid') },
  cancelled: { tone: 'neutral', label: () => t('Dibatalkan', 'Cancelled') },
  refunded: { tone: 'warning', label: () => t('Dikembalikan', 'Refunded') },
};

export function statusFilterOptions(staff: boolean) {
  return [
    { value: '', label: t('Semua status', 'All statuses') },
    ...(staff ? [{ value: 'draft', label: t('Draf', 'Draft') }] : [{ value: 'open', label: t('Perlu dibayar', 'Needs payment') }]),
    { value: 'unpaid', label: t('Belum dibayar', 'Unpaid') },
    { value: 'overdue', label: t('Lewat jatuh tempo', 'Overdue') },
    { value: 'partial', label: t('Dibayar sebagian', 'Partly paid') },
    { value: 'pending_proof', label: t('Menunggu verifikasi', 'Awaiting verification') },
    { value: 'paid', label: t('Lunas', 'Paid') },
    { value: 'cancelled', label: t('Dibatalkan', 'Cancelled') },
    { value: 'refunded', label: t('Dikembalikan', 'Refunded') },
  ];
}

export function methodOptions() {
  return [
    { value: 'bank_transfer', label: t('Transfer bank', 'Bank transfer') },
    { value: 'qris', label: 'QRIS' },
    { value: 'ewallet', label: t('Dompet digital', 'E-wallet') },
    { value: 'cash', label: t('Tunai', 'Cash') },
    { value: 'other', label: t('Lainnya', 'Other') },
  ];
}

export function methodLabel(m: string): string {
  return methodOptions().find((o) => o.value === m)?.label ?? m;
}

export function cycleLabel(c: string | null | undefined): string {
  switch (c) {
    case 'monthly': return t('Bulanan', 'Monthly');
    case 'quarterly': return t('3 bulan', 'Quarterly');
    case 'semiannually': return t('6 bulan', 'Semi-annual');
    case 'yearly':
    case 'annually': return t('Tahunan', 'Yearly');
    case 'biennially': return t('2 tahun', '2 years');
    default: return c || '—';
  }
}

/** Client-side preview of the totals (server stays the source of truth). */
export function computeTotals(items: { quantity: number | string; unit_price: number | string }[], discount: number, taxEnabled: boolean, rate: number, inclusive: boolean) {
  const subtotal = items.reduce((s, i) => s + (Number(i.quantity) || 0) * (Number(i.unit_price) || 0), 0);
  const base = Math.max(0, subtotal - (Number(discount) || 0));
  if (!taxEnabled || !rate) return { subtotal, base, tax: 0, total: base };
  if (inclusive) return { subtotal, base, tax: Math.round((base * rate) / (100 + rate)), total: base };
  const tax = Math.round((base * rate) / 100);
  return { subtotal, base, tax, total: base + tax };
}

export function proofUrl(paymentId: number, inline: boolean) {
  return `/api/billing/payments/${paymentId}/proof${inline ? '?inline=1' : ''}`;
}

export function printUrl(invoiceId: number, opts: { print?: boolean; download?: boolean } = {}) {
  const q = [opts.print ? 'print=1' : '', opts.download ? 'download=1' : ''].filter(Boolean).join('&');
  return `/api/billing/invoices/${invoiceId}/print${q ? `?${q}` : ''}`;
}

/** English count + noun with singular/plural (Indonesian needs no plural). */
export const pl = (n: number | string, one: string, many: string) => `${n} ${Number(n) === 1 ? one : many}`;

type Problem = { id: string; en: string } | undefined;

/** Client-side check of invoice lines; keys match the server's `items.N.field` error keys. */
export function validateItems(items: { description: string; quantity: number | string; unit_price: number | string }[]): Record<string, Problem> {
  const out: Record<string, Problem> = {};
  items.forEach((it, i) => {
    if (!String(it.description ?? '').trim()) out[`items.${i}.description`] = { id: 'Isi deskripsi item.', en: 'Enter a description.' };
    const q = Number(it.quantity);
    if (it.quantity === '' || !Number.isInteger(q) || q < 1 || q > 9999) out[`items.${i}.quantity`] = { id: 'Isi 1-9999.', en: 'Enter 1-9999.' };
    const p = Number(it.unit_price);
    if (it.unit_price === '' || !Number.isInteger(p) || p < 0) out[`items.${i}.unit_price`] = { id: 'Isi harga dalam rupiah bulat.', en: 'Enter a whole-rupiah price.' };
  });
  return out;
}

/** Validate an amount field against 1..max (whole rupiah). */
export function amountProblem(value: number | string, max?: number): Problem {
  const n = Number(value);
  if (value === '' || !Number.isInteger(n) || n < 1) return { id: 'Isi jumlah dalam rupiah bulat, minimal Rp 1.', en: 'Enter a whole-rupiah amount of at least Rp 1.' };
  if (max != null && n > max) return { id: `Maksimal ${formatIDR(max)}.`, en: `At most ${formatIDR(max)}.` };
  return undefined;
}

/** First error for a field, including nested server keys such as `reminders_before.0`. */
export function fieldError(errors: Record<string, string | undefined>, key: string): string | undefined {
  if (errors[key]) return errors[key];
  const k = Object.keys(errors).find((x) => (x.startsWith(`${key}.`) || x.startsWith(`${key}[`)) && errors[x]);
  return k ? errors[k] : undefined;
}

const LOG_LABELS: Record<string, { tone: Tone; label: () => string }> = {
  reminder: { tone: 'info', label: () => t('Pengingat', 'Reminder') },
  'invoice.renewal': { tone: 'info', label: () => t('Perpanjangan', 'Renewal') },
  'invoice.paid': { tone: 'success', label: () => t('Lunas', 'Paid') },
  'invoice.cancelled': { tone: 'neutral', label: () => t('Dibatalkan', 'Cancelled') },
  'invoice.refunded': { tone: 'warning', label: () => t('Pengembalian dana', 'Refund') },
  'account.suspended': { tone: 'danger', label: () => t('Ditangguhkan', 'Suspended') },
  'account.unsuspended': { tone: 'success', label: () => t('Diaktifkan kembali', 'Reactivated') },
  'terminate.warning': { tone: 'warning', label: () => t('Peringatan hapus', 'Deletion warning') },
  'account.terminated': { tone: 'danger', label: () => t('Akun dihapus', 'Account deleted') },
  'automation.run': { tone: 'neutral', label: () => t('Otomatisasi', 'Automation') },
  'automation.error': { tone: 'danger', label: () => t('Otomatisasi gagal', 'Automation failed') },
  'archive.failed': { tone: 'danger', label: () => t('Arsip gagal', 'Archive failed') },
};

export function logLabel(action: string): { tone: Tone; label: string } {
  const m = LOG_LABELS[action];
  return m ? { tone: m.tone, label: m.label() } : { tone: 'neutral', label: action };
}

/** Turn a billing_log row (machine-style message) into a readable, bilingual sentence. */
export function logText(action: string, message: string): string {
  const msg = message ?? '';
  let r: RegExpMatchArray | null;
  switch (action) {
    case 'reminder':
      if ((r = msg.match(/^(before|after) (\d+)$/))) {
        return r[1] === 'before'
          ? t(`Pengingat terkirim, ${r[2]} hari sebelum jatuh tempo`, `Reminder sent, ${pl(r[2], 'day', 'days')} before the due date`)
          : t(`Pengingat terkirim, ${r[2]} hari setelah jatuh tempo`, `Reminder sent, ${pl(r[2], 'day', 'days')} after the due date`);
      }
      break;
    case 'invoice.renewal':
      if ((r = msg.match(/^(\S+) (\S+) (\d{4}-\d\d-\d\d)\.\.(\d{4}-\d\d-\d\d)$/))) {
        return t(`Tagihan perpanjangan ${r[1]} dibuat untuk ${r[2]} (${formatDate(r[3])} – ${formatDate(r[4])})`, `Renewal invoice ${r[1]} created for ${r[2]} (${formatDate(r[3])} – ${formatDate(r[4])})`);
      }
      break;
    case 'invoice.paid':
      if ((r = msg.match(/^(\S+) lunas(?:, jatuh tempo -> (\d{4}-\d\d-\d\d))?$/))) {
        return r[2]
          ? t(`${r[1]} lunas, masa aktif diperpanjang sampai ${formatDate(r[2])}`, `${r[1]} paid, renewed until ${formatDate(r[2])}`)
          : t(`${r[1]} lunas`, `${r[1]} paid`);
      }
      break;
    case 'invoice.cancelled':
      return msg ? t(`Tagihan dibatalkan: ${msg}`, `Invoice cancelled: ${msg}`) : t('Tagihan dibatalkan', 'Invoice cancelled');
    case 'invoice.refunded':
      if ((r = msg.match(/^(\d+) - ([\s\S]*)$/))) return t(`Dana ${formatIDR(Number(r[1]))} dikembalikan: ${r[2]}`, `${formatIDR(Number(r[1]))} refunded: ${r[2]}`);
      break;
    case 'account.suspended':
      if ((r = msg.match(/^(\S+) ditangguhkan: (\S+) terlambat (\d+) hari$/))) return t(`Akun ${r[1]} ditangguhkan karena ${r[2]} terlambat ${r[3]} hari`, `Account ${r[1]} suspended: ${r[2]} is ${pl(r[3], 'day', 'days')} late`);
      break;
    case 'account.terminated':
      if ((r = msg.match(/^(\S+) dihapus: (\S+) terlambat (\d+) hari$/))) return t(`Akun ${r[1]} dihapus karena ${r[2]} terlambat ${r[3]} hari`, `Account ${r[1]} deleted: ${r[2]} is ${pl(r[3], 'day', 'days')} late`);
      break;
    case 'account.unsuspended':
      if ((r = msg.match(/^(\S+) diaktifkan kembali/))) return t(`Akun ${r[1]} diaktifkan kembali setelah pembayaran`, `Account ${r[1]} reactivated after payment`);
      break;
    case 'terminate.warning':
      if ((r = msg.match(/^(\d+) hari lagi$/))) return t(`Peringatan penghapusan dikirim, ${r[1]} hari lagi`, `Deletion warning sent, ${pl(r[1], 'day', 'days')} left`);
      break;
    case 'automation.run':
      if ((r = msg.match(/renewals=(\d+) reminders=(\d+) suspended=(\d+) terminated=(\d+)/))) {
        return t(`${r[1]} tagihan perpanjangan, ${r[2]} pengingat, ${r[3]} akun ditangguhkan, ${r[4]} akun dihapus`, `${r[1]} renewal invoices, ${r[2]} reminders, ${pl(r[3], 'account', 'accounts')} suspended, ${pl(r[4], 'account', 'accounts')} deleted`);
      }
      break;
    case 'automation.error':
      return t(`Otomatisasi gagal: ${msg}`, `Automation failed: ${msg}`);
    case 'archive.failed':
      return t(`Arsip HTML tagihan gagal disimpan: ${msg}`, `Could not save the invoice HTML archive: ${msg}`);
  }
  return msg || logLabel(action).label;
}
