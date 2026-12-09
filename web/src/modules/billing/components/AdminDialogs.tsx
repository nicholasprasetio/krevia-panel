import { Ban, Check, CircleDollarSign, Plus, RotateCcw, Trash2, X } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Button, confirm, FormDialog, FormField, IconButton, Input, Select, Textarea, type ActionItem } from '@/components/ui';
import { formatDate, formatIDR } from '@/lib/format';
import { t } from '@/lib/i18n';
import { adminPath } from '@/lib/modules';
import { useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { amountProblem, methodOptions, type Invoice, type InvoiceItem, type Payment } from '../api';
import { ProofPreview } from './common';
import { todayJakarta } from './ProofDialog';

export const BILLING_INVALIDATE = ['/api/admin/billing', '/api/accounts'];
const emptyBody = () => ({});

interface InvDlg { invoice: Invoice; onClose: () => void; onDone?: () => void }

function doneToast(res: { extended_to?: string | null; unsuspended?: boolean }, base: { id: string; en: string }) {
  const bits: string[] = [];
  const bitsEn: string[] = [];
  if (res?.extended_to) { bits.push(`masa aktif diperpanjang sampai ${formatDate(res.extended_to)}`); bitsEn.push(`renewed until ${formatDate(res.extended_to)}`); }
  if (res?.unsuspended) { bits.push('akun diaktifkan kembali'); bitsEn.push('account reactivated'); }
  return { id: bits.length ? `${base.id}, ${bits.join(', ')}` : base.id, en: bitsEn.length ? `${base.en}, ${bitsEn.join(', ')}` : base.en };
}

export function MarkPaidDialog({ invoice, onClose, onDone }: InvDlg) {
  const form = useForm({ amount: invoice.balance, method: 'bank_transfer', reference: '', sender_name: '', bank: '', paid_date: todayJakarta(), note: '' }, {
    validate: (v) => ({
      amount: amountProblem(v.amount, invoice.balance),
      paid_date: !!v.paid_date && v.paid_date > todayJakarta() && { id: 'Tanggal bayar tidak boleh di masa depan.', en: 'The payment date cannot be in the future.' },
    }),
  });
  const m = useApiMutation<Record<string, unknown>, { extended_to?: string | null; unsuspended?: boolean }>({
    url: `/api/admin/billing/invoices/${invoice.id}/mark-paid`, invalidate: BILLING_INVALIDATE, errorToast: false,
    success: (res) => doneToast(res, { id: `Berhasil mencatat pembayaran ${invoice.number}`, en: `Payment for ${invoice.number} recorded` }),
  });
  return (
    <FormDialog open onOpenChange={(v) => !v && onClose()} icon={CircleDollarSign} size="lg"
      title={t(`Tandai ${invoice.number} sudah dibayar`, `Mark ${invoice.number} as paid`)}
      description={t('Catat pembayaran yang sudah Anda terima. Masa aktif layanan diperpanjang dan akun yang ditangguhkan karena tagihan diaktifkan kembali.', 'Record a payment you received. The service is renewed and an account suspended for non-payment is reactivated.')}
      submitLabel={t('Catat pembayaran', 'Record payment')} submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        const body: Record<string, unknown> = { amount: Number(v.amount), method: v.method };
        for (const k of ['reference', 'sender_name', 'bank', 'paid_date', 'note'] as const) if (v[k]) body[k] = v[k];
        await m.mutateAsync(body);
        onDone?.();
        onClose();
      })}>
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField label={t('Jumlah diterima', 'Amount received')} error={form.errors.amount} hint={t(`Sisa tagihan ${formatIDR(invoice.balance)}. Isi lebih kecil untuk pembayaran sebagian.`, `Balance ${formatIDR(invoice.balance)}. Enter less for a partial payment.`)}>
          <Input type="number" min={1} max={invoice.balance} prefix="Rp" {...form.bind('amount')} />
        </FormField>
        <FormField label={t('Tanggal bayar', 'Payment date')} error={form.errors.paid_date}><Input type="date" max={todayJakarta()} {...form.bind('paid_date')} /></FormField>
        <FormField label={t('Metode', 'Method')} error={form.errors.method}><Select options={methodOptions()} {...form.bind('method')} /></FormField>
        <FormField label={t('Bank', 'Bank')} error={form.errors.bank} optional><Input {...form.bind('bank')} /></FormField>
        <FormField label={t('Nama pengirim', 'Sender name')} error={form.errors.sender_name} optional><Input {...form.bind('sender_name')} /></FormField>
        <FormField label={t('No. referensi', 'Reference no.')} error={form.errors.reference} optional><Input {...form.bind('reference')} /></FormField>
        <div className="sm:col-span-2"><FormField label={t('Catatan', 'Note')} error={form.errors.note} optional><Textarea rows={2} {...form.bind('note')} /></FormField></div>
      </div>
    </FormDialog>
  );
}

