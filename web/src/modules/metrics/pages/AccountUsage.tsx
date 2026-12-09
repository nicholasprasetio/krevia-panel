import { Gauge, ListChecks, Network, Skull, Trophy } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { BarChart, Card, CardContent, CardHeader, confirm, DataTable, FormField, Input, PageHeader, Progress, Select, StatCard, StatusBadge, Tabs, TabsContent, TabsList, TabsTrigger, type Column } from '@/components/ui';
import { can } from '@/lib/auth';
import { formatBytes, formatMB, formatNumber, formatPercent } from '@/lib/format';
import { t } from '@/lib/i18n';
import { adminPath, hasPage } from '@/lib/modules';
import { useApi, useApiMutation, useListQuery } from '@/lib/query';
import { lastMonths, monthLabel } from '../api';

const BASE = '/api/admin/metrics';

function AccountLink({ id, name }: { id: number; name: string }) {
  return hasPage('admin', 'accounts/:id') ? <Link className="font-medium text-primary-text hover:underline" to={adminPath(`accounts/${id}`)}>{name}</Link> : <span className="font-medium">{name}</span>;
}

export default function AccountUsage() {
  const [tab, setTab] = useState('top');
  return (
    <div className="grid gap-6">
      <PageHeader
        icon={Trophy}
        title={t('Pemakaian akun', 'Account usage')}
        description={t('Temukan akun hosting yang paling banyak memakai disk, bandwidth, dan CPU.', 'Find the hosting accounts that use the most disk, bandwidth and CPU.')}
      />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="top">{t('Teratas', 'Top accounts')}</TabsTrigger>
          <TabsTrigger value="bandwidth">Bandwidth</TabsTrigger>
          <TabsTrigger value="log">{t('Log proses harian', 'Daily process log')}</TabsTrigger>
        </TabsList>
        <TabsContent value="top">{tab === 'top' && <TopAccounts />}</TabsContent>
        <TabsContent value="bandwidth">{tab === 'bandwidth' && <BandwidthList />}</TabsContent>
        <TabsContent value="log">{tab === 'log' && <ProcessLog />}</TabsContent>
      </Tabs>
    </div>
  );
}

interface Top {
  account_id: number; username: string; primary_domain: string; status: string; disk_mb: number; disk_limit_mb: number; disk_percent: number | null;
  bandwidth_mb: number; bandwidth_limit_mb: number; bandwidth_percent: number | null; cpu_percent_1h: number; mem_mb_1h: number; hits_30d: number;
}

