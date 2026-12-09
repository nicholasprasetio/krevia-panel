import { Eye, FileText, Network, TriangleAlert, Users } from 'lucide-react';
import { useState } from 'react';
import {
  AreaChart, BarChart, Card, CardContent, CardHeader, DonutChart, ErrorState, PageHeader, Select, Skeleton, StatCard, Tabs, TabsContent, TabsList, TabsTrigger,
} from '@/components/ui';
import { formatBytes, formatDate, formatNumber } from '@/lib/format';
import { t } from '@/lib/i18n';
import { useAccountId, useAccount } from '@/lib/modules';
import { useApi } from '@/lib/query';
import { bucketLabel, pctChange, useAccountDomains, type VisitorsResponse } from '../api';
import { DomainFilter, RangeFilter } from '../components/Filters';
import TopList, { type TopKind } from '../components/TopList';

export default function Visitors() {
  const accountId = useAccountId();
  const { account } = useAccount();
  const base = `/api/accounts/${accountId}/metrics`;
  const domains = useAccountDomains(accountId);
  const [range, setRange] = useState('7d');
  const [domain, setDomain] = useState('');
  const [interval, setInterval] = useState<'auto' | 'hour' | 'day'>('auto');
  const [tab, setTab] = useState<TopKind>('page');

  // Hourly points are only allowed up to 14 days (server answers 400 otherwise).
  const long = ['30d', '90d', 'month', 'last_month', 'year'].includes(range);
  const params: Record<string, string> = { range, ...(domain && { domain }) };
  if (interval !== 'auto' && !(interval === 'hour' && long)) params.interval = interval;
  const q = useApi<VisitorsResponse>(`${base}/visitors`, { params, keepPrevious: true });
  const d = q.data;
  const tot = d?.totals;
  const prev = d?.previous;

  const tabs: { value: TopKind; label: string }[] = [
    { value: 'page', label: t('Halaman', 'Pages') },
    { value: 'referrer', label: t('Asal', 'Referrers') },
    { value: 'browser', label: 'Browser' },
    { value: 'os', label: 'OS' },
    { value: 'device', label: t('Perangkat', 'Devices') },
    { value: 'status', label: 'Status' },
    { value: 'bot', label: 'Bot' },
    { value: 'ip', label: 'IP' },
    { value: 'not-found', label: t('404', '404') },
  ];

  if (q.error && !d) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;

  const statusData = tot
    ? [
        { label: t('Berhasil (2xx)', 'Success (2xx)'), value: tot.status.s2xx, color: 'var(--kp-chart-2)' },
        { label: t('Dialihkan (3xx)', 'Redirected (3xx)'), value: tot.status.s3xx, color: 'var(--kp-chart-1)' },
        { label: t('Tidak ditemukan (4xx)', 'Not found (4xx)'), value: tot.status.s4xx, color: 'var(--kp-chart-3)' },
        { label: t('Error server (5xx)', 'Server error (5xx)'), value: tot.status.s5xx, color: 'var(--kp-chart-5)' },
      ].filter((x) => x.value > 0)
    : [];

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={Users}
        title={t('Pengunjung', 'Visitors')}
        description={t('Lihat siapa yang membuka situs Anda, halaman apa yang paling populer, dan dari mana mereka datang.', 'See who visits your site, which pages are most popular and where visitors come from.')}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <DomainFilter value={domain} onChange={setDomain} domains={domains.length ? domains : account?.primary_domain ? [account.primary_domain] : []} />
            <RangeFilter value={range} onChange={setRange} />
          </div>
        }
      />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard loading={!tot} icon={Users} label={t('Pengunjung unik', 'Unique visitors')} value={formatNumber(tot?.uniques ?? 0)}
          trend={tot && pctChange(tot.uniques, prev?.uniques) !== undefined ? { value: pctChange(tot.uniques, prev?.uniques)!, label: t('dari periode lalu', 'vs previous period') } : undefined} hint={t('Tanpa bot', 'Bots excluded')} />
        <StatCard loading={!tot} icon={FileText} tone="info" label={t('Halaman dibuka', 'Page views')} value={formatNumber(tot?.pages ?? 0)}
          trend={tot && pctChange(tot.pages, prev?.pages) !== undefined ? { value: pctChange(tot.pages, prev?.pages)!, label: t('dari periode lalu', 'vs previous period') } : undefined} />
        <StatCard loading={!tot} icon={Eye} tone="neutral" label={t('Semua permintaan', 'All requests')} value={formatNumber(tot?.hits ?? 0)}
          hint={t(`${formatNumber(tot?.bots ?? 0)} dari bot`, `${formatNumber(tot?.bots ?? 0)} from bots`)}
          trend={tot && pctChange(tot.hits, prev?.hits) !== undefined ? { value: pctChange(tot.hits, prev?.hits)!, label: t('dari periode lalu', 'vs previous period') } : undefined} />
        <StatCard loading={!tot} icon={Network} tone="success" label="Bandwidth" value={formatBytes(tot?.bandwidth_bytes ?? 0)}
          trend={tot && pctChange(tot.bandwidth_bytes, prev?.bandwidth_bytes) !== undefined ? { value: pctChange(tot.bandwidth_bytes, prev?.bandwidth_bytes)!, label: t('dari periode lalu', 'vs previous period') } : undefined} />
      </div>

      <Card>
        <CardHeader
          title={t('Kunjungan dari waktu ke waktu', 'Visits over time')}
          description={d ? (d.range.from === d.range.to ? formatDate(d.range.from) : `${formatDate(d.range.from)} – ${formatDate(d.range.to)}`) : undefined}
          actions={
            <Select
              aria-label={t('Satuan waktu grafik', 'Chart interval')}
              className="w-36"
              selectSize="sm"
              value={interval}
              onChange={(e) => setInterval(e.target.value as 'auto' | 'hour' | 'day')}
              options={[
                { value: 'auto', label: t('Otomatis', 'Automatic') },
                { value: 'hour', label: t('Per jam', 'Hourly'), disabled: long },
                { value: 'day', label: t('Per hari', 'Daily') },
              ]}
            />
          }
        />
        <CardContent>
          {!d ? (
            <Skeleton className="h-72 w-full" />
          ) : d.series.every((p) => p.hits === 0) ? (
            <p className="py-10 text-center text-sm text-fg-muted">{t('Belum ada kunjungan pada rentang ini.', 'No visits in this range yet.')}</p>
          ) : (
            <AreaChart
              height={280}
              data={d.series}
              xKey="t"
              xFormatter={bucketLabel}
              valueFormatter={(n) => formatNumber(n)}
              series={[
                { key: 'hits', label: t('Permintaan', 'Requests') },
                { key: 'pages', label: t('Halaman dibuka', 'Page views') },
                ...(d.interval === 'day' ? [{ key: 'uniques', label: t('Pengunjung unik', 'Unique visitors') }] : []),
              ]}
            />
          )}
        </CardContent>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title={t('Hasil permintaan', 'Request results')} description={t('Berapa banyak halaman yang berhasil dibuka dan berapa yang error.', 'How many pages loaded fine and how many failed.')} />
          <CardContent>
            {!d ? (
              <Skeleton className="h-60 w-full" />
            ) : statusData.length === 0 ? (
              <p className="py-10 text-center text-sm text-fg-muted">{t('Belum ada data.', 'No data yet.')}</p>
            ) : (
              <DonutChart height={240} data={statusData} valueFormatter={(n) => formatNumber(n)} centerLabel={t('Total', 'Total')} centerValue={formatNumber(tot?.hits ?? 0)} />
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader
            icon={TriangleAlert}
            title={t('Halaman error per periode', 'Error pages over time')}
            description={t('Lonjakan error 404 dan 5xx perlu dicek lebih lanjut.', 'Spikes of 404 and 5xx errors deserve a closer look.')}
          />
          <CardContent>
            {!d ? (
              <Skeleton className="h-60 w-full" />
            ) : (
              <BarChart height={240} stacked data={d.series} xKey="t" xFormatter={bucketLabel} valueFormatter={(n) => formatNumber(n)}
                series={[{ key: 'errors_4xx', label: t('Tidak ditemukan (4xx)', 'Not found (4xx)'), color: 'var(--kp-chart-3)' }, { key: 'errors_5xx', label: t('Error server (5xx)', 'Server error (5xx)'), color: 'var(--kp-chart-5)' }]} />
            )}
          </CardContent>
        </Card>
      </div>

      <Card className="min-w-0">
        <CardHeader title={t('Peringkat', 'Top lists')} description={t('Pilih kategori untuk melihat peringkat teratas.', 'Pick a category to see the top entries.')} />
        <CardContent>
          <Tabs className="min-w-0" value={tab} onValueChange={(v) => setTab(v as TopKind)}>
            <TabsList>
              {tabs.map((x) => <TabsTrigger key={x.value} value={x.value}>{x.label}</TabsTrigger>)}
            </TabsList>
            {tabs.map((x) => (
              <TabsContent key={x.value} value={x.value}>
                {tab === x.value && <TopList base={base} kind={x.value} range={range} domain={domain} />}
              </TabsContent>
            ))}
          </Tabs>
        </CardContent>
      </Card>
    </div>
  );
}
