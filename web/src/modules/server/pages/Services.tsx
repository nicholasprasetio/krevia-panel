import { Activity, FileText, Play, RefreshCw, RotateCw, Square } from 'lucide-react';
import { useState } from 'react';
import {
  Alert, Badge, Button, confirm, DataTable, IconButton, PageHeader, Select, Sheet, StatCard, Switch, type Column,
} from '@/components/ui';
import { formatMB, formatRelative } from '@/lib/format';
import { t, tm, type Msg } from '@/lib/i18n';
import { useApi, useApiMutation } from '@/lib/query';
import { ADMIN, SERVICE_GROUPS, stopConsequence, type Service, type ServicesResponse } from '../api';
import { LogView } from '../components/LogView';

type Action = 'start' | 'stop' | 'restart' | 'reload' | 'enable' | 'disable';

function StateBadge({ s }: { s: Service }) {
  if (!s.installed || s.state === 'not-installed') return <Badge tone="neutral">{t('Belum terpasang', 'Not installed')}</Badge>;
  if (s.state === 'failed') return <Badge tone="danger" dot>{t('Gagal', 'Failed')}</Badge>;
  if (s.state === 'activating') return <Badge tone="warning" dot pulse>{t('Memulai…', 'Starting…')}</Badge>;
  if (s.active) return <Badge tone="success" dot>{t('Berjalan', 'Running')}</Badge>;
  return <Badge tone="warning" dot>{t('Berhenti', 'Stopped')}</Badge>;
}