export function CancelInvoiceDialog({ invoice, onClose, onDone }: InvDlg) {
  const form = useForm({ reason: '' });
  const m = useApiMutation({ url: `/api/admin/billing/invoices/${invoice.id}/cancel`, invalidate: BILLING_INVALIDATE, errorToast: false, success: { id: `Berhasil membatalkan ${invoice.number}`, en: `${invoice.number} cancelled` } });
  return (
    <FormDialog open onOpenChange={(v) => !v && onClose()} icon={Ban} tone="danger" danger
      title={t(`Batalkan ${invoice.number}?`, `Cancel ${invoice.number}?`)}
      description={t('Tagihan dibatalkan dan pelanggan diberi tahu. Bukti pembayaran yang masih menunggu ikut ditolak. Tagihan yang sudah dibatalkan tidak bisa diubah lagi.', 'The invoice is cancelled and the customer is notified. Pending payment proofs are rejected. A cancelled invoice cannot be edited again.')}
      submitLabel={t('Batalkan tagihan', 'Cancel invoice')} cancelLabel={t('Kembali', 'Back')} submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => { await m.mutateAsync(v.reason ? { reason: v.reason } : {}); onDone?.(); onClose(); })}>
      <FormField label={t('Alasan', 'Reason')} error={form.errors.reason} hint={t('Ditampilkan ke pelanggan.', 'Shown to the customer.')} optional><Textarea rows={3} autoFocus {...form.bind('reason')} /></FormField>
    </FormDialog>
  );
}

export function RefundDialog({ invoice, onClose, onDone }: InvDlg) {
  const refundable = Math.max(0, invoice.amount_paid - invoice.refunded);
  const form = useForm({ amount: refundable, reason: '', method: 'bank_transfer', reference: '' }, {
    validate: (v) => ({ amount: amountProblem(v.amount, refundable), reason: v.reason.trim().length < 3 && { id: 'Tulis alasan minimal 3 huruf.', en: 'Write a reason of at least 3 characters.' } }),
  });
  const m = useApiMutation({ url: `/api/admin/billing/invoices/${invoice.id}/refund`, invalidate: BILLING_INVALIDATE, errorToast: false, success: { id: 'Berhasil mencatat pengembalian dana', en: 'Refund recorded' } });
  return (
    <FormDialog open onOpenChange={(v) => !v && onClose()} icon={RotateCcw} tone="warning"
      title={t(`Catat pengembalian dana ${invoice.number}`, `Record a refund for ${invoice.number}`)}
      description={t('Ini hanya catatan. Masa aktif layanan tidak dikembalikan dan akun tidak ditangguhkan. Kirim uangnya sendiri lewat bank.', 'This is a note only. The renewal date is not reverted and the account is not suspended. Send the money yourself through your bank.')}
      submitLabel={t('Catat pengembalian', 'Record refund')} submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        await m.mutateAsync({ amount: Number(v.amount), reason: v.reason.trim(), method: v.method, ...(v.reference ? { reference: v.reference } : {}) });
        onDone?.(); onClose();
      })}>
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField label={t('Jumlah dikembalikan', 'Refund amount')} error={form.errors.amount} hint={t(`Maksimal ${formatIDR(refundable)}`, `At most ${formatIDR(refundable)}`)}><Input type="number" min={1} max={refundable} prefix="Rp" {...form.bind('amount')} /></FormField>
        <FormField label={t('Metode', 'Method')} error={form.errors.method}><Select options={methodOptions()} {...form.bind('method')} /></FormField>
        <div className="sm:col-span-2"><FormField label={t('Alasan', 'Reason')} error={form.errors.reason} required><Textarea rows={2} autoFocus {...form.bind('reason')} /></FormField></div>
        <FormField label={t('No. referensi', 'Reference no.')} error={form.errors.reference} optional><Input {...form.bind('reference')} /></FormField>
      </div>
    </FormDialog>
  );
}

interface PayDlg { payment: Payment; onClose: () => void }

