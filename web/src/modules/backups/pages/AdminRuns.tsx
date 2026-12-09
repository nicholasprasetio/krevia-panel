import { ListChecks } from 'lucide-react';
import { useState } from 'react';
import { CodeBlock, DataTable, Dialog, EmptyState, ErrorState, KeyValueList, PageHeader, Select, Skeleton, type Column } from '@/components/ui';
import { formatBytes, formatDateTime, formatDuration } from '@/lib/format';
import { t } from '@/lib/i18n';
import { adminPath } from '@/lib/modules';
import { useApi, useListQuery } from '@/lib/query';
import { ADMIN, type Backup, type Policy, type Run } from '../api';
import { BackupStatusBadge, RunStatusBadge, TypeBadge } from '../components/badges';
import { Link } from 'react-router';

const secs = (a: string | null, b: string | null) => (a && b ? Math.max(0, Math.round((Date.parse(b.replace(' ', 'T') + 'Z') - Date.parse(a.replace(' ', 'T') + 'Z')) / 1000)) : null);

export default function AdminRuns() {
  const list = useListQuery<Run>(`${ADMIN}/runs`, { perPage: 15, status: '', policyId: '' });
  const policies = useApi<{ items: Policy[] }>(`${ADMIN}/policies`);
  const [openId, setOpenId] = useState<number | null>(null);
  const detail = useApi<Run>(openId ? `${ADMIN}/runs/${openId}` : null, { staleTime: 0, refetchInterval: (q: any) => (['queued', 'running'].includes(q.state.data?.status) ? 2000 : false) });
  const r = detail.data;

  const columns: Column<Run>[] = [
    { key: 'created_at', header: t('Waktu', 'Time'), primary: true, render: (x) => <span className="font-medium">{formatDateTime(x.created_at)}</span> },
    { key: 'policy_name', header: t('Jadwal', 'Schedule'), render: (x) => x.policy_name ?? '—' },
    { key: 'trigger', header: t('Dipicu', 'Trigger'), hideBelowLg: true, render: (x) => (x.trigger === 'manual' ? t('Manual', 'Manual') : t('Otomatis', 'Automatic')) },
    { key: 'result', header: t('Hasil', 'Result'), render: (x) => t(`${x.ok_count} berhasil, ${x.failed_count} gagal dari ${x.total}`, `${x.ok_count} ok, ${x.failed_count} failed of ${x.total}`) },
    { key: 'bytes', header: t('Ukuran', 'Size'), align: 'right', hideBelowLg: true, render: (x) => formatBytes(x.bytes) },
    { key: 'status', header: t('Status', 'Status'), render: (x) => <RunStatusBadge status={x.status} /> },
  ];

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
      <PageHeader icon={ListChecks} title={t('Riwayat jadwal', 'Run history')} description={t('Catatan setiap kali jadwal cadangan berjalan, lengkap dengan log dan cadangan yang dihasilkan.', 'A record of every scheduled backup run, with its log and the backups it produced.')} />
      <DataTable<Run> list={list} columns={columns} searchable searchPlaceholder={t('Cari nama jadwal…', 'Search schedule name…')} onRowClick={(x) => setOpenId(x.id)}
        toolbar={
          <div className="flex flex-wrap gap-2">
            <Select aria-label={t('Jadwal', 'Schedule')} className="w-44" value={String(list.params.policyId ?? '')} onChange={(e) => list.setParams({ policyId: e.target.value })} placeholder={t('Semua jadwal', 'All schedules')} options={(policies.data?.items ?? []).map((p) => ({ value: String(p.id), label: p.name }))} />
            <Select aria-label="Status" className="w-40" value={String(list.params.status ?? '')} onChange={(e) => list.setParams({ status: e.target.value })} placeholder={t('Semua status', 'All statuses')}
              options={[{ value: 'done', label: t('Selesai', 'Done') }, { value: 'partial', label: t('Sebagian', 'Partial') }, { value: 'failed', label: t('Gagal', 'Failed') }, { value: 'running', label: t('Berjalan', 'Running') }, { value: 'queued', label: t('Antre', 'Queued') }]} />
          </div>
        }
        empty={{ icon: ListChecks, title: t('Belum ada riwayat', 'No runs yet'), description: t('Setiap kali jadwal berjalan, hasilnya dicatat di sini. Jalankan jadwal secara manual untuk mencobanya.', 'Every time a schedule runs, the result is recorded here. Run a schedule manually to try it.') }} />
      <Dialog open={!!openId} onOpenChange={(v) => !v && setOpenId(null)} size="xl" title={t('Rincian jalannya jadwal', 'Run details')} description={r?.policy_name ?? undefined}>
        {detail.isLoading && !r ? <div className="grid gap-2"><Skeleton className="h-6 w-1/2" /><Skeleton className="h-32 w-full" /></div>
          : detail.error && !r ? <ErrorState error={detail.error} onRetry={() => detail.refetch()} />
          : r && (
            <div className="grid gap-4">
              <KeyValueList columns={2} items={[
                { label: t('Status', 'Status'), value: <RunStatusBadge status={r.status} /> },
                { label: t('Hasil', 'Result'), value: t(`${r.ok_count} berhasil, ${r.failed_count} gagal dari ${r.total} akun`, `${r.ok_count} ok, ${r.failed_count} failed of ${r.total} accounts`) },
                { label: t('Mulai', 'Started'), value: r.started_at ? formatDateTime(r.started_at) : null },
                { label: t('Durasi', 'Duration'), value: secs(r.started_at, r.finished_at) != null ? formatDuration(secs(r.started_at, r.finished_at)!) : null },
                { label: t('Total ukuran', 'Total size'), value: formatBytes(r.bytes) },
              ]} />
              {r.backups && r.backups.length > 0 ? (
                <DataTable<Backup> rows={r.backups} pageSize={8} dense columns={[
                  { key: 'username', header: t('Akun', 'Account'), primary: true, render: (b) => <Link className="font-medium text-primary-text hover:underline" to={adminPath(`backups/${b.id}`)}>{b.username}</Link> },
                  { key: 'type', header: t('Jenis', 'Type'), render: (b) => <TypeBadge type={b.type} /> },
                  { key: 'size_bytes', header: t('Ukuran', 'Size'), align: 'right', render: (b) => formatBytes(b.size_bytes) },
                  { key: 'status', header: t('Status', 'Status'), render: (b) => <BackupStatusBadge status={b.status} /> },
                ]} />
              ) : <EmptyState compact icon={ListChecks} title={t('Tidak ada cadangan dari jalan ini', 'No backups from this run')} />}
              {r.log && <CodeBlock title={t('Log', 'Log')} code={r.log} maxHeight="240px" wrap />}
            </div>
          )}
      </Dialog>
    </div>
  );
}