export default function Services() {
  const q = useApi<ServicesResponse>(`${ADMIN}/services`, { refetchInterval: 10_000 });
  const [group, setGroup] = useState('');
  const [logFor, setLogFor] = useState<Service | null>(null);
  const [lines, setLines] = useState('200');

  const act = useApiMutation<{ s: Service; action: Action }, { service: Service }>({
    url: (v) => `${ADMIN}/services/${v.s.key}/${v.action}`,
    body: () => ({ confirm: true }),
    invalidate: [`${ADMIN}/services`, `${ADMIN}/info`],
    success: (_r, v) => {
      const name = tm(v.s.label);
      const m: Record<Action, Msg> = {
        start: { id: `Berhasil menjalankan ${name}`, en: `${name} started successfully` },
        stop: { id: `Berhasil menghentikan ${name}`, en: `${name} stopped successfully` },
        restart: { id: `Berhasil memulai ulang ${name}`, en: `${name} restarted successfully` },
        reload: { id: `Berhasil memuat ulang konfigurasi ${name}`, en: `${name} configuration reloaded successfully` },
        enable: { id: `Berhasil mengaktifkan ${name} saat boot`, en: `${name} will start on boot` },
        disable: { id: `Berhasil menonaktifkan ${name} saat boot`, en: `${name} will no longer start on boot` },
      };
      return m[v.action];
    },
  });
  const busyKey = act.isPending ? act.variables?.s.key : null;

  const run = (s: Service, action: Action) => {
    const name = tm(s.label);
    const go = () => act.mutateAsync({ s, action });
    if (action === 'stop') {
      void confirm({
        title: t(`Hentikan ${name}?`, `Stop ${name}?`),
        description: stopConsequence(s.key),
        danger: true,
        confirmLabel: t('Hentikan', 'Stop'),
        typeToConfirm: s.critical ? s.key : undefined,
        onConfirm: go,
      });
    } else if (action === 'restart') {
      void confirm({
        title: t(`Mulai ulang ${name}?`, `Restart ${name}?`),
        description: s.critical
          ? t('Layanan terputus beberapa detik. Konfigurasi dicek dulu; jika ada kesalahan, layanan tidak disentuh.', 'The service drops for a few seconds. Its configuration is checked first; if there is an error the service is left untouched.')
          : t('Layanan terputus sebentar lalu menyala lagi.', 'The service drops briefly and comes back.'),
        confirmLabel: t('Mulai ulang', 'Restart'),
        onConfirm: go,
      });
    } else if (action === 'start') {
      void confirm({
        title: t(`Jalankan ${name}?`, `Start ${name}?`),
        description: t('Konfigurasi dicek dulu sebelum layanan dijalankan.', 'The configuration is checked before the service starts.'),
        confirmLabel: t('Jalankan', 'Start'),
        onConfirm: go,
      });
    } else if (action === 'disable') {
      void confirm({
        title: t(`Matikan ${name} saat server menyala?`, `Do not start ${name} on boot?`),
        description: t('Layanan tidak akan jalan otomatis setelah server dimulai ulang. Layanan yang sedang berjalan tidak dihentikan.', 'The service will not start by itself after a server restart. A running service is not stopped.'),
        danger: s.critical,
        confirmLabel: t('Nonaktifkan', 'Disable'),
        typeToConfirm: s.critical ? s.key : undefined,
        onConfirm: go,
      });
    } else void go().catch(() => undefined);
  };

  const items = (q.data?.items ?? []).filter((s) => !group || s.group === group);
  const sum = q.data?.summary;
  const groups = Object.keys(SERVICE_GROUPS).filter((g) => q.data?.items.some((s) => s.group === g));

  const logQ = useApi<{ key: string; lines: string[] }>(logFor ? `${ADMIN}/services/${logFor.key}/log` : null, {
    params: { lines: Number(lines) },
    staleTime: 0,
    refetchInterval: logFor ? 5000 : false,
  });

  const columns: Column<Service>[] = [
    {
      key: 'label',
      header: t('Layanan', 'Service'),
      primary: true,
      sortValue: (s) => tm(s.label),
      render: (s) => (
        <div className="min-w-0">
          <div className="font-medium">{tm(s.label)}</div>
          <div className="truncate text-xs text-fg-muted">{tm(s.description)}</div>
        </div>
      ),
    },
    { key: 'group', header: t('Kelompok', 'Group'), hideBelowLg: true, sortValue: (s) => s.group, render: (s) => (SERVICE_GROUPS[s.group] ? tm(SERVICE_GROUPS[s.group]) : s.group) },
    { key: 'state', header: t('Status', 'Status'), sortValue: (s) => s.state, render: (s) => <StateBadge s={s} /> },
    {
      key: 'memory_mb',
      header: t('Memori', 'Memory'),
      align: 'right',
      hideBelowLg: true,
      sortValue: (s) => s.memory_mb ?? 0,
      render: (s) => (s.active && s.memory_mb != null ? formatMB(s.memory_mb) : '—'),
    },
    { key: 'since', header: t('Aktif sejak', 'Running since'), hideBelowLg: true, render: (s) => (s.active && s.since ? formatRelative(s.since) : '—') },
    {
      key: 'enabled',
      header: t('Otomatis saat boot', 'Start on boot'),
      render: (s) => (
        <Switch
          size="sm"
          checked={s.enabled}
          disabled={!s.installed || busyKey === s.key}
          aria-label={t(`Jalankan ${tm(s.label)} otomatis saat server menyala`, `Start ${tm(s.label)} automatically on boot`)}
          onCheckedChange={(v) => run(s, v ? 'enable' : 'disable')}
        />
      ),
    },
    {
      key: 'actions',
      header: '',
      label: t('Aksi layanan', 'Service actions'),
      align: 'right',
      render: (s) => {
        const busy = busyKey === s.key;
        return (
          <div className="flex justify-end gap-1">
            {s.active ? (
              <>
                <IconButton icon={RotateCw} label={t('Mulai ulang', 'Restart')} variant="ghost" disabled={busy} onClick={() => run(s, 'restart')} />
                <IconButton icon={Square} label={t('Hentikan', 'Stop')} variant="ghost" disabled={busy} onClick={() => run(s, 'stop')} />
              </>
            ) : (
              <IconButton icon={Play} label={t('Jalankan', 'Start')} variant="ghost" disabled={busy || !s.installed} onClick={() => run(s, 'start')} />
            )}
            <IconButton icon={FileText} label={t('Lihat log', 'View log')} variant="ghost" disabled={!s.installed} onClick={() => setLogFor(s)} />
          </div>
        );
      },
    },
  ];

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
      <PageHeader
        icon={Activity}
        title={t('Layanan server', 'Server services')}
        description={t('Pantau, jalankan, hentikan, atau mulai ulang layanan yang menjalankan website dan email Anda.', 'Monitor, start, stop or restart the services that run your websites and email.')}
        actions={
          <Button variant="outline" icon={RefreshCw} loading={q.isFetching && !q.isLoading} onClick={() => void q.refetch()}>
            {t('Segarkan', 'Refresh')}
          </Button>
        }
      />
      {sum && (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <StatCard label={t('Berjalan', 'Running')} value={sum.running} tone="success" icon={Play} />
          <StatCard label={t('Berhenti', 'Stopped')} value={sum.stopped} tone={sum.stopped ? 'warning' : 'neutral'} icon={Square} />
          <StatCard label={t('Gagal', 'Failed')} value={sum.failed} tone={sum.failed ? 'danger' : 'neutral'} icon={Activity} />
          <StatCard label={t('Belum terpasang', 'Not installed')} value={sum.not_installed} tone="neutral" icon={FileText} />
        </div>
      )}
      {sum && sum.failed > 0 && (
        <Alert tone="danger" title={t('Ada layanan yang gagal', 'Some services have failed')}>
          {t('Buka log layanan yang gagal untuk melihat penyebabnya, lalu coba jalankan lagi.', 'Open the log of the failed service to see why, then try starting it again.')}
        </Alert>
      )}
      <DataTable<Service>
        rows={items}
        rowKey={(s) => s.key}
        columns={columns}
        loading={q.isLoading}
        error={q.error}
        onRetry={() => void q.refetch()}
        searchable
        searchPlaceholder={t('Cari layanan…', 'Search services…')}
        searchText={(s) => `${tm(s.label)} ${s.key} ${tm(s.description)}`}
        pageSize={0}
        toolbar={
          <Select
            aria-label={t('Filter kelompok', 'Filter by group')}
            className="sm:w-48"
            value={group}
            onChange={(e) => setGroup(e.target.value)}
            placeholder={t('Semua kelompok', 'All groups')}
            options={groups.map((g) => ({ value: g, label: SERVICE_GROUPS[g] }))}
          />
        }
        rowActions={(s) => [
          { label: t('Muat ulang konfigurasi', 'Reload configuration'), icon: RefreshCw, hidden: !s.active || !s.can_reload, onSelect: () => run(s, 'reload') },
          { label: t('Lihat log', 'View log'), icon: FileText, disabled: !s.installed, onSelect: () => setLogFor(s) },
        ]}
        empty={{ icon: Activity, title: t('Tidak ada layanan yang cocok', 'No matching services'), description: t('Ubah pencarian atau filter kelompok.', 'Change the search or the group filter.') }}
      />
      <Sheet
        open={!!logFor}
        onOpenChange={(v) => !v && setLogFor(null)}
        size="xl"
        title={logFor ? t(`Log ${tm(logFor.label)}`, `${tm(logFor.label)} log`) : ''}
        description={t('Baris terbaru ada di bawah. Diperbarui otomatis setiap 5 detik.', 'Newest lines are at the bottom. Refreshes every 5 seconds.')}
      >
        <div className="grid gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Select aria-label={t('Jumlah baris', 'Number of lines')} className="w-40" value={lines} onChange={(e) => setLines(e.target.value)} options={['100', '200', '500', '1000', '2000'].map((v) => ({ value: v, label: t(`${v} baris`, `${v} lines`) }))} />
            <Button variant="outline" icon={RefreshCw} loading={logQ.isFetching && !logQ.isLoading} onClick={() => void logQ.refetch()}>
              {t('Segarkan', 'Refresh')}
            </Button>
          </div>
          {logQ.error ? <Alert tone="danger">{(logQ.error as Error).message}</Alert> : <LogView lines={logQ.data?.lines} loading={logQ.isLoading} />}
        </div>
      </Sheet>
    </div>
  );
}