export function ApprovePaymentDialog({ payment, onClose }: PayDlg) {
  const form = useForm({ amount: payment.amount, note: '' }, { validate: (v) => ({ amount: amountProblem(v.amount) }) });
  const m = useApiMutation<Record<string, unknown>, { extended_to?: string | null; unsuspended?: boolean }>({
    url: `/api/admin/billing/payments/${payment.id}/approve`, invalidate: BILLING_INVALIDATE, errorToast: false,
    success: (res) => doneToast(res, { id: 'Berhasil menyetujui pembayaran', en: 'Payment approved' }),
  });
  return (
    <FormDialog open onOpenChange={(v) => !v && onClose()} icon={Check} size="lg"
      title={t(`Setujui pembayaran ${payment.invoice_number ?? ''}`, `Approve payment ${payment.invoice_number ?? ''}`)}
      description={t('Periksa bukti transfer dan pastikan dana sudah masuk ke rekening Anda.', 'Check the transfer proof and make sure the money reached your account.')}
      submitLabel={t('Setujui pembayaran', 'Approve payment')} submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => { await m.mutateAsync({ amount: Number(v.amount), ...(v.note ? { note: v.note } : {}) }); onClose(); })}>
      <div className="grid gap-4">
        <ProofPreview payment={payment} />
        <div className="text-sm text-fg-muted">
          {payment.customer_name} · {payment.sender_name || '—'} {payment.bank ? `(${payment.bank})` : ''} {payment.reference ? `· ${payment.reference}` : ''}
        </div>
        <FormField label={t('Jumlah yang disetujui', 'Approved amount')} error={form.errors.amount} hint={t('Ubah bila jumlah di bukti berbeda dengan yang masuk.', 'Change it if the amount received differs from the proof.')}>
          <Input type="number" min={1} prefix="Rp" {...form.bind('amount')} />
        </FormField>
        <FormField label={t('Catatan', 'Note')} error={form.errors.note} optional><Textarea rows={2} {...form.bind('note')} /></FormField>
      </div>
    </FormDialog>
  );
}

export function RejectPaymentDialog({ payment, onClose }: PayDlg) {
  const form = useForm({ reason: '' }, { validate: (v) => ({ reason: v.reason.trim().length < 3 && { id: 'Tulis alasan minimal 3 huruf.', en: 'Write a reason of at least 3 characters.' } }) });
  const m = useApiMutation({ url: `/api/admin/billing/payments/${payment.id}/reject`, invalidate: BILLING_INVALIDATE, errorToast: false, success: { id: 'Berhasil menolak bukti pembayaran', en: 'Payment proof rejected' } });
  return (
    <FormDialog open onOpenChange={(v) => !v && onClose()} icon={X} tone="danger" danger
      title={t('Tolak bukti pembayaran?', 'Reject this payment proof?')}
      description={t('Pelanggan diberi tahu beserta alasannya dan boleh mengunggah bukti yang baru.', 'The customer is told why and may upload a new proof.')}
      submitLabel={t('Tolak bukti', 'Reject proof')} cancelLabel={t('Kembali', 'Back')} submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => { await m.mutateAsync({ reason: v.reason.trim() }); onClose(); })}>
      <FormField label={t('Alasan penolakan', 'Reason')} error={form.errors.reason} hint={t('Contoh: nominal tidak sesuai, foto buram.', 'Example: amount does not match, blurry photo.')} required><Textarea rows={3} autoFocus {...form.bind('reason')} /></FormField>
    </FormDialog>
  );
}

/** Line-item editor shared by the create form and the edit dialog. `errors` uses the server keys (`items.0.description`). */
export function ItemsEditor({ items, onChange, disabled, errors = {}, onClearError }: {
  items: InvoiceItem[]; onChange: (items: InvoiceItem[]) => void; disabled?: boolean;
  errors?: Record<string, string | undefined>; onClearError?: (key: string) => void;
}) {
  const set = (i: number, field: keyof InvoiceItem, value: unknown) => {
    onChange(items.map((it, idx) => (idx === i ? { ...it, [field]: value } : it)));
    if (errors[`items.${i}.${field}`]) onClearError?.(`items.${i}.${field}`);
  };
  const err = (i: number, f: string) => errors[`items.${i}.${f}`];
  const numVal = (v: string) => (v === '' ? ('' as unknown as number) : Number(v));
  return (
    <div className="grid gap-3">
      {items.map((it, i) => (
        <div key={i} className="grid gap-2 rounded-lg border border-line p-3 sm:grid-cols-[1fr_5.5rem_9rem_auto] sm:items-start sm:border-0 sm:p-0">
          <FormField label={<span className={i > 0 ? 'sm:sr-only' : undefined}>{t('Deskripsi', 'Description')}</span>} error={err(i, 'description')} required={i === 0}>
            <Input value={it.description} maxLength={200} disabled={disabled} placeholder={t('mis. Biaya setup', 'e.g. Setup fee')} aria-label={t(`Deskripsi baris ${i + 1}`, `Line ${i + 1} description`)} onChange={(e) => set(i, 'description', e.target.value)} />
          </FormField>
          <FormField label={<span className={i > 0 ? 'sm:sr-only' : undefined}>{t('Jml', 'Qty')}</span>} error={err(i, 'quantity')}>
            <Input type="number" min={1} max={9999} value={it.quantity} disabled={disabled} aria-label={t(`Jumlah baris ${i + 1}`, `Line ${i + 1} quantity`)} onChange={(e) => set(i, 'quantity', numVal(e.target.value))} />
          </FormField>
          <FormField label={<span className={i > 0 ? 'sm:sr-only' : undefined}>{t('Harga satuan', 'Unit price')}</span>} error={err(i, 'unit_price')}>
            <Input type="number" min={0} prefix="Rp" value={it.unit_price} disabled={disabled} aria-label={t(`Harga baris ${i + 1}`, `Line ${i + 1} price`)} onChange={(e) => set(i, 'unit_price', numVal(e.target.value))} />
          </FormField>
          <div className={i === 0 ? 'sm:pt-7' : undefined}>
            <IconButton icon={Trash2} label={t(`Hapus baris ${i + 1}`, `Remove line ${i + 1}`)} variant="ghost" disabled={disabled || items.length <= 1} onClick={() => onChange(items.filter((_, idx) => idx !== i))} />
          </div>
        </div>
      ))}
      {errors.items && <p role="alert" className="text-sm text-danger">{errors.items}</p>}
      <div><Button type="button" variant="outline" size="sm" icon={Plus} disabled={disabled || items.length >= 50} onClick={() => onChange([...items, { description: '', quantity: 1, unit_price: 0 }])}>{t('Tambah baris', 'Add line')}</Button></div>
    </div>
  );
}

