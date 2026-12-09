import { Landmark } from 'lucide-react';
import { Card, CardContent, CardHeader, ErrorState, PageHeader, Skeleton } from '@/components/ui';
import { isStaff, useMe } from '@/lib/auth';
import { t } from '@/lib/i18n';
import { useApi } from '@/lib/query';
import type { PaymentInfo } from '../api';
import { PaymentInfoView, StaffBillingNotice } from '../components/common';

export default function PaymentInstructions() {
  const me = useMe();
  const q = useApi<PaymentInfo>(isStaff(me) ? null : '/api/me/billing/payment-info');
  return (
    <div className="grid gap-6">
      <PageHeader icon={Landmark} title={t('Cara pembayaran', 'How to pay')} description={t('Rekening dan QRIS resmi untuk membayar tagihan hosting Anda.', 'Official bank accounts and QRIS for paying your hosting invoices.')} />
      <div className="max-w-2xl">
        {isStaff(me) ? (
          <StaffBillingNotice />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : (
          <Card>
            <CardHeader title={q.data?.company_name || t('Rekening pembayaran', 'Payment accounts')} description={t('Setelah transfer, buka tagihan dan unggah bukti bayar.', 'After transferring, open the invoice and upload your proof.')} />
            <CardContent>{q.data ? <PaymentInfoView info={q.data} /> : <Skeleton className="h-40 w-full" />}</CardContent>
          </Card>
        )}
      </div>
    </div>
  );
}