function TopAccounts() {
  const [by, setBy] = useState('disk');
  const [limit, setLimit] = useState('10');
  const q = useApi<{ items: Top[] }>(`${BASE}/top-accounts`, { params: { by, limit }, keepPrevious: true });
  const canKill = can('metrics.processes');
  const kill = useApiMutation<Top>({
    url: (a) => `${BASE}/accounts/${a.account_id}/kill-processes`,
    invalidate: [`${BASE}/top-accounts`, `${BASE}/processes`],
    success: { id: 'Berhasil menghentikan semua proses akun', en: 'All account processes stopped' },
  });
  const rows = q.data?.items ?? [];
  const metric = (a: Top) => (by === 'disk' ? a.disk_mb : by === 'bandwidth' ? a.bandwidth_mb : by === 'cpu' ? a.cpu_percent_1h : by === 'memory' ? a.mem_mb_1h : a.hits_30d);
  const fmt = (n: number) => (by === 'disk' || by === 'bandwidth' || by === 'memory' ? formatMB(n) : by === 'cpu' ? formatPercent(n, 1) : formatNumber(n));

  const pctCell = (used: number, limitMb: number, pct: number | null) => (
    <div className="grid min-w-28 gap-1">
      <span className="text-sm">{formatMB(used)}{limitMb > 0 ? ` / ${formatMB(limitMb)}` : ` (${t('tanpa batas', 'unlimited')})`}</span>
      {pct !== null && <Progress value={Math.min(100, pct)} tone="auto" size="sm" />}
    </div>
  );
  const cols: Column<Top>[] = [
    { key: 'username', header: t('Akun', 'Account'), primary: true, render: (a) => <div><AccountLink id={a.account_id} name={a.username} /><div className="text-xs text-fg-muted">{a.primary_domain}</div></div> },
    { key: 'status', header: t('Status', 'Status'), hideBelowLg: true, render: (a) => <StatusBadge status={a.status} /> },
    { key: 'disk_mb', header: t('Disk', 'Disk'), render: (a) => pctCell(a.disk_mb, a.disk_limit_mb, a.disk_percent) },
    { key: 'bandwidth_mb', header: t('Bandwidth bulan ini', 'Bandwidth this month'), render: (a) => pctCell(a.bandwidth_mb, a.bandwidth_limit_mb, a.bandwidth_percent) },
    { key: 'cpu_percent_1h', header: t('CPU 1 jam', 'CPU 1h'), align: 'right', render: (a) => formatPercent(a.cpu_percent_1h, 1) },
    { key: 'mem_mb_1h', header: t('Memori 1 jam', 'Memory 1h'), align: 'right', hideBelowLg: true, render: (a) => formatMB(a.mem_mb_1h) },
    { key: 'hits_30d', header: t('Kunjungan 30 hari', 'Hits 30 days'), align: 'right', hideBelowLg: true, render: (a) => formatNumber(a.hits_30d) },
  ];

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-end gap-3">
        <FormField label={t('Urutkan berdasarkan', 'Rank by')}>
          <Select className="w-52" value={by} onChange={(e) => setBy(e.target.value)} options={[
            { value: 'disk', label: t('Pemakaian disk', 'Disk usage') }, { value: 'bandwidth', label: t('Bandwidth bulan ini', 'Bandwidth this month') }, { value: 'cpu', label: t('CPU (1 jam)', 'CPU (1 hour)') },
            { value: 'memory', label: t('Memori (1 jam)', 'Memory (1 hour)') }, { value: 'visitors', label: t('Kunjungan (30 hari)', 'Hits (30 days)') },
          ]} />
        </FormField>
        <FormField label={t('Jumlah akun', 'Accounts shown')}>
          <Select className="w-32" value={limit} onChange={(e) => setLimit(e.target.value)} options={['10', '25', '50', '100'].map((n) => ({ value: n, label: n }))} />
        </FormField>
      </div>
      {rows.length > 0 && (
        <Card>
          <CardHeader icon={Gauge} title={t('Perbandingan', 'Comparison')} description={t('10 akun teratas untuk kategori terpilih.', 'Top 10 accounts for the selected category.')} />
          <CardContent>
            <BarChart horizontal hideLegend height={Math.max(180, Math.min(rows.length, 10) * 32 + 40)} data={rows.slice(0, 10).map((a) => ({ name: a.username, value: metric(a) }))} xKey="name" valueFormatter={fmt} series={[{ key: 'value', label: t('Nilai', 'Value') }]} />
          </CardContent>
        </Card>
      )}
      <DataTable
        rows={rows}
        loading={q.isLoading}
        columns={cols}
        rowKey={(r) => r.account_id}
        pageSize={0}
        rowActions={canKill ? (a) => [{
          label: t('Hentikan semua proses…', 'Stop all processes…'), icon: Skull, danger: true,
          onSelect: () => void confirm({
            title: t(`Hentikan semua proses ${a.username}?`, `Stop all processes of ${a.username}?`),
            description: t('Semua proses milik akun ini dihentikan paksa (kill -9), termasuk situs yang sedang berjalan. Situs akan aktif lagi otomatis saat ada permintaan baru, tetapi pekerjaan yang belum tersimpan hilang.', 'Every process of this account is force-killed (kill -9), including running site workers. Sites come back on the next request, but unsaved work is lost.'),
            danger: true, confirmLabel: t('Hentikan semua', 'Stop all'), typeToConfirm: a.username,
            onConfirm: () => kill.mutateAsync(a),
          }),
        }] : undefined}
        empty={{ icon: Trophy, title: t('Belum ada data akun', 'No account data yet'), description: t('Data muncul setelah akun hosting dibuat dan pemakaiannya diukur.', 'Data appears once hosting accounts exist and their usage is measured.') }}
      />
    </div>
  );
}

interface BwItem { account_id: number; username: string; primary_domain: string; status: string; bytes: number; hits: number; mb: number; limit_mb: number; percent: number | null }

