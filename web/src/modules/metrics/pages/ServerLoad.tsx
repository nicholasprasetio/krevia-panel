import { Activity, ArrowDownUp, Clock, Cpu, HardDrive, MemoryStick, RefreshCw, Server } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { AreaChart, Badge, Button, Card, CardContent, CardHeader, DataTable, ErrorState, PageHeader, Select, Skeleton, StatCard, UsageMeter, type Column } from '@/components/ui';
import { formatDuration, formatMB, formatNumber, formatPercent } from '@/lib/format';
import { t } from '@/lib/i18n';
import { useApi, useApiMutation } from '@/lib/query';
import { formatRate, tsLabel } from '../api';

interface ServerRes {
  mode: string; ts: number; hostname: string; platform: string;
  cpu: { cores: number; model: string; percent: number; user: number; system: number; iowait: number; steal: number };
  load: [number, number, number];
  mem: { total_mb: number; used_mb: number; available_mb: number; cached_mb: number; buffers_mb: number; percent: number };
  swap: { total_mb: number; used_mb: number; percent: number };
  uptime_s: number;
  disks: { device: string; mount: string; total_mb: number; used_mb: number; free_mb: number; percent: number }[];
  net: { rx_bps: number; tx_bps: number };
  io: { read_bps: number; write_bps: number };
  processes: { total: number; running: number };
}
interface HistRes { range: string; points: { ts: number; cpu: number; load1: number; load5: number; mem_used_mb: number; mem_total_mb: number; swap_used_mb: number; disk_used_pct: number; net_rx_bps: number; net_tx_bps: number; io_read_bps: number; io_write_bps: number; procs: number }[] }
interface Service { key: string; label: string; running: boolean; processes: number; threads: number; cpu_percent: number; mem_mb: number; mem_percent: number }

const BASE = '/api/admin/metrics';

