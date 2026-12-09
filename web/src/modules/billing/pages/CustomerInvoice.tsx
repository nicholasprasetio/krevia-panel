import { Upload } from 'lucide-react';
import { useState } from 'react';
import { Navigate, useParams } from 'react-router';
import { Alert, Button, Card, CardContent, CardHeader, confirm, ErrorState, PageHeader, PageLoader } from '@/components/ui';
import { isStaff, useMe } from '@/lib/auth';
import { formatIDR } from '@/lib/format';
import { t } from '@/lib/i18n';
import { pl } from '../api';
import { accountPath, adminPath, hostingPath } from '@/lib/modules';
import { useApi, useApiMutation } from '@/lib/query';
import type { Invoice, Payment } from '../api';
import { InvoiceBody, InvoiceStatusBadge, PaymentInfoView, PaymentsCard, PrintButtons } from '../components/common';
import { ProofDialog } from '../components/ProofDialog';

/** Invoice detail for customers: printable invoice, payment instructions, proofs. Used by /hosting/:id/billing/:invoiceId and /account/billing/:invoiceId. */
export default function CustomerInvoice() {
  const { accountId, invoiceId } = useParams();
  const me = useMe();
  const staff = isStaff(me);
  const q = useApi<Invoice>(staff ? null : `/api/me/billing/invoices/${invoiceId}`);
  const [proofOpen, setProofOpen] = useState(false);
  const withdraw = useApiMutation<Payment>({
    method: 'DELETE',
    url: (p) => `/api/me/billing/payments/${p.id}`,
    invalidate: ['/api/me/billing', '/api/accounts'],
    success: { id: 'Berhasil menarik bukti pembayaran', en: 'Payment proof withdrawn' },
  });
  if (staff) return <Navigate to={adminPath(`billing/${invoiceId}`)} replace />;
  const back = accountId
    ? { to: hostingPath(accountId, 'billing'), label: t('Semua tagihan', 'All invoices') }
    : { to: accountPath('billing'), label: t('Semua tagihan', 'All invoices') };
  if (q.isLoading) return <PageLoader />;
  if (q.error || !q.data) return <ErrorState error={q.error} onRetry={() => q.refetch()} backTo={back.to} />;
  const inv = q.data;
  const canPay = inv.status === 'unpaid' && inv.balance > 0;
  return (
    <div className="grid gap-6">
      <PageHeader
        back={back}
        title={inv.number}
        badge={<InvoiceStatusBadge status={inv.display_status} />}
        description={inv.account ? inv.account.primary_domain : undefined}
        actions={
          <>
            <PrintButtons invoiceId={inv.id} />
            {canPay && <Button icon={Upload} onClick={() => setProofOpen(true)}>{t('Unggah bukti bayar', 'Upload payment proof')}</Button>}
          </>
        }
      />
      {inv.display_status === 'overdue' && (
        <Alert tone="danger" title={t(`Terlambat ${inv.days_overdue} hari`, `${pl(inv.days_overdue, 'day', 'days')} overdue`)}>
          {t('Segera bayar agar layanan Anda tidak ditangguhkan.', 'Please pay soon so your service is not suspended.')}
        </Alert>
      )}
      {inv.pending_proofs > 0 && (
        <Alert tone="info" title={t('Bukti pembayaran Anda sedang diperiksa', 'Your payment proof is being reviewed')}>
          {t('Kami akan memberi kabar begitu pembayaran dikonfirmasi.', 'We will let you know as soon as the payment is confirmed.')}
        </Alert>
      )}
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_380px]">
        <InvoiceBody invoice={inv} />
        <div className="grid gap-6">
          {canPay && inv.payment_info && (
            <Card>
              <CardHeader title={t(`Bayar ${formatIDR(inv.balance)}`, `Pay ${formatIDR(inv.balance)}`)} description={t('Transfer ke salah satu rekening di bawah, lalu unggah bukti transfernya.', 'Transfer to one of the accounts below, then upload the proof.')} />
              <CardContent className="grid gap-4">
                <PaymentInfoView info={inv.payment_info} invoiceId={inv.id} />
                <Button icon={Upload} block onClick={() => setProofOpen(true)}>{t('Unggah bukti bayar', 'Upload payment proof')}</Button>
              </CardContent>
            </Card>
          )}
          <PaymentsCard
            payments={inv.payments ?? []}
            onWithdraw={(p) => void confirm({
              title: t('Tarik bukti pembayaran ini?', 'Withdraw this payment proof?'),
              description: t('Berkas bukti akan dihapus. Anda bisa mengunggah lagi kapan saja.', 'The proof file is deleted. You can upload again at any time.'),
              confirmLabel: t('Tarik bukti', 'Withdraw'), danger: true,
              onConfirm: () => withdraw.mutateAsync(p),
            })}
          />
        </div>
      </div>
      <ProofDialog open={proofOpen} onOpenChange={setProofOpen} invoice={inv} />
    </div>
  );
}
