import { History } from 'lucide-react';
import { useState } from 'react';
import { DataTable, PageHeader, Select, type Column } from '@/components/ui';
import { formatDateTime } from '@/lib/format';
import { t } from '@/lib/i18n';
import { ADMIN, restoreKindLabel, type Restore } from '../api';
import { RunStatusBadge } from '../components/badges';
import { RestoreDetailDialog } from '../components/RestoreDetailDialog';
import { useListQuery } from '@/lib/query';

export default function AdminRestores() {
  const list = useListQuery<Restore>(`${ADMIN}/restores`, { perPage: 15, status: '' });
  const [open, setOpen] = useState<number | null>(null);
  const columns: Column<Restore>[] = [
    { key: 'created_at', header: t('Waktu', 'Time'), primary: true, render: (r) => <span className="font-medium">{formatDateTime(r.created_at)}</span> },
    { key: 'username', header: t('Akun', 'Account'), render: (r) => r.username },
    { key: 'kind', header: t('Yang dipulihkan', 'Restored'), render: (r) => restoreKindLabel(r.kind) },
    { key: 'backup_id', header: t('Cadangan', 'Backup'), hideBelowLg: true, render: (r) => (r.backup_id ? `#${r.backup_id}` : '—') },
    { key: 'status', header: t('Status', 'Status'), render: (r) => <RunStatusBadge status={r.status} /> },
  ];
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
      <PageHeader icon={History} title={t('Pemulihan', 'Restores')} description={t('Semua proses pemulihan dan impor. Buka salah satu untuk melihat hasil, peringatan, dan kata sandi baru jika ada.', 'Every restore and import. Open one to see the result, warnings and new passwords if any.')} />
      <DataTable<Restore> list={list} columns={columns} searchable searchPlaceholder={t('Cari nama pengguna…', 'Search username…')} onRowClick={(r) => setOpen(r.id)}
        toolbar={<Select aria-label="Status" className="w-40" value={String(list.params.status ?? '')} onChange={(e) => list.setParams({ status: e.target.value })} placeholder={t('Semua status', 'All statuses')}
          options={[{ value: 'done', label: t('Selesai', 'Done') }, { value: 'partial', label: t('Sebagian', 'Partial') }, { value: 'failed', label: t('Gagal', 'Failed') }, { value: 'running', label: t('Berjalan', 'Running') }, { value: 'queued', label: t('Antre', 'Queued') }]} />}
        empty={{ icon: History, title: t('Belum ada pemulihan', 'No restores yet'), description: t('Pemulihan yang dilakukan pelanggan atau staf akan tercatat di sini.', 'Restores done by customers or staff are recorded here.') }} />
      <RestoreDetailDialog url={open ? `${ADMIN}/restores/${open}` : null} credentialsUrl={open ? `${ADMIN}/restores/${open}/credentials` : undefined} onClose={() => setOpen(null)} />
    </div>
  );
}
