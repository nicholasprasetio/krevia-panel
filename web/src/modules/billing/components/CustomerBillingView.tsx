import { Alert, Button } from '@/components/ui';
import { formatDate, formatIDR } from '@/lib/format';
import { t } from '@/lib/i18n';
import { useApi } from '@/lib/query';
import type { Invoice, Summary } from '../api';
import { SummaryCards } from './common';
import { CustomerInvoiceList } from './CustomerInvoiceList';

/** Summary cards + "pay next invoice" callout + invoice list. */
export function CustomerBillingView({ summary, summaryUrl, listUrl, linkFor, showAccount }: {
  summary?: Summary; summaryUrl?: string; listUrl: string; linkFor: (i: Invoice) => string; showAccount?: boolean;
}) {
  const q = useApi<Summary>(summary ? null : summaryUrl);
  const s = summary ?? q.data;
  const next = s?.next_invoice;
  return (
    <>
      <SummaryCards summary={s} loading={!s && q.isLoading} />
      {next && (
        <Alert
          tone={next.display_status === 'overdue' ? 'danger' : 'info'}
          title={next.display_status === 'overdue' ? t('Ada tagihan yang lewat jatuh tempo', 'You have an overdue invoice') : t('Tagihan berikutnya', 'Your next invoice')}
          action={<Button size="sm" to={linkFor(next)}>{next.pending_proofs > 0 ? t('Lihat tagihan', 'View invoice') : t('Bayar sekarang', 'Pay now')}</Button>}
        >
          {next.number} · {formatIDR(next.balance || next.total)} · {t('jatuh tempo', 'due')} {formatDate(next.due_date)}
          {next.pending_proofs > 0 ? ` · ${t('bukti bayar Anda sedang diperiksa', 'your payment proof is being reviewed')}` : ''}
        </Alert>
      )}
      <CustomerInvoiceList url={listUrl} linkFor={linkFor} showAccount={showAccount} />
    </>
  );
}
