import { Check, CircleDollarSign, FileClock, Pencil, ShieldOff } from 'lucide-react';
import { useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { ActionMenu, Alert, Badge, Button, Card, CardContent, CardHeader, ErrorState, FormDialog, FormField, Input, KeyValueList, PageHeader, PageLoader, Switch, Textarea } from '@/components/ui';
import { formatDateTime, formatDate, formatIDR } from '@/lib/format';
import { t } from '@/lib/i18n';
import { adminPath } from '@/lib/modules';
import { useApi, useApiMutation } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { computeTotals, logLabel, logText, validateItems, type Invoice, type InvoiceItem, type Payment, pl } from '../api';
import { ApprovePaymentDialog, BILLING_INVALIDATE, ItemsEditor, RejectPaymentDialog, useInvoiceActions } from '../components/AdminDialogs';
import { InvoiceBody, InvoiceStatusBadge, PaymentsCard, PrintButtons } from '../components/common';

export default function AdminInvoiceDetail() {
  const { invoiceId } = useParams();
  const nav = useNavigate();
  const url = `/api/admin/billing/invoices/${invoiceId}`;
  const q = useApi<Invoice>(url);
  const [edit, setEdit] = useState(false);
  const [approve, setApprove] = useState<Payment | null>(null);
  const [reject, setReject] = useState<Payment | null>(null);
  const { actions, dialogs, issue, setPaid, canPay } = useInvoiceActions({ onDeleted: () => nav(adminPath('billing')), onChanged: () => void q.refetch() });
  if (q.isLoading) return <PageLoader />;
  if (q.error || !q.data) return <ErrorState error={q.error} onRetry={() => q.refetch()} backTo={adminPath('billing')} />;
  const inv = q.data;
  const frozen = inv.status === 'cancelled' || inv.status === 'refunded';
  return (
    <div className="grid gap-6">
      <PageHeader
        back={{ to: adminPath('billing'), label: t('Semua tagihan', 'All invoices') }}
        title={inv.number}
        badge={<InvoiceStatusBadge status={inv.display_status} />}
        description={`${inv.customer?.name}${inv.account ? ` · ${inv.account.primary_domain}` : ''}`}
        actions={
          <>
            <PrintButtons invoiceId={inv.id} />
            <Button variant="outline" icon={Pencil} disabled={frozen} onClick={() => setEdit(true)}>{t('Ubah', 'Edit')}</Button>
            <ActionMenu items={actions(inv, true)} />
            {inv.status === 'draft' && <Button icon={Check} loading={issue.isPending} onClick={() => issue.mutate(inv)}>{t('Terbitkan', 'Issue')}</Button>}
            {canPay(inv) && <Button icon={CircleDollarSign} onClick={() => setPaid(inv)}>{t('Tandai sudah dibayar', 'Mark as paid')}</Button>}
          </>
        }
      />
      {inv.status === 'draft' && <Alert tone="info" title={t('Ini masih draf', 'This is still a draft')}>{t('Pelanggan belum melihat tagihan ini. Terbitkan agar tagihan terkirim.', 'The customer cannot see this invoice yet. Issue it to send it.')}</Alert>}
      {inv.pending_proofs > 0 && <Alert tone="warning" title={t(`${inv.pending_proofs} bukti pembayaran menunggu diperiksa`, `${pl(inv.pending_proofs, 'payment proof', 'payment proofs')} waiting for review`)}>{t('Periksa buktinya di kartu Riwayat pembayaran, lalu setujui atau tolak.', 'Check the proof in the Payment history card, then approve or reject it.')}</Alert>}
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_380px]">
        <InvoiceBody invoice={inv} />
        <div className="grid gap-6">
          <PaymentsCard staff payments={inv.payments ?? []} onApprove={setApprove} onReject={setReject} />
          <Card>
            <CardHeader title={t('Pengaturan staf', 'Staff settings')} icon={ShieldOff} />
            <CardContent>
              <KeyValueList items={[
                { label: t('Catatan internal', 'Internal notes'), value: inv.internal_notes ? <span className="whitespace-pre-line">{inv.internal_notes}</span> : null },
                { label: t('Bebas penangguhan', 'Exempt from suspension'), value: inv.suspend_exempt ? t('Ya', 'Yes') : t('Tidak', 'No') },
                { label: t('Dibuat', 'Created'), value: formatDateTime(inv.created_at) },
                { label: t('Lunas pada', 'Paid at'), value: inv.paid_at ? formatDateTime(inv.paid_at) : null },
                { label: t('Masa aktif diperpanjang', 'Renewal applied'), value: inv.period_end ? (inv.applied ? t(`Ya, sampai ${formatDate(inv.period_end)}`, `Yes, until ${formatDate(inv.period_end)}`) : t('Belum, menunggu pembayaran', 'Not yet, waiting for payment')) : null },
              ]} />
            </CardContent>
          </Card>
          <Card>
            <CardHeader title={t('Riwayat tagihan', 'Invoice history')} icon={FileClock} />
            <CardContent>
              <InvoiceHistory invoice={inv} />
            </CardContent>
          </Card>
        </div>
      </div>
      {edit && <EditInvoiceDialog invoice={inv} url={url} onClose={() => setEdit(false)} />}
      {approve && <ApprovePaymentDialog payment={approve} onClose={() => setApprove(null)} />}
      {reject && <RejectPaymentDialog payment={reject} onClose={() => setReject(null)} />}
      {dialogs}
    </div>
  );
}

