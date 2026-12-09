import { Activity, Clock, Cpu, HardDrive, MemoryStick, Power, RefreshCw, Server, X } from 'lucide-react';
import { useState } from 'react';
import { Alert, Button, Card, CardContent, CardHeader, ErrorState, KeyValueList, PageHeader, Skeleton, StatCard, UsageMeter } from '@/components/ui';
import { formatDateTime, formatDuration, formatMB, formatNumber, formatPercent } from '@/lib/format';
import { t } from '@/lib/i18n';
import { adminPath } from '@/lib/modules';
import { useApi, useApiMutation } from '@/lib/query';
import { ADMIN, loadTone, type ServerInfo, type ServicesResponse } from '../api';
import { RebootDialog } from '../components/RebootDialog';

export default function ServerOverview() {
  const info = useApi<ServerInfo>(`${ADMIN}/info`, { refetchInterval: 15_000 });
  const services = useApi<ServicesResponse>(`${ADMIN}/services`, { refetchInterval: 30_000 });
  const [rebootOpen, setRebootOpen] = useState(false);
  const cancel = useApiMutation({
    method: 'DELETE',
    url: `${ADMIN}/reboot`,
    invalidate: [`${ADMIN}/info`, `${ADMIN}/reboot`],
    success: { id: 'Berhasil membatalkan jadwal restart', en: 'Restart schedule cancelled' },
  });
  const d = info.data;
  const sum = services.data?.summary;

  const header = (
    <PageHeader
      icon={Server}
      title={t('Informasi server', 'Server information')}
      description={t('Kondisi server secara ringkas: sistem, sumber daya, dan layanan.', 'A quick look at the server: system, resources and services.')}
      actions={
        <>
          <Button variant="outline" icon={RefreshCw} loading={info.isFetching && !info.isLoading} onClick={() => { void info.refetch(); void services.refetch(); }}>
            {t('Segarkan', 'Refresh')}
          </Button>
          <Button variant="danger-outline" icon={Power} disabled={!d} onClick={() => setRebootOpen(true)}>
            {t('Mulai ulang server', 'Restart server')}
          </Button>
        </>
      }
    />
  );

  if (info.error) {
    return (
      <div className="grid gap-6">
        {header}
        <ErrorState error={info.error} onRetry={() => void info.refetch()} />
      </div>
    );
  }
  if (!d) {
    return (
      <div className="grid gap-6">
        {header}
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-28 w-full" />
          ))}
        </div>
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  const memPct = d.memory.total_mb ? (d.memory.used_mb / d.memory.total_mb) * 100 : 0;
  const problems = sum ? sum.failed + sum.stopped : 0;

  return (
    <div className="grid gap-6">
      {header}
      {d.reboot_required && !d.reboot_scheduled_at && (
        <Alert
          tone="warning"
          title={t('Server perlu dimulai ulang', 'The server needs a restart')}
          action={
            <Button size="sm" variant="outline" onClick={() => setRebootOpen(true)}>
              {t('Jadwalkan restart', 'Schedule restart')}
            </Button>
          }
        >
          {t('Pembaruan sistem (mis. kernel) baru aktif setelah restart.', 'System updates (such as the kernel) only take effect after a restart.')}
          {d.reboot_packages.length > 0 && <span className="mt-1 block font-mono text-xs">{d.reboot_packages.join(', ')}</span>}
        </Alert>
      )}
      {d.reboot_scheduled_at && (
        <Alert
          tone="info"
          title={t('Restart sudah dijadwalkan', 'A restart is scheduled')}
          action={
            <Button size="sm" variant="outline" icon={X} loading={cancel.isPending} onClick={() => cancel.mutate(undefined)}>
              {t('Batalkan jadwal', 'Cancel schedule')}
            </Button>
          }
        >
          {t(`Server akan dimulai ulang pada ${formatDateTime(d.reboot_scheduled_at)}.`, `The server will restart at ${formatDateTime(d.reboot_scheduled_at)}.`)}
        </Alert>
      )}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard icon={Clock} label={t('Aktif sejak', 'Uptime')} value={formatDuration(d.uptime_seconds)} hint={t(`Menyala ${formatDateTime(d.boot_at)}`, `Booted ${formatDateTime(d.boot_at)}`)} />
        <StatCard
          icon={Cpu}
          tone={loadTone(d.cpu.load['1m'], d.cpu.cores)}
          label={t('Beban CPU', 'CPU load')}
          value={formatNumber(d.cpu.load['1m'], { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          hint={`5m ${formatNumber(d.cpu.load['5m'], { minimumFractionDigits: 2, maximumFractionDigits: 2 })} · 15m ${formatNumber(d.cpu.load['15m'], { minimumFractionDigits: 2, maximumFractionDigits: 2 })} · ${d.cpu.cores} core`}
        />
        <StatCard
          icon={MemoryStick}
          tone={memPct < 70 ? 'success' : memPct < 90 ? 'warning' : 'danger'}
          label={t('Memori terpakai', 'Memory used')}
          value={formatPercent(memPct, 0)}
          hint={`${formatMB(d.memory.used_mb)} / ${formatMB(d.memory.total_mb)}`}
        />
        <StatCard
          icon={Activity}
          tone={!sum ? 'neutral' : problems > 0 ? 'warning' : 'success'}
          label={t('Layanan berjalan', 'Services running')}
          value={sum ? `${sum.running}/${sum.total - sum.not_installed}` : '…'}
          hint={sum ? (problems > 0 ? t(`${problems} layanan berhenti atau gagal`, `${problems} stopped or failed`) : t('Semua layanan sehat', 'All services healthy')) : undefined}
          to={adminPath('server/services')}
          loading={services.isLoading}
        />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader icon={Server} title={t('Sistem', 'System')} />
          <CardContent>
            <KeyValueList
              dense
              items={[
                { label: 'Hostname', value: d.hostname, mono: true, copy: d.hostname },
                { label: t('Alamat IP utama', 'Main IP address'), value: d.ip_address, mono: true, copy: d.ip_address },
                { label: t('Sistem operasi', 'Operating system'), value: d.os.pretty },
                { label: 'Kernel', value: d.os.kernel, mono: true },
                { label: t('Arsitektur', 'Architecture'), value: d.os.arch, mono: true },
                { label: t('Zona waktu', 'Time zone'), value: d.timezone },
                { label: t('Waktu server', 'Server time'), value: formatDateTime(d.time) },
              ]}
            />
          </CardContent>
        </Card>
        <Card>
          <CardHeader icon={Cpu} title={t('Prosesor & panel', 'Processor & panel')} />
          <CardContent>
            <KeyValueList
              dense
              items={[
                { label: 'CPU', value: d.cpu.model },
                { label: t('Jumlah core', 'Cores'), value: formatNumber(d.cpu.cores) },
                { label: t('Versi Krevia Panel', 'Krevia Panel version'), value: d.panel.version, mono: true },
                { label: t('Mode', 'Mode'), value: d.panel.mode === 'sim' ? t('Simulasi (aman untuk uji coba)', 'Simulation (safe for testing)') : 'Linux' },
                { label: 'Node.js', value: d.panel.node, mono: true },
              ]}
            />
          </CardContent>
        </Card>
        <Card>
          <CardHeader icon={MemoryStick} title={t('Memori', 'Memory')} />
          <CardContent className="grid gap-4">
            <UsageMeter label="RAM" value={d.memory.used_mb} limit={d.memory.total_mb} unit="mb" icon={MemoryStick} />
            {d.memory.swap_total_mb > 0 ? (
              <UsageMeter label="Swap" value={d.memory.swap_used_mb} limit={d.memory.swap_total_mb} unit="mb" />
            ) : (
              <p className="text-sm text-fg-muted">{t('Swap tidak diaktifkan di server ini.', 'Swap is not enabled on this server.')}</p>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader icon={HardDrive} title={t('Penyimpanan', 'Storage')} />
          <CardContent className="grid gap-4">
            {d.disks.map((x) => (
              <UsageMeter key={x.mount} label={`${x.mount} · ${x.device} (${x.fs})`} value={x.used_mb} limit={x.size_mb} unit="mb" />
            ))}
          </CardContent>
        </Card>
      </div>

      <RebootDialog open={rebootOpen} onOpenChange={setRebootOpen} hostname={d.hostname} rebootRequired={d.reboot_required} />
    </div>
  );
}
