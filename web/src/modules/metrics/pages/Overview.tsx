import { Activity, BarChart3, Cpu, Eye, FileText, HardDrive, Network, RefreshCw, ScanSearch, TriangleAlert, Users } from 'lucide-react';
import { useState } from 'react';
import {
  AreaChart, Button, Card, CardContent, CardHeader, DataTable, DonutChart, EmptyState, ErrorState, JobProgressDialog, PageHeader, Progress,
  Skeleton, StatCard, UsageMeter, type Column,
} from '@/components/ui';
import { formatBytes, formatMB, formatNumber, formatPercent, formatRelative } from '@/lib/format';
import { t } from '@/lib/i18n';
import { hostingPath, useAccountId } from '@/lib/modules';
import { invalidate, useApi, useApiMutation } from '@/lib/query';
import { shortDay } from '../api';

interface OverviewRes {
  features: Record<string, boolean>;
  usage_updated_at: string | null;
  disk: { used_mb: number; limit_mb: number; percent: number | null; inodes_used: number; inodes_limit: number };
  bandwidth: { used_mb: number; limit_mb: number; percent: number | null; month: string };
  visitors: null | {
    today: { hits: number; pages: number; uniques: number; bandwidth_bytes: number; errors_4xx: number; errors_5xx: number };
    last_7_days: { day: string; hits: number; bandwidth_bytes: number; uniques: number }[];
  };
  resources: null | {
    current: { ts: number; cpu_percent: number; mem_mb: number; procs: number } | null;
    limits: { cpu_percent: number; memory_mb: number; max_processes: number };
  };
}
interface DiskRes {
  used_mb: number; limit_mb: number; inodes_used: number; inodes_limit: number; updated_at: string | null;
  breakdown: { name: string; size_mb: number; inodes: number }[];
  breakdown_scanned_at: string | null;
}