function EditInvoiceDialog({ invoice, url, onClose }: { invoice: Invoice; url: string; onClose: () => void }) {
  const editable = invoice.status === 'draft' || invoice.status === 'unpaid';
  const form = useForm({
    items: (invoice.items ?? []).map((i) => ({ description: i.description, quantity: i.quantity, unit_price: i.unit_price })) as InvoiceItem[],
    discount: invoice.discount, due_date: invoice.due_date, notes: invoice.notes ?? '', internal_notes: invoice.internal_notes ?? '', suspend_exempt: !!invoice.suspend_exempt,
  }, {
    validate: (v) => {
      if (!editable) return {};
      const lines = validateItems(v.items);
      const tot = computeTotals(v.items, Number(v.discount) || 0, invoice.tax_rate > 0, invoice.tax_rate, invoice.tax_inclusive);
      const disc = Number(v.discount);
      return {
        ...lines,
        items: !Object.values(lines).some(Boolean) && (tot.total <= 0 ? { id: 'Total tagihan harus lebih dari Rp 0.', en: 'The invoice total must be above Rp 0.' }
          : tot.total < invoice.amount_paid && { id: `Total baru tidak boleh di bawah yang sudah dibayar (${formatIDR(invoice.amount_paid)}).`, en: `The new total cannot be below the amount already paid (${formatIDR(invoice.amount_paid)}).` }),
        discount: (String(v.discount) !== '' && (!Number.isInteger(disc) || disc < 0)) ? { id: 'Isi diskon dalam rupiah bulat.', en: 'Enter the discount in whole rupiah.' }
          : disc > tot.subtotal && { id: 'Diskon tidak boleh lebih besar dari subtotal.', en: 'The discount cannot exceed the subtotal.' },
        due_date: !v.due_date ? { id: 'Isi tanggal jatuh tempo.', en: 'Enter a due date.' }
          : v.due_date < invoice.issue_date && { id: `Jatuh tempo tidak boleh sebelum tanggal terbit (${formatDate(invoice.issue_date)}).`, en: `The due date cannot be before the issue date (${formatDate(invoice.issue_date)}).` },
      } as Record<string, { id: string; en: string } | false | undefined>;
    },
  });
  const items = form.values.items;
  const errs = form.errors as Record<string, string | undefined>;
  const m = useApiMutation({ method: 'PATCH', url, invalidate: [...BILLING_INVALIDATE, url], errorToast: false, success: { id: 'Berhasil menyimpan perubahan tagihan', en: 'Invoice changes saved' } });
  const totals = computeTotals(items, form.values.discount, invoice.tax_rate > 0, invoice.tax_rate, invoice.tax_inclusive);
  return (
    <FormDialog open onOpenChange={(v) => !v && onClose()} icon={Pencil} size="2xl" title={t(`Ubah ${invoice.number}`, `Edit ${invoice.number}`)}
      description={editable ? t('Perubahan rincian atau jatuh tempo mengulang jadwal pengingat.', 'Changing items or the due date restarts the reminder schedule.') : t('Tagihan ini sudah tidak bisa diubah rinciannya; hanya catatan yang bisa diedit.', 'The items of this invoice are locked; only the notes can be edited.')}
      submitLabel={t('Simpan perubahan', 'Save changes')} submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        const body: Record<string, unknown> = { notes: v.notes, internal_notes: v.internal_notes, suspend_exempt: v.suspend_exempt };
        if (editable) {
          body.items = v.items.map((i) => ({ description: i.description, quantity: Number(i.quantity) || 1, unit_price: Number(i.unit_price) || 0 }));
          body.discount = Number(v.discount) || 0;
          if (v.due_date !== invoice.due_date) body.due_date = v.due_date;
        }
        await m.mutateAsync(body);
        onClose();
      })}>
      <div className="grid gap-4">
        <ItemsEditor items={items} onChange={(next) => form.setValue('items', next)} disabled={!editable} errors={errs} onClearError={(k) => form.setError(k, undefined)} />
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField label={t('Diskon', 'Discount')} error={form.errors.discount}><Input type="number" min={0} prefix="Rp" disabled={!editable} {...form.bind('discount')} /></FormField>
          <FormField label={t('Jatuh tempo', 'Due date')} error={form.errors.due_date}><Input type="date" disabled={!editable} {...form.bind('due_date')} /></FormField>
        </div>
        {editable && <p className="text-sm text-fg-muted">{t('Perkiraan total', 'Estimated total')}: <span className="font-semibold text-fg">{formatIDR(totals.total)}</span></p>}
        <FormField label={t('Catatan untuk pelanggan', 'Note for the customer')} error={form.errors.notes} optional><Textarea rows={2} {...form.bind('notes')} /></FormField>
        <FormField label={t('Catatan internal', 'Internal note')} error={form.errors.internal_notes} hint={t('Hanya terlihat oleh staf.', 'Only staff can see this.')} optional><Textarea rows={2} {...form.bind('internal_notes')} /></FormField>
        <Switch {...form.bindCheck('suspend_exempt')} label={t('Jangan tangguhkan akun karena tagihan ini', 'Do not suspend the account for this invoice')} description={t('Berguna untuk pelanggan yang sudah janji membayar.', 'Useful for customers who promised to pay.')} />
      </div>
    </FormDialog>
  );
}

