import { Banknote, Check, Clock, Download, FileText, Landmark, QrCode, Trash2, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { Alert, Badge, Button, Card, CardContent, CardHeader, CopyButton, EmptyState, IconButton, StatCard, type Tone } from '@/components/ui';
import { formatDate, formatDateTime, formatIDR, formatBytes } from '@/lib/format';
import { t } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { adminPath } from '@/lib/modules';
import { methodLabel, proofUrl, STATUS_META, type DisplayStatus, type Invoice, type Payment, type PaymentInfo, type Summary, pl } from '../api';

export function InvoiceStatusBadge({ status }: { status: string }) {
  const meta = STATUS_META[status as DisplayStatus];
  return (
    <Badge tone={meta?.tone ?? 'neutral'} dot>
      {meta ? meta.label() : status}
    </Badge>
  );
}

const PAY_TONE: Record<Payment['status'], Tone> = { pending: 'warning', confirmed: 'success', rejected: 'danger', cancelled: 'neutral' };
export function PaymentStatusBadge({ payment }: { payment: Pick<Payment, 'status' | 'kind'> }) {
  const label =
    payment.status === 'pending' ? t('Menunggu verifikasi', 'Awaiting verification')
    : payment.status === 'confirmed' ? (payment.kind === 'refund' ? t('Dikembalikan', 'Refunded') : t('Diterima', 'Confirmed'))
    : payment.status === 'rejected' ? t('Ditolak', 'Rejected')
    : t('Dibatalkan', 'Cancelled');
  return <Badge tone={PAY_TONE[payment.status]} dot pulse={payment.status === 'pending'}>{label}</Badge>;
}

export function Money({ value, className }: { value: number; className?: string }) {
  return <span className={cn('tabular-nums', className)}>{formatIDR(value)}</span>;
}

/** Due date with an "x hari terlambat" hint for overdue invoices. */
export function DueDate({ invoice }: { invoice: Pick<Invoice, 'due_date' | 'days_overdue' | 'display_status'> }) {
  const late = invoice.display_status === 'overdue' && invoice.days_overdue > 0;
  return (
    <span className="whitespace-nowrap">
      {formatDate(invoice.due_date)}
      {late && <span className="block text-xs text-danger">{t(`${invoice.days_overdue} hari terlambat`, `${pl(invoice.days_overdue, 'day', 'days')} late`)}</span>}
    </span>
  );
}

export function ProofLink({ payment, size = 'xs' }: { payment: Pick<Payment, 'id' | 'has_proof' | 'proof_mime'>; size?: 'xs' | 'sm' }) {
  if (!payment.has_proof) return <span className="text-fg-subtle">—</span>;
  const image = !!payment.proof_mime?.startsWith('image/');
  return (
    <Button variant="outline" size={size} icon={FileText} href={proofUrl(payment.id, image)}>
      {t('Lihat bukti', 'View proof')}
    </Button>
  );
}

export function ProofPreview({ payment }: { payment: Payment }) {
  if (!payment.has_proof) return null;
  if (payment.proof_mime?.startsWith('image/')) {
    return (
      <a href={proofUrl(payment.id, true)} target="_blank" rel="noreferrer" className="block overflow-hidden rounded-lg border border-line bg-surface-2">
        <img src={proofUrl(payment.id, true)} alt={t(`Bukti transfer ${payment.proof_name ?? ''}`, `Payment proof ${payment.proof_name ?? ''}`)} className="mx-auto max-h-72 w-auto object-contain" loading="lazy" />
      </a>
    );
  }
  return (
    <div className="flex items-center justify-between gap-3 rounded-lg border border-line bg-surface-2 p-3 text-sm">
      <span className="min-w-0 truncate">{payment.proof_name ?? t('Berkas bukti', 'Proof file')} {payment.proof_size ? `(${formatBytes(payment.proof_size)})` : ''}</span>
      <ProofLink payment={payment} />
    </div>
  );
}

export function SummaryCards({ summary, loading }: { summary?: Summary; loading?: boolean }) {
  return (
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      <StatCard loading={loading} icon={Banknote} tone={summary && summary.outstanding_total > 0 ? 'info' : 'neutral'} label={t('Perlu dibayar', 'Outstanding')}
        value={formatIDR(summary?.outstanding_total ?? 0)} hint={t(`${summary?.unpaid_count ?? 0} tagihan`, `${pl(summary?.unpaid_count ?? 0, 'invoice', 'invoices')}`)} />
      <StatCard loading={loading} icon={Clock} tone={summary && summary.overdue_count > 0 ? 'danger' : 'neutral'} label={t('Lewat jatuh tempo', 'Overdue')}
        value={formatIDR(summary?.overdue_total ?? 0)} hint={t(`${summary?.overdue_count ?? 0} tagihan`, `${pl(summary?.overdue_count ?? 0, 'invoice', 'invoices')}`)} />
      <StatCard loading={loading} icon={Landmark} tone={summary && summary.pending_proofs > 0 ? 'warning' : 'neutral'} label={t('Menunggu verifikasi', 'Awaiting verification')}
        value={summary?.pending_proofs ?? 0} hint={t('bukti pembayaran', 'payment proofs')} />
      <StatCard loading={loading} icon={Check} tone="success" label={t('Sudah dibayar', 'Paid so far')}
        value={formatIDR(summary?.paid_total ?? 0)} hint={t(`${summary?.paid_count ?? 0} tagihan lunas`, `${pl(summary?.paid_count ?? 0, 'paid invoice', 'paid invoices')}`)} />
    </div>
  );
}

export function PaymentInfoView({ info, invoiceId }: { info: PaymentInfo; invoiceId?: number }) {
  const hasBanks = info.bank_accounts.length > 0;
  const qrisSrc = info.qris_url || `/api/me/billing/qris${invoiceId ? `?invoiceId=${invoiceId}` : ''}`;
  return (
    <div className="grid gap-4">
      {!hasBanks && !info.has_qris && (
        <Alert tone="warning" title={t('Rekening pembayaran belum diatur', 'No payment accounts set up yet')}>
          {t('Hubungi penyedia hosting Anda untuk cara pembayaran', 'Contact your hosting provider for payment details')}
          {info.email ? <> ({info.email})</> : null}.
        </Alert>
      )}
      {hasBanks && (
        <div className="grid gap-3">
          {info.bank_accounts.map((b, i) => (
            <div key={b.id ?? i} className="flex items-start justify-between gap-3 rounded-lg border border-line bg-surface-2 p-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-sm font-semibold"><Landmark className="size-4 shrink-0 text-fg-muted" aria-hidden />{b.bank}</div>
                <div className="mt-1 break-all font-mono text-base">{b.account_number}</div>
                <div className="text-sm text-fg-muted">{t('a.n.', 'a/n')} {b.account_name}{b.branch ? ` · ${b.branch}` : ''}</div>
                {b.note && <div className="mt-1 text-xs text-fg-subtle">{b.note}</div>}
              </div>
              <CopyButton value={b.account_number} label={t('Salin', 'Copy')} />
            </div>
          ))}
        </div>
      )}
      {info.has_qris && (
        <div className="grid justify-items-center gap-2 rounded-lg border border-line bg-surface-2 p-4">
          <div className="flex items-center gap-2 text-sm font-semibold"><QrCode className="size-4" aria-hidden />QRIS</div>
          <img src={qrisSrc} alt={t('Kode QRIS untuk pembayaran', 'QRIS code for payment')} className="size-56 max-w-full rounded-lg bg-white object-contain p-2" loading="lazy" />
          <p className="text-center text-xs text-fg-muted">{t('Buka aplikasi bank atau dompet digital, lalu pindai kode ini.', 'Open your bank or e-wallet app and scan this code.')}</p>
        </div>
      )}
      {info.instructions && <p className="whitespace-pre-line text-sm text-fg-muted">{info.instructions}</p>}
    </div>
  );
}

function Row({ label, children, strong }: { label: ReactNode; children: ReactNode; strong?: boolean }) {
  return (
    <div className={cn('flex items-baseline justify-between gap-4 py-1 text-sm', strong && 'border-t border-line pt-2 text-base font-semibold')}>
      <span className={cn(!strong && 'text-fg-muted')}>{label}</span>
      <span className="tabular-nums">{children}</span>
    </div>
  );
}

/** The invoice document: parties, line items and totals. Used by customer and staff views. */
export function InvoiceBody({ invoice }: { invoice: Invoice }) {
  const items = invoice.items ?? [];
  const from = invoice.bill_from ?? {};
  const to = invoice.bill_to ?? {};
  return (
    <Card>
      <CardContent className="grid gap-6">
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="min-w-0 text-sm">
            <div className="mb-1 text-xs font-medium uppercase tracking-wide text-fg-subtle">{t('Dari', 'From')}</div>
            <div className="font-semibold">{from.company_name || '—'}</div>
            {from.legal_address && <div className="whitespace-pre-line text-fg-muted">{from.legal_address}</div>}
            {from.npwp && <div className="text-fg-muted">NPWP {from.npwp}</div>}
            {(from.email || from.phone) && <div className="break-all text-fg-muted">{[from.email, from.phone].filter(Boolean).join(' · ')}</div>}
          </div>
          <div className="min-w-0 text-sm">
            <div className="mb-1 text-xs font-medium uppercase tracking-wide text-fg-subtle">{t('Ditagihkan kepada', 'Billed to')}</div>
            <div className="font-semibold">{to.name || invoice.customer?.name}</div>
            {to.company && <div className="text-fg-muted">{to.company}</div>}
            {to.address && <div className="whitespace-pre-line text-fg-muted">{to.address}</div>}
            <div className="break-all text-fg-muted">{to.email || invoice.customer?.email}</div>
            {invoice.account && <div className="mt-1 text-fg-muted">{t('Akun hosting', 'Hosting account')}: <span className="font-medium text-fg">{invoice.account.primary_domain}</span></div>}
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3 rounded-lg bg-surface-2 p-3 text-sm sm:grid-cols-4">
          <div><div className="text-xs text-fg-subtle">{t('Diterbitkan', 'Issued')}</div>{formatDate(invoice.issue_date)}</div>
          <div><div className="text-xs text-fg-subtle">{t('Jatuh tempo', 'Due')}</div><DueDate invoice={invoice} /></div>
          {invoice.period_start && invoice.period_end ? (
            <div className="col-span-2"><div className="text-xs text-fg-subtle">{t('Periode layanan', 'Service period')}</div>{formatDate(invoice.period_start)} – {formatDate(invoice.period_end)}</div>
          ) : (
            <div className="col-span-2"><div className="text-xs text-fg-subtle">{t('Jenis', 'Type')}</div>{invoice.kind === 'renewal' ? t('Perpanjangan layanan', 'Service renewal') : t('Tagihan manual', 'Manual invoice')}</div>
          )}
        </div>
        <div>
          <div className="hidden border-b border-line pb-2 text-xs font-medium uppercase tracking-wide text-fg-subtle sm:grid sm:grid-cols-[1fr_4rem_9rem_9rem] sm:gap-3">
            <span>{t('Deskripsi', 'Description')}</span><span className="text-right">{t('Jml', 'Qty')}</span><span className="text-right">{t('Harga satuan', 'Unit price')}</span><span className="text-right">{t('Jumlah', 'Amount')}</span>
          </div>
          {items.map((it, i) => (
            <div key={it.id ?? i} className="grid gap-1 border-b border-line py-3 text-sm sm:grid-cols-[1fr_4rem_9rem_9rem] sm:gap-3">
              <span className="min-w-0 break-words font-medium">{it.description}</span>
              <span className="text-fg-muted sm:text-right"><span className="sm:hidden">{it.quantity} × {formatIDR(it.unit_price)}</span><span className="hidden sm:inline">{it.quantity}</span></span>
              <span className="hidden text-right tabular-nums sm:block">{formatIDR(it.unit_price)}</span>
              <span className="font-medium tabular-nums sm:text-right">{formatIDR(it.amount ?? it.quantity * it.unit_price)}</span>
            </div>
          ))}
        </div>
        <div className="ml-auto w-full max-w-sm">
          <Row label={t('Subtotal', 'Subtotal')}>{formatIDR(invoice.subtotal)}</Row>
          {invoice.discount > 0 && <Row label={t('Diskon', 'Discount')}>− {formatIDR(invoice.discount)}</Row>}
          {invoice.tax > 0 && (
            <Row label={`${invoice.tax_label || 'PPN'} ${invoice.tax_rate}%${invoice.tax_inclusive ? t(' (sudah termasuk)', ' (included)') : ''}`}>{formatIDR(invoice.tax)}</Row>
          )}
          <Row label={t('Total', 'Total')} strong>{formatIDR(invoice.total)}</Row>
          {invoice.amount_paid > 0 && <Row label={t('Sudah dibayar', 'Paid')}>{formatIDR(invoice.amount_paid)}</Row>}
          {invoice.refunded > 0 && <Row label={t('Dikembalikan', 'Refunded')}>{formatIDR(invoice.refunded)}</Row>}
          {invoice.balance > 0 && <Row label={t('Sisa tagihan', 'Balance due')} strong>{formatIDR(invoice.balance)}</Row>}
        </div>
        {invoice.notes && (
          <div className="rounded-lg border border-line p-3 text-sm">
            <div className="mb-1 text-xs font-medium uppercase tracking-wide text-fg-subtle">{t('Catatan', 'Notes')}</div>
            <p className="whitespace-pre-line text-fg-muted">{invoice.notes}</p>
          </div>
        )}
        {invoice.cancel_reason && <Alert tone="neutral">{t('Alasan pembatalan', 'Cancellation reason')}: {invoice.cancel_reason}</Alert>}
      </CardContent>
    </Card>
  );
}

export function PaymentsCard({
  payments, staff, onWithdraw, onApprove, onReject,
}: {
  payments: Payment[];
  staff?: boolean;
  onWithdraw?: (p: Payment) => void;
  onApprove?: (p: Payment) => void;
  onReject?: (p: Payment) => void;
}) {
  return (
    <Card>
      <CardHeader title={t('Riwayat pembayaran', 'Payment history')} icon={Banknote} />
      <CardContent>
        {payments.length === 0 ? (
          <EmptyState compact icon={Banknote} title={t('Belum ada pembayaran', 'No payments yet')}
            description={staff ? t('Pembayaran dan bukti transfer dari pelanggan muncul di sini.', 'Payments and transfer proofs from the customer show up here.') : t('Setelah Anda transfer, unggah bukti pembayaran agar kami bisa memverifikasinya.', 'After you transfer, upload your proof so we can verify it.')} />
        ) : (
          <ul className="grid gap-3">
            {payments.map((p) => (
              <li key={p.id} className="grid gap-2 rounded-lg border border-line p-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold tabular-nums">{p.kind === 'refund' ? '− ' : ''}{formatIDR(p.amount)}</span>
                  <PaymentStatusBadge payment={p} />
                </div>
                <div className="text-fg-muted">
                  {p.kind === 'refund' ? t('Pengembalian dana', 'Refund') : methodLabel(p.method)}
                  {p.bank ? ` · ${p.bank}` : ''}{p.sender_name ? ` · ${p.sender_name}` : ''}
                  {p.reference ? ` · ${p.reference}` : ''}
                  <span className="block text-xs text-fg-subtle">{p.paid_date ? formatDate(p.paid_date) : formatDateTime(p.created_at)}</span>
                </div>
                {p.note && <p className="text-xs text-fg-muted">{p.note}</p>}
                {p.reject_reason && <Alert tone="danger" className="text-xs">{t('Ditolak', 'Rejected')}: {p.reject_reason}</Alert>}
                {p.has_proof && staff && p.status === 'pending' && <ProofPreview payment={p} />}
                <div className="flex flex-wrap items-center gap-2">
                  {p.has_proof && !(staff && p.status === 'pending') && <ProofLink payment={p} />}
                  {staff && p.status === 'pending' && onApprove && <Button size="xs" icon={Check} onClick={() => onApprove(p)}>{t('Setujui', 'Approve')}</Button>}
                  {staff && p.status === 'pending' && onReject && <Button size="xs" variant="danger-outline" icon={X} onClick={() => onReject(p)}>{t('Tolak', 'Reject')}</Button>}
                  {!staff && p.status === 'pending' && onWithdraw && (
                    <IconButton icon={Trash2} label={t('Tarik bukti ini', 'Withdraw this proof')} variant="ghost" onClick={() => onWithdraw(p)} />
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

export function PrintButtons({ invoiceId }: { invoiceId: number }) {
  return (
    <>
      <Button variant="outline" icon={Download} href={`/api/billing/invoices/${invoiceId}/print?download=1`}>{t('Unduh', 'Download')}</Button>
      <Button variant="outline" icon={FileText} href={`/api/billing/invoices/${invoiceId}/print?print=1`}>{t('Cetak', 'Print')}</Button>
    </>
  );
}

/** Shown to staff on the customer-only account pages (the account area has no customer-only nav group). */
export function StaffBillingNotice() {
  return (
    <EmptyState icon={Banknote} title={t('Tagihan dikelola di area admin', 'Billing is managed in the admin area')}
      description={t('Sebagai staf, Anda melihat tagihan, pembayaran, dan rekening pelanggan lewat menu Tagihan di area admin.', 'As staff, you view customer invoices, payments and bank accounts from the Billing menu in the admin area.')}
      action={<Button to={adminPath('billing')}>{t('Buka tagihan admin', 'Open admin billing')}</Button>} />
  );
}
