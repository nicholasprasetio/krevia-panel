import { CalendarClock, Pencil, Play, Plus, Power, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Badge, Button, DataTable, JobProgressDialog, PageHeader, confirm, type Column } from '@/components/ui';
import { formatDateTime, formatRelative } from '@/lib/format';
import { t, useLocale } from '@/lib/i18n';
import { useApiMutation, useApi, invalidate } from '@/lib/query';
import { ADMIN, scheduleText, typeLabel, type Policy } from '../api';
import { RunStatusBadge } from '../components/badges';
import { PolicyDialog } from '../components/PolicyDialog';

export default function AdminPolicies() {
  const locale = useLocale();
  const q = useApi<{ items: Policy[] }>(`${ADMIN}/policies`);
  const [edit, setEdit] = useState<Policy | 'new' | null>(null);
  const [jobId, setJobId] = useState<number | null>(null);
  const run = useApiMutation<Policy, { job: { id: number } }>({ url: (p) => `${ADMIN}/policies/${p.id}/run`, body: () => ({}), invalidate: [`${ADMIN}/policies`, `${ADMIN}/runs`] });
  const toggle = useApiMutation<{ id: number; enabled: boolean }>({ method: 'PUT', url: (p) => `${ADMIN}/policies/${p.id}`, body: (p) => ({ enabled: p.enabled }), invalidate: [`${ADMIN}/policies`] });
  const remove = useApiMutation<Policy>({ method: 'DELETE', url: (p) => `${ADMIN}/policies/${p.id}`, invalidate: [{ url: `${ADMIN}/policies`, exact: true }, `${ADMIN}/summary`], success: { id: 'Berhasil menghapus jadwal', en: 'Schedule deleted' } });

  const columns: Column<Policy>[] = [
    { key: 'name', header: t('Jadwal', 'Schedule'), primary: true, render: (p) => (
      <div className="grid"><span className="font-medium">{p.name}</span>
        <span className="text-xs text-fg-muted">{p.scope === 'all' ? t(`Semua akun (${p.accounts_count})`, `All accounts (${p.accounts_count})`) : t(`${p.accounts_count} akun`, `${p.accounts_count} account(s)`)} · {typeLabel(p.type)}</span></div>
    ) },
    { key: 'schedule', header: t('Kapan', 'When'), render: (p) => scheduleText(p, locale === 'id') },
    { key: 'retention', header: t('Disimpan', 'Kept'), hideBelowLg: true, render: (p) => t(`${p.retention} terakhir`, `Last ${p.retention}`) },
    { key: 'destination', header: t('Tujuan', 'Destination'), hideBelowLg: true, render: (p) => p.destination?.name ?? t('Server ini', 'This server') },
    { key: 'last', header: t('Terakhir jalan', 'Last run'), render: (p) => (p.last_run_at ? <div className="flex flex-col gap-1"><RunStatusBadge status={p.last_status} /><span className="text-xs text-fg-muted">{formatRelative(p.last_run_at)}</span></div> : <span className="text-fg-muted">{t('Belum pernah', 'Never')}</span>) },
    { key: 'next', header: t('Berikutnya', 'Next'), hideBelowLg: true, render: (p) => (p.enabled ? (p.next_run_at ? formatDateTime(p.next_run_at) : '—') : <Badge>{t('Nonaktif', 'Disabled')}</Badge>) },
  ];

  const create = <Button icon={Plus} onClick={() => setEdit('new')}>{t('Buat jadwal', 'Create schedule')}</Button>;
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
      <PageHeader icon={CalendarClock} title={t('Jadwal cadangan', 'Backup schedules')} description={t('Buat cadangan otomatis harian, mingguan, atau bulanan untuk semua atau sebagian akun.', 'Create automatic daily, weekly or monthly backups for all or some accounts.')} actions={create} />
      <DataTable<Policy>
        rows={q.data?.items ?? []} loading={q.isLoading} error={q.error} onRetry={() => q.refetch()} columns={columns} searchable searchText={(p) => p.name} pageSize={15}
        onRowClick={(p) => setEdit(p)}
        rowActions={(p) => [
          { label: t('Jalankan sekarang', 'Run now'), icon: Play, onSelect: async () => { const r = await run.mutateAsync(p); setJobId(r.job.id); } },
          { label: t('Ubah', 'Edit'), icon: Pencil, onSelect: () => setEdit(p) },
          { label: p.enabled ? t('Nonaktifkan', 'Disable') : t('Aktifkan', 'Enable'), icon: Power, onSelect: () => toggle.mutate({ id: p.id, enabled: !p.enabled }) },
          { label: t('Hapus', 'Delete'), icon: Trash2, danger: true, separator: true, onSelect: () => void confirm({
            title: t(`Hapus jadwal "${p.name}"?`, `Delete schedule "${p.name}"?`),
            description: t('Cadangan yang sudah dibuat tetap tersimpan, hanya jadwalnya yang dihapus.', 'Backups already made are kept; only the schedule is removed.'),
            danger: true, confirmLabel: t('Hapus', 'Delete'), onConfirm: () => remove.mutateAsync(p) }) },
        ]}
        empty={{ icon: CalendarClock, title: t('Belum ada jadwal', 'No schedules yet'), description: t('Dengan jadwal, cadangan dibuat otomatis tanpa perlu diingat. Mulai dengan cadangan harian untuk semua akun.', 'With a schedule, backups happen automatically. Start with a daily backup of all accounts.'), action: create }}
      />
      <PolicyDialog open={!!edit} policy={edit && edit !== 'new' ? edit : null} onClose={() => setEdit(null)} />
      <JobProgressDialog jobId={jobId} onClose={() => setJobId(null)} title={t('Menjalankan jadwal', 'Running schedule')} successMessage={t('Berhasil menjalankan jadwal', 'Schedule ran successfully')} onDone={() => { invalidate(ADMIN); }} onFailed={() => invalidate(ADMIN)} />
    </div>
  );
}