/** Activity of one invoice: readable log lines; reminder rows only when the log has none (the log keeps 180 days). */
function InvoiceHistory({ invoice }: { invoice: Invoice }) {
  const log = invoice.log ?? [];
  const reminders = log.some((l) => l.action === 'reminder') ? [] : (invoice.reminders ?? []);
  if (!log.length && !reminders.length) return <p className="text-sm text-fg-muted">{t('Belum ada aktivitas otomatis untuk tagihan ini.', 'No automatic activity for this invoice yet.')}</p>;
  return (
    <ul className="grid gap-3 text-sm">
      {log.map((l, i) => {
        const lab = logLabel(l.action);
        return (
          <li key={`l${i}`} className="grid gap-1">
            <div className="flex flex-wrap items-center justify-between gap-2"><Badge tone={lab.tone}>{lab.label}</Badge><span className="text-xs text-fg-subtle">{formatDateTime(l.created_at)}</span></div>
            <span className="min-w-0 break-words text-fg-muted">{logText(l.action, l.message)}</span>
          </li>
        );
      })}
      {reminders.map((r, i) => (
        <li key={`r${i}`} className="grid gap-1">
          <div className="flex flex-wrap items-center justify-between gap-2"><Badge tone="info">{t('Pengingat', 'Reminder')}</Badge><span className="text-xs text-fg-subtle">{formatDateTime(r.sent_at)}</span></div>
          <span className="text-fg-muted">{r.kind === 'before' ? t(`Pengingat jatuh tempo (ambang ${r.threshold} hari sebelumnya)`, `Due-date reminder (${r.threshold}-day-before threshold)`) : t(`Pengingat keterlambatan (ambang ${r.threshold} hari setelahnya)`, `Overdue reminder (${r.threshold}-day-after threshold)`)}</span>
        </li>
      ))}
    </ul>
  );
}
