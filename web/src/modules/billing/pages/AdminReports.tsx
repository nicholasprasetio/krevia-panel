import { BarChart3, Clock, Download, Receipt, TrendingUp, Wallet } from 'lucide-react';
import { useState } from 'react';
import { BarChart, Button, Card, CardContent, CardHeader, DataTable, DonutChart, EmptyState, ErrorState, PageHeader, Select, Skeleton, StatCard, type Column } from '@/components/ui';
import { formatDate, formatIDR, formatNumber } from '@/lib/format';
import { getLocale, t } from '@/lib/i18n';
import { useApi } from '@/lib/query';
import { methodLabel, type MonthRow, pl } from '../api';

interface Report {
  from: string;
  months: MonthRow[];
  totals: Omit<MonthRow, 'month'>;
  this_month: MonthRow;
  last_month: MonthRow | null;
  growth_pct: number | null;
  by_method: { method: string; total: number; count: number }[];
  top_customers: { customer_id: number; name: string; total: number }[];
  outstanding_total: number;
  overdue_total: number;
  overdue_count: number;
}

// The 56px Y axis needs a short label ("750 rb", "1,2 jt"; the card title says the unit is Rp); the tooltip shows the full amount (Rp 1.200.000).
const compactIDR = (v: number) => new Intl.NumberFormat(getLocale() === 'en' ? 'en-US' : 'id-ID', { notation: 'compact', maximumFractionDigits: 1 }).format(v);
const monthLabel = (m: string) => formatDate(`${m}-01`, { day: undefined, month: 'short', year: '2-digit' });

export default function AdminReports() {
  const [months, setMonths] = useState('12');
  const q = useApi<Report>('/api/admin/billing/reports/revenue', { params: { months: Number(months) } });
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const r = q.data;
  const hasData = !!r && r.totals.invoiced_count + r.totals.paid_total > 0;
  const topColumns: Column<Report['top_customers'][number]>[] = [
    { key: 'name', header: t('Pelanggan', 'Customer'), primary: true },
    { key: 'total', header: t('Total dibayar', 'Total paid'), align: 'right', render: (c) => <span className="tabular-nums">{formatIDR(c.total)}</span> },
  ];
  return (
    <div className="grid gap-6">
      <PageHeader
        icon={BarChart3}
        title={t('Laporan pendapatan', 'Revenue report')}
        description={t('Pembayaran yang diterima dan tagihan yang diterbitkan, per bulan.', 'Payments received and invoices issued, per month.')}
        actions={
          <>
            <Select aria-label={t('Rentang laporan', 'Report range')} className="w-44" value={months} onChange={(e) => setMonths(e.target.value)}
              options={[6, 12, 24, 36].map((m) => ({ value: String(m), label: t(`${m} bulan terakhir`, `Last ${m} months`) }))} />
            <Button variant="outline" icon={Download} href={`/api/admin/billing/reports/revenue?months=${months}&format=csv`}>{t('Unduh CSV', 'Download CSV')}</Button>
          </>
        }
      />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard loading={!r} icon={TrendingUp} tone="success" label={t('Diterima bulan ini', 'Received this month')} value={formatIDR(r?.this_month.paid_total ?? 0)}
          trend={r?.growth_pct != null ? { value: r.growth_pct, label: t('dari bulan lalu', 'vs last month') } : undefined} />
        <StatCard loading={!r} icon={Wallet} label={t('Bulan lalu', 'Last month')} value={r?.last_month ? formatIDR(r.last_month.paid_total) : '—'} />
        <StatCard loading={!r} icon={Receipt} tone="info" label={t('Belum dibayar', 'Outstanding')} value={formatIDR(r?.outstanding_total ?? 0)} />
        <StatCard loading={!r} icon={Clock} tone={r && r.overdue_count > 0 ? 'danger' : 'neutral'} label={t('Lewat jatuh tempo', 'Overdue')} value={formatIDR(r?.overdue_total ?? 0)} hint={t(`${r?.overdue_count ?? 0} tagihan`, `${pl(r?.overdue_count ?? 0, 'invoice', 'invoices')}`)} />
      </div>
      {!r ? <Skeleton className="h-72 w-full" /> : !hasData ? (
        <EmptyState icon={BarChart3} title={t('Belum ada data pendapatan', 'No revenue data yet')} description={t('Grafik akan terisi setelah ada tagihan yang diterbitkan dan dibayar.', 'Charts fill up once invoices are issued and paid.')} />
      ) : (
        <>
          <Card>
            <CardHeader title={t('Tagihan vs pembayaran per bulan (Rp)', 'Invoiced vs received per month (Rp)')} description={t(`Total diterima ${formatIDR(r.totals.paid_total)} · pajak ${formatIDR(r.totals.tax_total)} · bersih ${formatIDR(r.totals.net_total)}`, `Received ${formatIDR(r.totals.paid_total)} · tax ${formatIDR(r.totals.tax_total)} · net ${formatIDR(r.totals.net_total)}`)} />
            <CardContent>
              <BarChart data={r.months} xKey="month" xFormatter={monthLabel} valueFormatter={compactIDR} tooltipFormatter={(v) => formatIDR(v)} height={300}
                series={[{ key: 'invoiced_total', label: t('Ditagihkan', 'Invoiced') }, { key: 'paid_total', label: t('Diterima', 'Received') }]} />
            </CardContent>
          </Card>
          <div className="grid gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader title={t('Metode pembayaran', 'Payment methods')} />
              <CardContent>
                {r.by_method.length === 0 ? <p className="text-sm text-fg-muted">{t('Belum ada pembayaran.', 'No payments yet.')}</p> : (
                  <DonutChart data={r.by_method.map((m) => ({ label: `${methodLabel(m.method)} (${formatNumber(m.count)}x)`, value: m.total }))} valueFormatter={(v) => formatIDR(v)} centerLabel={t('Total', 'Total')} centerValue={formatIDR(r.by_method.reduce((s, m) => s + m.total, 0))} />
                )}
              </CardContent>
            </Card>
            <Card>
              <CardHeader title={t('Pelanggan teratas', 'Top customers')} />
              <CardContent>
                <DataTable rows={r.top_customers} columns={topColumns} rowKey={(c) => c.customer_id} card={false} hidePagination
                  empty={<p className="text-sm text-fg-muted">{t('Belum ada data.', 'No data yet.')}</p>} />
              </CardContent>
            </Card>
          </div>
        </>
      )}
    </div>
  );
}
