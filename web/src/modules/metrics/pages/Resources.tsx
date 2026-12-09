import { Activity, Cpu, HardDrive, MemoryStick, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { Alert, AreaChart, Card, CardContent, CardHeader, DataTable, ErrorState, PageHeader, Select, Skeleton, StatCard, UsageMeter, type Column } from '@/components/ui';
import { formatDuration, formatMB, formatNumber, formatPercent } from '@/lib/format';
import { t } from '@/lib/i18n';
import { useAccountId } from '@/lib/modules';
import { useApi } from '@/lib/query';
import { formatRate, tsLabel } from '../api';

interface Point { ts: number; cpu_percent: number; cpu_peak: number; mem_mb: number; procs: number; io_read_bps: number; io_write_bps: number }
interface ResRes {
  limits: { cpu_percent: number; memory_mb: number; max_processes: number; io_weight: number };
  sample_interval_seconds: number;
  current: (Omit<Point, 'cpu_peak'>) | null;
  range: string; from: number; to: number; bucket_seconds: number;
  points: Point[];
  summary: { cpu_avg: number; cpu_max: number; mem_avg: number; mem_max: number; procs_max: number; n: number };
  limit_hits: { cpu: number; memory: number; processes: number };
}
interface Proc { pid: number; cpu_percent: number; mem_mb: number; threads: number; uptime_seconds: number; command: string }

export default function Resources() {
  const accountId = useAccountId();
  const base = `/api/accounts/${accountId}/metrics`;
  const [range, setRange] = useState('24h');
  const q = useApi<ResRes>(`${base}/resources`, { params: { range }, keepPrevious: true, refetchInterval: 60_000 });
  const procs = useApi<{ items: Proc[] }>(`${base}/resources/processes`, { refetchInterval: 10_000 });
  const d = q.data;
  const long = ['3d', '7d', '14d'].includes(range);
  const xf = tsLabel(long);
  const hits = d ? d.limit_hits.cpu + d.limit_hits.memory + d.limit_hits.processes : 0;

  const cols: Column<Proc>[] = [
    { key: 'command', header: t('Proses', 'Process'), primary: true, mono: true, render: (p) => <span className="block max-w-[34rem] break-all" title={p.command}>{p.command}</span> },
    { key: 'pid', header: 'PID', mono: true, sortable: true, hideBelowLg: true },
    { key: 'cpu_percent', header: 'CPU', align: 'right', sortable: true, render: (p) => formatPercent(p.cpu_percent, 1) },
    { key: 'mem_mb', header: t('Memori', 'Memory'), align: 'right', sortable: true, render: (p) => formatMB(p.mem_mb) },
    { key: 'threads', header: 'Thread', align: 'right', hideBelowLg: true, sortable: true },
    { key: 'uptime_seconds', header: t('Berjalan', 'Running'), align: 'right', hideBelowLg: true, sortable: true, render: (p) => formatDuration(p.uptime_seconds) },
  ];

  if (q.error && !d) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={Cpu}
        title={t('Pemakaian resource', 'Resource usage')}
        description={t('Seberapa besar CPU, memori, dan akses disk yang dipakai akun Anda. Jika sering mentok, situs bisa melambat.', 'How much CPU, memory and disk I/O your account uses. If it often hits the limit, your sites may slow down.')}
        actions={
          <Select aria-label={t('Rentang waktu', 'Time range')} className="w-44" selectSize="sm" value={range} onChange={(e) => setRange(e.target.value)}
            options={[{ value: '1h', label: t('1 jam terakhir', 'Last hour') }, { value: '6h', label: t('6 jam terakhir', 'Last 6 hours') }, { value: '24h', label: t('24 jam terakhir', 'Last 24 hours') }, { value: '3d', label: t('3 hari terakhir', 'Last 3 days') }, { value: '7d', label: t('7 hari terakhir', 'Last 7 days') }, { value: '14d', label: t('14 hari terakhir', 'Last 14 days') }]} />
        }
      />

      {hits > 0 && d && (
        <Alert tone="warning" icon={TriangleAlert} title={t('Akun Anda beberapa kali mencapai batas resource', 'Your account hit its resource limits several times')}>
          {t(
            `Dalam rentang ini: CPU ${d.limit_hits.cpu}x, memori ${d.limit_hits.memory}x, proses ${d.limit_hits.processes}x (sampel di atas 95% batas). Pertimbangkan mengoptimalkan situs atau meningkatkan paket.`,
            `In this range: CPU ${d.limit_hits.cpu}x, memory ${d.limit_hits.memory}x, processes ${d.limit_hits.processes}x (samples above 95% of the limit). Consider optimising your site or upgrading your plan.`,
          )}
        </Alert>
      )}

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-1">
          <CardHeader title={t('Saat ini', 'Right now')} description={d ? t(`Dicatat tiap ${Math.round(d.sample_interval_seconds / 60)} menit`, `Sampled every ${Math.round(d.sample_interval_seconds / 60)} minutes`) : undefined} />
          <CardContent className="grid gap-4">
            {!d ? <Skeleton className="h-40 w-full" /> : d.current ? (
              <>
                <UsageMeter label={t('CPU (100 = 1 core)', 'CPU (100 = 1 core)')} icon={Cpu} value={Math.round(d.current.cpu_percent * 10) / 10} limit={d.limits.cpu_percent} />
                <UsageMeter label={t('Memori', 'Memory')} icon={MemoryStick} unit="mb" value={Math.round(d.current.mem_mb)} limit={d.limits.memory_mb} />
                <UsageMeter label={t('Proses', 'Processes')} icon={Activity} value={d.current.procs} limit={d.limits.max_processes} />
                <div className="grid grid-cols-2 gap-3 text-sm">
                  <div><div className="text-fg-muted">{t('Baca disk', 'Disk read')}</div><div className="font-medium">{formatRate(d.current.io_read_bps)}</div></div>
                  <div><div className="text-fg-muted">{t('Tulis disk', 'Disk write')}</div><div className="font-medium">{formatRate(d.current.io_write_bps)}</div></div>
                </div>
              </>
            ) : <p className="text-sm text-fg-muted">{t('Belum ada data sampel.', 'No samples yet.')}</p>}
          </CardContent>
        </Card>
        <div className="grid content-start gap-4 sm:grid-cols-2 lg:col-span-2">
          <StatCard loading={!d} icon={Cpu} label={t('CPU rata-rata', 'Average CPU')} value={formatPercent(d?.summary.cpu_avg ?? 0, 1)} hint={t(`Puncak ${formatPercent(d?.summary.cpu_max ?? 0, 1)}`, `Peak ${formatPercent(d?.summary.cpu_max ?? 0, 1)}`)} />
          <StatCard loading={!d} icon={MemoryStick} tone="info" label={t('Memori rata-rata', 'Average memory')} value={formatMB(d?.summary.mem_avg ?? 0)} hint={t(`Puncak ${formatMB(d?.summary.mem_max ?? 0)}`, `Peak ${formatMB(d?.summary.mem_max ?? 0)}`)} />
          <StatCard loading={!d} icon={Activity} tone="success" label={t('Proses tertinggi', 'Most processes')} value={formatNumber(d?.summary.procs_max ?? 0)} />
          <StatCard loading={!d} icon={HardDrive} tone="neutral" label={t('Jumlah sampel', 'Samples')} value={formatNumber(d?.summary.n ?? 0)} />
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader icon={Cpu} title="CPU" description={t('100% sama dengan satu core penuh.', '100% equals one full core.')} />
          <CardContent>
            {!d ? <Skeleton className="h-64 w-full" /> : d.points.length === 0 ? <p className="py-10 text-center text-sm text-fg-muted">{t('Belum ada data pada rentang ini.', 'No data in this range yet.')}</p> : (
              <AreaChart data={d.points} xKey="ts" xFormatter={xf} valueFormatter={(n) => formatPercent(n, 1)}
                series={[{ key: 'cpu_percent', label: t('Rata-rata', 'Average') }, { key: 'cpu_peak', label: t('Puncak', 'Peak'), color: 'var(--kp-chart-3)' }]} />
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader icon={MemoryStick} title={t('Memori', 'Memory')} description={d?.limits.memory_mb ? t(`Batas ${formatMB(d.limits.memory_mb)}`, `Limit ${formatMB(d.limits.memory_mb)}`) : undefined} />
          <CardContent>
            {!d ? <Skeleton className="h-64 w-full" /> : d.points.length === 0 ? <p className="py-10 text-center text-sm text-fg-muted">{t('Belum ada data pada rentang ini.', 'No data in this range yet.')}</p> : (
              <AreaChart data={d.points} xKey="ts" xFormatter={xf} valueFormatter={(n) => formatMB(n)} hideLegend series={[{ key: 'mem_mb', label: t('Memori', 'Memory'), color: 'var(--kp-chart-2)' }]} />
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader icon={HardDrive} title={t('Akses disk (I/O)', 'Disk access (I/O)')} description={t('Kecepatan baca dan tulis ke penyimpanan.', 'Read and write speed to storage.')} />
          <CardContent>
            {!d ? <Skeleton className="h-64 w-full" /> : d.points.length === 0 ? <p className="py-10 text-center text-sm text-fg-muted">{t('Belum ada data pada rentang ini.', 'No data in this range yet.')}</p> : (
              <AreaChart data={d.points} xKey="ts" xFormatter={xf} valueFormatter={(n) => formatRate(n)} series={[{ key: 'io_read_bps', label: t('Baca', 'Read') }, { key: 'io_write_bps', label: t('Tulis', 'Write'), color: 'var(--kp-chart-4)' }]} />
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader icon={Activity} title={t('Jumlah proses', 'Process count')} description={d?.limits.max_processes ? t(`Batas ${d.limits.max_processes} proses`, `Limit ${d.limits.max_processes} processes`) : undefined} />
          <CardContent>
            {!d ? <Skeleton className="h-64 w-full" /> : d.points.length === 0 ? <p className="py-10 text-center text-sm text-fg-muted">{t('Belum ada data pada rentang ini.', 'No data in this range yet.')}</p> : (
              <AreaChart data={d.points} xKey="ts" xFormatter={xf} valueFormatter={(n) => formatNumber(Math.round(n))} hideLegend series={[{ key: 'procs', label: t('Proses', 'Processes'), color: 'var(--kp-chart-6)' }]} />
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader title={t('Proses yang sedang berjalan', 'Running processes')} description={t('Diperbarui otomatis tiap 10 detik.', 'Refreshes automatically every 10 seconds.')} />
        <CardContent>
          {procs.error ? <ErrorState error={procs.error} onRetry={() => void procs.refetch()} /> : (
            <DataTable rows={procs.data?.items ?? []} loading={procs.isLoading} columns={cols} rowKey={(r) => r.pid} pageSize={10} card={false}
              empty={{ icon: Activity, title: t('Tidak ada proses berjalan', 'No running processes'), description: t('Proses muncul saat situs atau skrip Anda sedang aktif.', 'Processes appear while your sites or scripts are active.') }} />
          )}
        </CardContent>
      </Card>
    </div>
  );
}