function BandwidthList() {
  const months = lastMonths(13);
  const list = useListQuery<BwItem>(`${BASE}/bandwidth`, { perPage: 20, sort: 'bytes', order: 'desc', month: months[0] });
  const meta = list.data as unknown as { total_bytes?: number; total_hits?: number } | undefined;
  const cols: Column<BwItem>[] = [
    { key: 'username', header: t('Akun', 'Account'), primary: true, sortable: true, render: (a) => <div><AccountLink id={a.account_id} name={a.username} /><div className="text-xs text-fg-muted">{a.primary_domain}</div></div> },
    { key: 'status', header: t('Status', 'Status'), hideBelowLg: true, render: (a) => <StatusBadge status={a.status} /> },
    { key: 'bytes', header: t('Transfer data', 'Data transfer'), align: 'right', sortable: true, render: (a) => formatBytes(a.bytes) },
    { key: 'hits', header: t('Permintaan', 'Requests'), align: 'right', sortable: true, hideBelowLg: true, render: (a) => formatNumber(a.hits) },
    { key: 'percent', header: t('Dari kuota', 'Of quota'), width: '180px', render: (a) => (a.limit_mb > 0 ? <div className="grid gap-1"><span className="text-xs text-fg-muted">{formatPercent(a.percent ?? 0, 1)} / {formatMB(a.limit_mb)}</span><Progress value={Math.min(100, a.percent ?? 0)} tone="auto" size="sm" /></div> : <span className="text-fg-muted">{t('Tanpa batas', 'Unlimited')}</span>) },
  ];
  return (
    <div className="grid gap-4">
      <div className="grid gap-4 sm:grid-cols-3">
        <StatCard icon={Network} label={t('Total transfer', 'Total transfer')} value={formatBytes(meta?.total_bytes ?? 0)} loading={list.isLoading} />
        <StatCard icon={Gauge} tone="info" label={t('Total permintaan', 'Total requests')} value={formatNumber(meta?.total_hits ?? 0)} loading={list.isLoading} />
        <Card><CardContent>
          <FormField label={t('Bulan', 'Month')}>
            <Select value={String(list.params.month ?? months[0])} onChange={(e) => list.setParams({ month: e.target.value })} options={months.map((m) => ({ value: m, label: monthLabel(m) }))} />
          </FormField>
        </CardContent></Card>
      </div>
      <DataTable list={list} columns={cols} rowKey={(r) => r.account_id} searchable searchPlaceholder={t('Cari akun…', 'Search accounts…')}
        empty={{ icon: Network, title: t('Belum ada data bandwidth', 'No bandwidth data yet'), description: t('Data muncul setelah situs menerima kunjungan.', 'Data appears once sites receive visits.') }} />
    </div>
  );
}

interface LogItem { username: string; account_id: number | null; command: string; samples: number; cpu_avg: number; cpu_max: number; mem_max: number; last_ts: number }

function ProcessLog() {
  const list = useListQuery<LogItem>(`${BASE}/process-log`, { perPage: 20, sort: 'cpu', order: 'desc', date: '' });
  const cols: Column<LogItem>[] = [
    { key: 'command', header: t('Perintah', 'Command'), primary: true, mono: true, render: (l) => <span className="block max-w-[32rem] break-all" title={l.command}>{l.command}</span> },
    { key: 'username', header: t('Akun', 'Account'), render: (l) => (l.account_id ? <AccountLink id={l.account_id} name={l.username} /> : l.username) },
    { key: 'cpu_avg', header: t('CPU rata-rata', 'Average CPU'), align: 'right', sortable: 'cpu', render: (l) => formatPercent(l.cpu_avg, 1) },
    { key: 'cpu_max', header: t('CPU puncak', 'Peak CPU'), align: 'right', sortable: 'max', hideBelowLg: true, render: (l) => formatPercent(l.cpu_max, 1) },
    { key: 'mem_max', header: t('Memori puncak', 'Peak memory'), align: 'right', sortable: 'mem', render: (l) => formatMB(l.mem_max) },
    { key: 'samples', header: t('Sampel', 'Samples'), align: 'right', sortable: true, hideBelowLg: true },
  ];
  return (
    <DataTable
      list={list}
      columns={cols}
      rowKey={(l) => `${l.username}-${l.command}`}
      searchable
      searchPlaceholder={t('Cari perintah…', 'Search commands…')}
      toolbar={
        <>
          <Input aria-label={t('Tanggal', 'Date')} type="date" className="w-40" inputSize="sm" value={String(list.params.date ?? '')} onChange={(e) => list.setParams({ date: e.target.value })} />
          <Input aria-label={t('Nama pengguna', 'Username')} className="w-40" inputSize="sm" placeholder={t('Nama pengguna', 'Username')} value={String(list.params.username ?? '')} onChange={(e) => list.setParams({ username: e.target.value })} />
        </>
      }
      empty={{ icon: ListChecks, title: t('Belum ada catatan proses', 'No process records yet'), description: t('Proses yang paling banyak memakai CPU dicatat tiap 5 menit.', 'The most CPU-hungry processes are recorded every 5 minutes.') }}
    />
  );
}
