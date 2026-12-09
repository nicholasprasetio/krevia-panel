import { CalendarClock, CreditCard, Landmark } from 'lucide-react';
import { Alert, Button, Card, CardContent, CardHeader, ErrorState, KeyValueList, PageHeader, Skeleton } from '@/components/ui';
import { formatDate, formatIDR } from '@/lib/format';
import { t } from '@/lib/i18n';
import { hostingPath, useAccountId } from '@/lib/modules';
import { useApi } from '@/lib/query';
import { cycleLabel, type Invoice, type Summary } from '../api';
import { CustomerBillingView } from '../components/CustomerBillingView';

interface Tile {
  account: { id: number; username: string; primary_domain: string; status: string; suspend_reason: string | null; next_due_date: string | null; billing_cycle: string | null };
  package: { id: number; name: string } | null;
  renewal_price: number;
  renewal_tax: number;
  summary: Summary;
  recent: Invoice[];
}

export default function HostingBilling() {
  const accountId = useAccountId();
  const q = useApi<Tile>(`/api/accounts/${accountId}/billing`);
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const d = q.data;
  const suspended = d?.account.status === 'suspended';
  return (
    <div className="grid gap-6">
      <PageHeader
        icon={CreditCard}
        title={t('Tagihan', 'Billing')}
        description={t('Tagihan dan masa aktif layanan hosting ini.', 'Invoices and renewal date for this hosting account.')}
        actions={<Button variant="outline" icon={Landmark} to={hostingPath(accountId, 'billing/instructions')}>{t('Cara pembayaran', 'How to pay')}</Button>}
      />
      {suspended && (
        <Alert tone="danger" title={t('Layanan ini sedang ditangguhkan', 'This service is suspended')}>
          {d?.account.suspend_reason ? `${d.account.suspend_reason}. ` : ''}
          {t('Bayar tagihan yang tertunggak lalu unggah bukti transfer. Layanan aktif kembali otomatis setelah pembayaran dikonfirmasi.', 'Pay the overdue invoice and upload your transfer proof. The service comes back automatically once the payment is confirmed.')}
        </Alert>
      )}
      <Card>
        <CardHeader title={t('Perpanjangan layanan', 'Service renewal')} icon={CalendarClock} />
        <CardContent>
          {!d ? <Skeleton className="h-16 w-full" /> : (
            <KeyValueList columns={2} items={[
              { label: t('Paket', 'Package'), value: d.package?.name },
              { label: t('Siklus tagihan', 'Billing cycle'), value: cycleLabel(d.account.billing_cycle) },
              { label: t('Jatuh tempo berikutnya', 'Next due date'), value: d.account.next_due_date ? formatDate(d.account.next_due_date) : null },
              { label: t('Biaya perpanjangan', 'Renewal price'), value: d.renewal_price ? `${formatIDR(d.renewal_price + (d.renewal_tax || 0))}${d.renewal_tax ? t(' (termasuk pajak)', ' (incl. tax)') : ''}` : null },
            ]} />
          )}
        </CardContent>
      </Card>
      <CustomerBillingView summary={d?.summary} summaryUrl={`/api/accounts/${accountId}/billing`} listUrl={`/api/accounts/${accountId}/billing/invoices`} linkFor={(i) => hostingPath(accountId, `billing/${i.id}`)} />
    </div>
  );
}