/** Row/menu actions + the dialogs they open. `dialogs` must be rendered once by the page. */
export function useInvoiceActions(opts: { onDeleted?: () => void; onChanged?: () => void } = {}) {
  const [paid, setPaid] = useState<Invoice | null>(null);
  const [cancel, setCancel] = useState<Invoice | null>(null);
  const [refund, setRefund] = useState<Invoice | null>(null);
  const post = (path: string, success: { id: string; en: string }) =>
    useApiMutation<Invoice>({ url: (i) => `/api/admin/billing/invoices/${i.id}/${path}`, body: emptyBody, invalidate: BILLING_INVALIDATE, success });
  const issue = post('issue', { id: 'Berhasil menerbitkan tagihan dan mengirimnya ke pelanggan', en: 'Invoice issued and sent to the customer' });
  const send = post('send', { id: 'Berhasil mengirim ulang tagihan', en: 'Invoice sent again' });
  const del = useApiMutation<Invoice>({
    method: 'DELETE', url: (i) => `/api/admin/billing/invoices/${i.id}`,
    invalidate: [{ url: '/api/admin/billing/invoices', exact: true }, '/api/admin/billing/stats'],
    success: { id: 'Berhasil menghapus draf tagihan', en: 'Draft invoice deleted' }, onSuccess: () => opts.onDeleted?.(),
  });
  const canPay = (i: Invoice) => i.status === 'unpaid' && i.balance > 0;
  const actions = (i: Invoice, skipView = false): ActionItem[] => [
    { label: t('Lihat detail', 'View details'), to: adminPath(`billing/${i.id}`), hidden: skipView },
    { label: t('Terbitkan', 'Issue'), icon: Check, hidden: i.status !== 'draft', onSelect: () => issue.mutate(i) },
    { label: t('Tandai sudah dibayar', 'Mark as paid'), icon: CircleDollarSign, hidden: !canPay(i), onSelect: () => setPaid(i) },
    { label: t('Kirim ulang ke pelanggan', 'Send to customer again'), hidden: i.status !== 'unpaid', onSelect: () => send.mutate(i) },
    { label: t('Catat pengembalian dana', 'Record refund'), icon: RotateCcw, hidden: !(i.status === 'paid' && i.amount_paid - i.refunded > 0), onSelect: () => setRefund(i) },
    { label: t('Batalkan tagihan', 'Cancel invoice'), icon: Ban, danger: true, separator: true, hidden: !((i.status === 'draft' || i.status === 'unpaid') && i.amount_paid === 0), onSelect: () => setCancel(i) },
    {
      label: t('Hapus draf', 'Delete draft'), icon: Trash2, danger: true, hidden: i.status !== 'draft',
      onSelect: () => void confirm({
        title: t(`Hapus draf ${i.number}?`, `Delete draft ${i.number}?`), description: t('Draf dihapus permanen dan tidak bisa dikembalikan.', 'The draft is deleted permanently and cannot be restored.'),
        danger: true, confirmLabel: t('Hapus draf', 'Delete draft'), onConfirm: () => del.mutateAsync(i),
      }),
    },
  ];
  const dialogs: ReactNode = (
    <>
      {paid && <MarkPaidDialog invoice={paid} onClose={() => setPaid(null)} onDone={opts.onChanged} />}
      {cancel && <CancelInvoiceDialog invoice={cancel} onClose={() => setCancel(null)} onDone={opts.onChanged} />}
      {refund && <RefundDialog invoice={refund} onClose={() => setRefund(null)} onDone={opts.onChanged} />}
    </>
  );
  return { actions, dialogs, issue, send, del, setPaid, setCancel, setRefund, canPay };
}
