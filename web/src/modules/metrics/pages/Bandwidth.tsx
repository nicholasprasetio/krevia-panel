import { CalendarClock, Gauge, Network, TrendingUp } from 'lucide-react';
import { useState } from 'react';
import { BarChart, Card, CardContent, CardHeader, DataTable, DonutChart, ErrorState, PageHeader, Select, Skeleton, StatCard, UsageMeter, type Column } from '@/components/ui';
import { formatBytes, formatMB, formatNumber, formatPercent } from '@/lib/format';
import { t } from '@/lib/i18n';
import { useAccount, useAccountId } from '@/lib/modules';
import { useApi } from '@/lib/query';
import { chartBytes, lastMonths, monthLabel, shortDay, useAccountDomains } from '../api';
import { DomainFilter } from '../components/Filters';

interface BwRes {
  month: string; domain: string | null; total_bytes: number; total_mb: number; limit_mb: number; percent: number | null; remaining_mb: number | null; projected_mb: number | null;
  days: { day: string; bytes: number; hits: number }[];
  domains: { domain: string; bytes: number; hits: number }[];
}
interface HistRes { limit_mb: number; items: { month: string; bytes: number; hits: number }[] }

export default function Bandwidth() {
  const accountId = useAccountId();
  const { account } = useAccount();
  const base = `/api/accounts/${accountId}/metrics`;
  const domains = useAccountDomains(accountId);
  const months = lastMonths(13);
  const [month, setMonth] = useState(months[0]!);
  const [domain, setDomain] = useState('');
  const q = useApi<BwRes>(`${base}/bandwidth`, { params: { month, ...(domain && { domain }) }, keepPrevious: true });
  const hist = useApi<HistRes>(`${base}/bandwidth/history`, { params: { months: 12 } });
  const d = q.data;

  const cols: Column<BwRes['domains'][number]>[] = [
    { key: 'domain', header: 'Domain', primary: true, sortable: true },
    { key: 'bytes', header: t('Transfer data', 'Data transfer'), align: 'right', sortable: true, render: (r) => formatBytes(r.bytes) },
    { key: 'hits', header: t('Permintaan', 'Requests'), align: 'right', sortable: true, render: (r) => formatNumber(r.hits) },
    { key: 'share', header: t('Porsi', 'Share'), align: 'right', hideBelowLg: true, render: (r) => (d && d.total_bytes > 0 ? formatPercent((r.bytes / d.total_bytes) * 100, 1) : '—') },
  ];

  if (q.error && !d) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={Network}
        title="Bandwidth"
        description={t('Jumlah data yang dikirim situs Anda ke pengunjung. Kuota dihitung per bulan kalender.', 'How much data your sites send to visitors. The quota is counted per calendar month.')}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <DomainFilter value={domain} onChange={setDomain} domains={domains.length ? domains : account?.primary_domain ? [account.primary_domain] : []} />
            <label className="flex items-center gap-2 text-sm text-fg-muted">
              <CalendarClock className="size-4" aria-hidden />
              <Select aria-label={t('Bulan', 'Month')} className="w-44" selectSize="sm" value={month} onChange={(e) => setMonth(e.target.value)} options={months.map((m) => ({ value: m, label: monthLabel(m) }))} />
            </label>
          </div>
        }
      />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard loading={!d} icon={Network} label={t('Terpakai', 'Used')} value={formatBytes(d?.total_bytes ?? 0)} hint={monthLabel(month)} />
        <StatCard loading={!d} icon={Gauge} tone="info" label={t('Kuota bulanan', 'Monthly quota')} value={d ? formatMB(d.limit_mb, { zeroIsUnlimited: true }) : '—'} hint={d && d.percent !== null ? t(`${formatPercent(d.percent, 1)} terpakai`, `${formatPercent(d.percent, 1)} used`) : undefined} />
        <StatCard loading={!d} icon={Gauge} tone="success" label={t('Sisa kuota', 'Remaining')} value={d?.remaining_mb === null || d?.remaining_mb === undefined ? t('Tanpa batas', 'Unlimited') : formatMB(d.remaining_mb)} />
        <StatCard loading={!d} icon={TrendingUp} tone="warning" label={t('Perkiraan akhir bulan', 'Projected month end')} value={d?.projected_mb == null ? '—' : formatMB(d.projected_mb)} hint={d?.projected_mb == null ? t('Hanya untuk bulan berjalan', 'Current month only') : undefined} />
      </div>

      {d && d.limit_mb > 0 && !domain && (
        <Card><CardContent><UsageMeter label={t('Bandwidth bulan ini', 'Bandwidth this month')} value={d.total_mb} limit={d.limit_mb} unit="mb" icon={Network} /></CardContent></Card>
      )}

      <Card>
        <CardHeader title={t('Transfer data per hari', 'Daily data transfer')} description={monthLabel(month)} />
        <CardContent>
          {!d ? <Skeleton className="h-64 w-full" /> : d.total_bytes === 0 ? (
            <p className="py-10 text-center text-sm text-fg-muted">{t('Belum ada transfer data di bulan ini.', 'No data transfer this month yet.')}</p>
          ) : (
            <BarChart height={260} data={d.days} xKey="day" xFormatter={shortDay} valueFormatter={chartBytes} series={[{ key: 'bytes', label: t('Transfer data', 'Data transfer') }]} hideLegend />
          )}
        </CardContent>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title={t('Per domain', 'Per domain')} description={t('Domain mana yang paling banyak memakai bandwidth.', 'Which domains use the most bandwidth.')} />
          <CardContent className="grid gap-4">
            {!d ? <Skeleton className="h-48 w-full" /> : (
              <>
                {d.domains.some((x) => x.bytes > 0) && (
                  <DonutChart height={200} hideLegend data={d.domains.filter((x) => x.bytes > 0).map((x) => ({ label: x.domain, value: x.bytes }))} valueFormatter={chartBytes} centerLabel="Total" centerValue={formatBytes(d.total_bytes)} />
                )}
                <DataTable rows={d.domains} columns={cols} rowKey={(r) => r.domain} pageSize={10} card={false} empty={{ title: t('Belum ada data', 'No data yet'), description: t('Data muncul setelah ada pengunjung.', 'Data appears once visitors arrive.') }} />
              </>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader title={t('12 bulan terakhir', 'Last 12 months')} description={t('Bandingkan pemakaian dari bulan ke bulan.', 'Compare usage month by month.')} />
          <CardContent>
            {!hist.data ? <Skeleton className="h-64 w-full" /> : (
              <BarChart height={300} data={hist.data.items} xKey="month" xFormatter={(m) => monthLabel(String(m)).replace(/ \d{4}$/, '')} valueFormatter={chartBytes} series={[{ key: 'bytes', label: t('Transfer data', 'Data transfer') }]} hideLegend />
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