export default function ServerLoad() {
  const [range, setRange] = useState('24h');
  const live = useApi<ServerRes>(`${BASE}/server`, { refetchInterval: 5000, staleTime: 0 });
  const hist = useApi<HistRes>(`${BASE}/server/history`, { params: { range }, keepPrevious: true, refetchInterval: 60_000 });
  const svc = useApi<{ items: Service[] }>(`${BASE}/services`, { refetchInterval: 15_000, staleTime: 0 });
  const sample = useApiMutation({ url: `${BASE}/server/sample`, invalidate: [`${BASE}/server`], success: { id: 'Berhasil mengambil sampel server', en: 'Server sample taken' } });
  const s = live.data;
  const h = hist.data;
  const xf = tsLabel(range === '7d' || range === '30d');
  const memPts = h?.points.map((p) => ({ ...p, mem_pct: p.mem_total_mb ? (p.mem_used_mb / p.mem_total_mb) * 100 : 0 })) ?? [];
  const pct = (n: number) => formatPercent(n, 1);
  const overloaded = !!s && s.load[0] > s.cpu.cores;

  const cols: Column<Service>[] = [
    { key: 'label', header: t('Layanan', 'Service'), primary: true, sortable: true, render: (r) => <span className="font-medium">{r.label}</span> },
    { key: 'running', header: t('Status', 'Status'), sortable: true, render: (r) => <Badge dot tone={r.running ? 'success' : 'neutral'} size="sm">{r.running ? t('Berjalan', 'Running') : t('Tidak aktif', 'Not running')}</Badge> },
    { key: 'cpu_percent', header: 'CPU', align: 'right', sortable: true, render: (r) => formatPercent(r.cpu_percent, 1) },
    { key: 'mem_mb', header: t('Memori', 'Memory'), align: 'right', sortable: true, render: (r) => formatMB(r.mem_mb) },
    { key: 'processes', header: t('Proses', 'Processes'), align: 'right', hideBelowLg: true, sortable: true },
    { key: 'threads', header: 'Thread', align: 'right', hideBelowLg: true, sortable: true },
  ];

  if (live.error && !s) return <ErrorState error={live.error} onRetry={() => live.refetch()} />;

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={Server}
        title={t('Beban server', 'Server load')}
        description={s ? `${s.hostname} - ${s.platform}` : t('Kondisi server saat ini: CPU, memori, disk, dan jaringan.', 'Current server health: CPU, memory, disks and network.')}
        badge={s?.mode === 'sim' ? <Badge tone="warning" size="sm">{t('Simulasi', 'Simulation')}</Badge> : undefined}
        actions={<Button variant="outline" icon={RefreshCw} loading={sample.isPending} onClick={() => sample.mutate(undefined as never)}>{t('Ambil sampel sekarang', 'Take a sample now')}</Button>}
      />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard loading={!s} icon={Cpu} tone={s && s.cpu.percent >= 90 ? 'danger' : s && s.cpu.percent >= 70 ? 'warning' : 'primary'} label="CPU" value={pct(s?.cpu.percent ?? 0)}
          hint={s ? `${s.cpu.cores} core · user ${formatPercent(s.cpu.user, 1)} / system ${formatPercent(s.cpu.system, 1)} / iowait ${formatPercent(s.cpu.iowait, 1)}` : undefined} />
        <StatCard loading={!s} icon={Activity} tone={overloaded ? 'danger' : 'info'} label={t('Load rata-rata', 'Load average')} value={s ? s.load.map((n) => formatNumber(n, { minimumFractionDigits: 2, maximumFractionDigits: 2 })).join(' / ') : '—'}
          hint={overloaded ? t('Melebihi jumlah core, server sedang sibuk', 'Above the core count, server is busy') : t('1 / 5 / 15 menit', '1 / 5 / 15 minutes')} />
        <StatCard loading={!s} icon={MemoryStick} tone={s && s.mem.percent >= 90 ? 'danger' : s && s.mem.percent >= 75 ? 'warning' : 'success'} label={t('Memori (RAM)', 'Memory (RAM)')} value={pct(s?.mem.percent ?? 0)}
          hint={s ? `${formatMB(s.mem.used_mb)} / ${formatMB(s.mem.total_mb)}` : undefined} />
        <StatCard loading={!s} icon={Clock} tone="neutral" label={t('Aktif sejak', 'Uptime')} value={s ? formatDuration(s.uptime_s) : '—'}
          hint={s ? t(`${formatNumber(s.processes.total)} proses, ${s.processes.running} berjalan`, `${formatNumber(s.processes.total)} processes, ${s.processes.running} running`) : undefined} />
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader icon={HardDrive} title={t('Disk', 'Disks')} description={t('Ruang penyimpanan di server.', 'Storage space on the server.')} />
          <CardContent className="grid gap-4">
            {!s ? <Skeleton className="h-32 w-full" /> : s.disks.map((dk) => (
              <UsageMeter key={`${dk.device}-${dk.mount}`} label={`${dk.mount} (${dk.device})`} value={dk.used_mb} limit={dk.total_mb} unit="mb" />
            ))}
            {s && s.swap.total_mb > 0 && <UsageMeter label="Swap" value={s.swap.used_mb} limit={s.swap.total_mb} unit="mb" icon={MemoryStick} />}
          </CardContent>
        </Card>
        <Card>
          <CardHeader icon={ArrowDownUp} title={t('Jaringan & disk I/O', 'Network & disk I/O')} description={t('Kecepatan saat ini.', 'Current speed.')} />
          <CardContent className="grid gap-3 text-sm">
            {!s ? <Skeleton className="h-32 w-full" /> : (
              <>
                <Row label={t('Jaringan masuk', 'Network in')} value={formatRate(s.net.rx_bps)} />
                <Row label={t('Jaringan keluar', 'Network out')} value={formatRate(s.net.tx_bps)} />
                <Row label={t('Baca disk', 'Disk read')} value={formatRate(s.io.read_bps)} />
                <Row label={t('Tulis disk', 'Disk write')} value={formatRate(s.io.write_bps)} />
                <Row label={t('Cache memori', 'Memory cache')} value={formatMB(s.mem.cached_mb + s.mem.buffers_mb)} />
                <Row label={t('Prosesor', 'Processor')} value={s.cpu.model} />
              </>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader
          title={t('Riwayat', 'History')}
          description={t('Dicatat tiap menit dan disimpan sesuai pengaturan retensi.', 'Sampled every minute and kept according to the retention setting.')}
          actions={
            <Select aria-label={t('Rentang waktu', 'Time range')} className="w-40" selectSize="sm" value={range} onChange={(e) => setRange(e.target.value)}
              options={[{ value: '1h', label: t('1 jam', '1 hour') }, { value: '6h', label: t('6 jam', '6 hours') }, { value: '24h', label: t('24 jam', '24 hours') }, { value: '7d', label: t('7 hari', '7 days') }, { value: '30d', label: t('30 hari', '30 days') }]} />
          }
        />
        <CardContent className="grid grid-cols-1 gap-8 lg:grid-cols-2">
          {!h ? <Skeleton className="h-64 w-full lg:col-span-2" /> : h.points.length === 0 ? (
            <p className="py-10 text-center text-sm text-fg-muted lg:col-span-2">{t('Belum ada riwayat. Ambil sampel pertama dengan tombol di atas.', 'No history yet. Take the first sample with the button above.')}</p>
          ) : (
            <>
              <Chart title="CPU (%)"><AreaChart height={220} hideLegend data={h.points} xKey="ts" xFormatter={xf} valueFormatter={pct} series={[{ key: 'cpu', label: 'CPU' }]} /></Chart>
              <Chart title={t('Load rata-rata', 'Load average')}><AreaChart height={220} data={h.points} xKey="ts" xFormatter={xf} valueFormatter={(n) => formatNumber(n, { maximumFractionDigits: 2 })} series={[{ key: 'load1', label: t('1 menit', '1 min') }, { key: 'load5', label: t('5 menit', '5 min'), color: 'var(--kp-chart-3)' }]} /></Chart>
              <Chart title={t('Memori terpakai (%)', 'Memory used (%)')}><AreaChart height={220} hideLegend data={memPts} xKey="ts" xFormatter={xf} valueFormatter={pct} series={[{ key: 'mem_pct', label: 'RAM', color: 'var(--kp-chart-2)' }]} /></Chart>
              <Chart title={t('Jaringan', 'Network')}><AreaChart height={220} data={h.points} xKey="ts" xFormatter={xf} valueFormatter={formatRate} series={[{ key: 'net_rx_bps', label: t('Masuk', 'In') }, { key: 'net_tx_bps', label: t('Keluar', 'Out'), color: 'var(--kp-chart-4)' }]} /></Chart>
              <Chart title={t('Disk I/O', 'Disk I/O')}><AreaChart height={220} data={h.points} xKey="ts" xFormatter={xf} valueFormatter={formatRate} series={[{ key: 'io_read_bps', label: t('Baca', 'Read') }, { key: 'io_write_bps', label: t('Tulis', 'Write'), color: 'var(--kp-chart-4)' }]} /></Chart>
              <Chart title={t('Jumlah proses', 'Process count')}><AreaChart height={220} hideLegend data={h.points} xKey="ts" xFormatter={xf} valueFormatter={(n) => formatNumber(Math.round(n))} series={[{ key: 'procs', label: t('Proses', 'Processes'), color: 'var(--kp-chart-6)' }]} /></Chart>
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader title={t('Pemakaian per layanan', 'Usage per service')} description={t('Memori dihitung dari RSS tiap proses, jadi bisa sedikit lebih besar dari kenyataan.', 'Memory is the sum of each process RSS, so it can read a little higher than reality.')} />
        <CardContent>
          {svc.error ? <ErrorState error={svc.error} onRetry={() => void svc.refetch()} /> : (
            <DataTable rows={svc.data?.items ?? []} loading={svc.isLoading} columns={cols} rowKey={(r) => r.key} pageSize={20} card={false} hidePagination />
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <span className="text-fg-muted">{label}</span>
      <span className="min-w-0 truncate text-right font-medium" title={value}>{value}</span>
    </div>
  );
}
function Chart({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="grid min-w-0 gap-2">
      <h3 className="text-sm font-semibold">{title}</h3>
      {children}
    </div>
  );
}