export default function Overview() {
  const accountId = useAccountId();
  const base = `/api/accounts/${accountId}/metrics`;
  const q = useApi<OverviewRes>(`${base}/overview`);
  const disk = useApi<DiskRes>(`${base}/disk`);
  const [jobId, setJobId] = useState<number | null>(null);

  const refresh = useApiMutation({
    url: `${base}/refresh`,
    invalidate: [base, `/api/accounts/${accountId}`],
    success: { id: 'Berhasil memperbarui statistik', en: 'Statistics updated' },
  });
  const scan = useApiMutation<void, { job: { id: number } }>({
    url: `${base}/disk/refresh`,
    onSuccess: (res) => setJobId(res.job.id),
  });

  const o = q.data;
  const f = o?.features ?? {};
  const v = o?.visitors;
  const r = o?.resources;

  const links = [
    { show: f.visitors !== false, to: 'metrics/visitors', icon: Users, title: t('Pengunjung', 'Visitors'), text: t('Siapa yang membuka situs Anda dan halaman apa yang dibaca.', 'Who visits your site and which pages they read.') },
    { show: f.bandwidth !== false, to: 'metrics/bandwidth', icon: Network, title: 'Bandwidth', text: t('Pemakaian transfer data per hari dan per domain.', 'Data transfer per day and per domain.') },
    { show: f.logs !== false, to: 'metrics/logs', icon: FileText, title: t('Log akses & error', 'Access & error logs'), text: t('Lihat catatan permintaan dan error, atau unduh log mentah.', 'Browse requests and errors, or download raw logs.') },
    { show: f.resource_usage !== false, to: 'metrics/resources', icon: Cpu, title: t('Pemakaian resource', 'Resource usage'), text: t('Grafik CPU, memori, dan I/O akun Anda.', 'CPU, memory and I/O charts for your account.') },
  ].filter((l) => l.show);

  const cols: Column<DiskRes['breakdown'][number]>[] = [
    { key: 'name', header: t('Folder', 'Folder'), primary: true, mono: true, sortable: true },
    { key: 'size_mb', header: t('Ukuran', 'Size'), align: 'right', sortable: true, render: (r2) => formatMB(r2.size_mb) },
    {
      key: 'share', header: t('Porsi', 'Share'), hideBelowLg: true, width: '200px',
      render: (r2) => <Progress value={disk.data && disk.data.used_mb > 0 ? (r2.size_mb / disk.data.used_mb) * 100 : 0} tone="primary" size="sm" />,
    },
    { key: 'inodes', header: 'Inode', align: 'right', sortable: true, render: (r2) => formatNumber(r2.inodes) },
  ];

  if (q.error && !o) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={BarChart3}
        title={t('Statistik', 'Statistics')}
        description={t('Ringkasan pengunjung, bandwidth, penyimpanan, dan pemakaian resource akun Anda.', 'A summary of visitors, bandwidth, storage and resource use for your account.')}
        actions={
          <>
            <Button variant="outline" icon={RefreshCw} loading={refresh.isPending} onClick={() => refresh.mutate(undefined as never)}>
              {t('Perbarui data', 'Refresh data')}
            </Button>
            <Button variant="outline" icon={ScanSearch} loading={scan.isPending} onClick={() => scan.mutate(undefined as never)}>
              {t('Hitung ulang penyimpanan', 'Recalculate storage')}
            </Button>
          </>
        }
      />

      {v === null && (
        <p className="text-sm text-fg-muted">{t('Statistik pengunjung tidak termasuk dalam paket hosting Anda.', 'Visitor statistics are not included in your hosting package.')}</p>
      )}

      {v !== null && (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <StatCard loading={q.isLoading} icon={Users} label={t('Pengunjung hari ini', 'Visitors today')} value={formatNumber(v?.today.uniques ?? 0)} hint={t('Alamat IP unik, tanpa bot', 'Unique IPs, bots excluded')} />
          <StatCard loading={q.isLoading} icon={Eye} tone="info" label={t('Kunjungan hari ini', 'Hits today')} value={formatNumber(v?.today.hits ?? 0)} hint={t(`${formatNumber(v?.today.pages ?? 0)} halaman dibuka`, `${formatNumber(v?.today.pages ?? 0)} pages viewed`)} />
          <StatCard loading={q.isLoading} icon={Network} tone="success" label={t('Bandwidth hari ini', 'Bandwidth today')} value={formatBytes(v?.today.bandwidth_bytes ?? 0)} />
          <StatCard
            loading={q.isLoading}
            icon={TriangleAlert}
            tone={(v?.today.errors_5xx ?? 0) > 0 ? 'danger' : (v?.today.errors_4xx ?? 0) > 0 ? 'warning' : 'neutral'}
            label={t('Halaman error hari ini', 'Error pages today')}
            value={formatNumber((v?.today.errors_4xx ?? 0) + (v?.today.errors_5xx ?? 0))}
            hint={t(`${formatNumber(v?.today.errors_4xx ?? 0)} tidak ditemukan, ${formatNumber(v?.today.errors_5xx ?? 0)} error server`, `${formatNumber(v?.today.errors_4xx ?? 0)} not found, ${formatNumber(v?.today.errors_5xx ?? 0)} server errors`)}
          />
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-1">
          <CardHeader
            icon={HardDrive}
            title={t('Pemakaian kuota', 'Quota usage')}
            description={o?.usage_updated_at ? t(`Diperbarui ${formatRelative(o.usage_updated_at)}`, `Updated ${formatRelative(o.usage_updated_at)}`) : undefined}
          />
          <CardContent className="grid gap-4">
            {q.isLoading || !o ? (
              <>
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
              </>
            ) : (
              <>
                <UsageMeter label={t('Penyimpanan', 'Disk space')} value={o.disk.used_mb} limit={o.disk.limit_mb} unit="mb" icon={HardDrive} />
                <UsageMeter label={t('Jumlah file (inode)', 'File count (inodes)')} value={o.disk.inodes_used} limit={o.disk.inodes_limit} />
                <UsageMeter label={t('Bandwidth bulan ini', 'Bandwidth this month')} value={o.bandwidth.used_mb} limit={o.bandwidth.limit_mb} unit="mb" icon={Network} />
                {r?.current && (
                  <>
                    <UsageMeter label={t('CPU (100 = 1 core)', 'CPU (100 = 1 core)')} value={Math.round(r.current.cpu_percent * 10) / 10} limit={r.limits.cpu_percent} icon={Cpu} />
                    <UsageMeter label={t('Memori', 'Memory')} value={Math.round(r.current.mem_mb)} limit={r.limits.memory_mb} unit="mb" icon={Activity} />
                  </>
                )}
              </>
            )}
          </CardContent>
        </Card>

        {v !== null && (
          <Card className="lg:col-span-2">
            <CardHeader icon={Users} title={t('Kunjungan 7 hari terakhir', 'Visits in the last 7 days')} description={t('Kunjungan dan pengunjung unik per hari.', 'Hits and unique visitors per day.')} />
            <CardContent>
              {q.isLoading || !v ? (
                <Skeleton className="h-64 w-full" />
              ) : (
                <AreaChart
                  data={v.last_7_days}
                  xKey="day"
                  xFormatter={shortDay}
                  valueFormatter={(n) => formatNumber(n)}
                  series={[{ key: 'hits', label: t('Kunjungan', 'Hits') }, { key: 'uniques', label: t('Pengunjung unik', 'Unique visitors') }]}
                />
              )}
            </CardContent>
          </Card>
        )}
      </div>

      {links.length > 0 && (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {links.map((l) => (
            <Card key={l.to} interactive>
              <CardContent className="grid gap-2">
                <div className="flex items-center gap-2 font-semibold">
                  <l.icon className="size-5 text-primary-text" aria-hidden />
                  <Button variant="link" to={hostingPath(accountId, l.to)} className="h-auto p-0 font-semibold">{l.title}</Button>
                </div>
                <p className="text-sm text-fg-muted">{l.text}</p>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <Card>
        <CardHeader
          icon={HardDrive}
          title={t('Isi penyimpanan', 'What uses your storage')}
          description={
            disk.data?.breakdown_scanned_at
              ? t(`Dihitung ${formatRelative(disk.data.breakdown_scanned_at)}`, `Calculated ${formatRelative(disk.data.breakdown_scanned_at)}`)
              : t('Rincian per folder di akun Anda.', 'Breakdown by folder in your account.')
          }
        />
        <CardContent className="grid gap-6">
          {disk.error ? (
            <ErrorState error={disk.error} onRetry={() => disk.refetch()} />
          ) : disk.isLoading ? (
            <Skeleton className="h-48 w-full" />
          ) : !disk.data || disk.data.breakdown.length === 0 ? (
            <EmptyState
              compact
              icon={HardDrive}
              title={t('Rincian penyimpanan belum tersedia', 'No storage breakdown yet')}
              description={t('Hitung ulang penyimpanan untuk melihat folder mana yang paling besar.', 'Recalculate storage to see which folders are the biggest.')}
              action={<Button icon={ScanSearch} loading={scan.isPending} onClick={() => scan.mutate(undefined as never)}>{t('Hitung sekarang', 'Calculate now')}</Button>}
            />
          ) : (
            <div className="grid gap-6 lg:grid-cols-[minmax(0,280px)_1fr] lg:items-start">
              <DonutChart
                height={240}
                data={disk.data.breakdown.filter((b) => b.size_mb > 0).map((b) => ({ label: b.name, value: b.size_mb }))}
                valueFormatter={(n) => formatMB(n)}
                centerLabel={t('Terpakai', 'Used')}
                centerValue={formatMB(disk.data.used_mb)}
                hideLegend
              />
              <DataTable rows={disk.data.breakdown} columns={cols} rowKey={(r) => r.name} pageSize={10} card={false} />
            </div>
          )}
          {disk.data && disk.data.limit_mb > 0 && (
            <p className="text-sm text-fg-muted">
              {t(`Terpakai ${formatMB(disk.data.used_mb)} dari ${formatMB(disk.data.limit_mb)} (${formatPercent((disk.data.used_mb / disk.data.limit_mb) * 100, 1)}).`, `${formatMB(disk.data.used_mb)} of ${formatMB(disk.data.limit_mb)} used (${formatPercent((disk.data.used_mb / disk.data.limit_mb) * 100, 1)}).`)}
            </p>
          )}
        </CardContent>
      </Card>

      <JobProgressDialog
        jobId={jobId}
        onClose={() => setJobId(null)}
        title={t('Menghitung penyimpanan', 'Calculating storage')}
        description={t('Kami mengukur ukuran folder Anda. Ini bisa memakan waktu beberapa saat.', 'We are measuring your folders. This can take a moment.')}
        successMessage={t('Penyimpanan berhasil dihitung ulang', 'Storage recalculated successfully')}
        onDone={() => { void invalidate(base, `/api/accounts/${accountId}`); }}
      />
    </div>
  );
}
