import { Archive, CalendarClock, Download, Eye, HardDrive, History, Plus, RotateCcw, Trash2, Upload } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';
import { Alert, Button, DataTable, EmptyState, JobProgressDialog, PageHeader, Select, StatCard, Tabs, TabsContent, TabsList, TabsTrigger, UsageMeter, confirm, type Column } from '@/components/ui';
import { isCustomer, useMe } from '@/lib/auth';
import { formatBytes, formatDateTime, formatRelative } from '@/lib/format';
import { t, tm } from '@/lib/i18n';
import { hostingPath, useAccount, useAccountId } from '@/lib/modules';
import { api } from '@/lib/api';
import { invalidate, useApi, useListQuery } from '@/lib/query';
import { BACKUP_TYPES, KIND_LABEL, hostBase, restoreKindLabel, startDownload, type Backup, type Restore } from '../api';
import { BackupStatusBadge, KindBadge, RunStatusBadge, StorageBadges, TypeBadge } from '../components/badges';
import { CreateBackupDialog } from '../components/CreateBackupDialog';
import { RestoreDetailDialog } from '../components/RestoreDetailDialog';
import { RestoreWizard } from '../components/RestoreWizard';
import { UploadBackupDialog } from '../components/UploadBackupDialog';

interface Summary { total: number; ready: number; total_bytes: number; last_backup: { created_at: string } | null; next_scheduled_at: string | null; scheduled_policies: number; limit: { max: number; used: number }; busy: boolean }

export default function Backups() {
  const accountId = useAccountId();
  const base = hostBase(accountId);
  const me = useMe();
  const nav = useNavigate();
  const { account } = useAccount();
  const summary = useApi<Summary>(`${base}/summary`, { refetchInterval: 15_000 });
  const list = useListQuery<Backup>(base, { perPage: 10, type: '', kind: '', status: '' });
  const restores = useListQuery<Restore>(`${base}/restores`, { perPage: 10 });
  const limitInfo = (list.data as any)?.limit ?? summary.data?.limit;
  const [createOpen, setCreateOpen] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [jobId, setJobId] = useState<number | null>(null);
  const [restoring, setRestoring] = useState<Backup | null>(null);
  const [restoreJob, setRestoreJob] = useState<number | null>(null);
  const [restoreUrl, setRestoreUrl] = useState<string | null>(null);
  const s = summary.data;
  // Keep the list fresh while a backup is still being written (e.g. after the progress dialog was closed).
  const anyCreating = list.items.some((b) => b.status === 'creating');
  useEffect(() => {
    if (!anyCreating) return;
    const h = setInterval(() => { void list.refetch(); void summary.refetch(); }, 3000);
    return () => clearInterval(h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anyCreating]);
  const atLimit = !!limitInfo && limitInfo.max > 0 && limitInfo.used >= limitInfo.max;
  const suspended = account?.status === 'suspended';

  const del = async (b: Backup) => {
    await confirm({
      title: t(`Hapus cadangan #${b.id}?`, `Delete backup #${b.id}?`),
      description: t('Arsip ini dihapus permanen dari server dan tujuan penyimpanan luar. Tindakan ini tidak bisa dibatalkan.', 'This archive is permanently removed from the server and any remote destination. This cannot be undone.'),
      danger: true, confirmLabel: t('Hapus', 'Delete'),
      onConfirm: async () => {
        const res = await api<{ ok: boolean; warning?: string }>(`${base}/${b.id}`, { method: 'DELETE' });
        toast.success(t('Berhasil menghapus cadangan', 'Backup deleted successfully'));
        if (res.warning) toast.warning(res.warning);
        invalidate({ url: base, exact: true }); invalidate(`${base}/summary`);
      },
    });
  };

  const columns: Column<Backup>[] = [
    { key: 'created_at', header: t('Dibuat', 'Created'), primary: true, sortable: false, render: (b) => (
      <div className="grid"><span className="font-medium">{formatDateTime(b.created_at)}</span>{b.note && <span className="max-w-xs truncate text-xs text-fg-muted" title={b.note}>{b.note}</span>}</div>
    ) },
    { key: 'type', header: t('Jenis', 'Type'), render: (b) => <TypeBadge type={b.type} /> },
    { key: 'kind', header: t('Asal', 'Origin'), hideBelowLg: true, render: (b) => <KindBadge kind={b.kind} /> },
    { key: 'size_bytes', header: t('Ukuran', 'Size'), align: 'right', render: (b) => (b.status === 'ready' ? formatBytes(b.size_bytes) : '—') },
    { key: 'storage', header: t('Disimpan di', 'Stored on'), hideBelowLg: true, render: (b) => <StorageBadges b={b} /> },
    { key: 'status', header: t('Status', 'Status'), render: (b) => <BackupStatusBadge status={b.status} /> },
  ];

  const restoreCols: Column<Restore>[] = [
    { key: 'created_at', header: t('Waktu', 'Time'), primary: true, render: (r) => formatDateTime(r.created_at) },
    { key: 'kind', header: t('Yang dipulihkan', 'Restored'), render: (r) => restoreKindLabel(r.kind) },
    { key: 'backup_id', header: t('Cadangan', 'Backup'), render: (r) => (r.backup_id ? `#${r.backup_id}` : '—') },
    { key: 'status', header: t('Status', 'Status'), render: (r) => <RunStatusBadge status={r.status} /> },
  ];

  const createBtn = <Button icon={Plus} disabled={atLimit || suspended || s?.busy} onClick={() => setCreateOpen(true)}>{t('Buat cadangan', 'Create backup')}</Button>;

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
      <PageHeader
        icon={HardDrive}
        title={t('Cadangan', 'Backups')}
        description={t('Simpan salinan website, email, dan database Anda, lalu pulihkan kapan saja.', 'Keep copies of your website, email and databases, and restore them any time.')}
        actions={<><Button variant="outline" icon={Upload} disabled={suspended} onClick={() => setUploadOpen(true)}>{t('Unggah cadangan', 'Upload backup')}</Button>{createBtn}</>}
      />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard loading={summary.isLoading} label={t('Cadangan siap', 'Ready backups')} value={s ? `${s.ready}` : '—'} icon={Archive} hint={s ? t(`${s.total} cadangan seluruhnya`, `${s.total} in total`) : undefined} />
        <StatCard loading={summary.isLoading} label={t('Ruang terpakai', 'Space used')} value={s ? formatBytes(s.total_bytes) : '—'} icon={HardDrive} hint={t('Tidak dihitung ke kuota disk', 'Not counted in your disk quota')} />
        <StatCard loading={summary.isLoading} label={t('Cadangan terakhir', 'Last backup')} value={s?.last_backup ? formatRelative(s.last_backup.created_at) : t('Belum ada', 'None yet')} icon={History} />
        <StatCard loading={summary.isLoading} label={t('Cadangan otomatis berikutnya', 'Next automatic backup')} value={s?.next_scheduled_at ? formatDateTime(s.next_scheduled_at) : t('Tidak dijadwalkan', 'Not scheduled')} icon={CalendarClock}
          hint={s?.scheduled_policies ? t(`${s.scheduled_policies} jadwal aktif`, `${s.scheduled_policies} active schedule(s)`) : t('Dijadwalkan oleh penyedia hosting', 'Scheduled by your hosting provider')} />
      </div>
      {limitInfo && limitInfo.max > 0 && <UsageMeter compact label={t('Cadangan manual & unggahan', 'Manual & uploaded backups')} value={limitInfo.used} limit={limitInfo.max} unit="count" />}
      {atLimit && <Alert tone="warning" title={t('Batas cadangan tercapai', 'Backup limit reached')}>{t('Hapus cadangan lama, atau upgrade paket Anda untuk menambah batas.', 'Delete an old backup, or upgrade your package to raise the limit.')}</Alert>}
      {s?.busy && <Alert tone="info">{t('Ada cadangan atau pemulihan yang sedang berjalan. Selesaikan dulu sebelum memulai yang baru.', 'A backup or restore is running. Wait for it to finish before starting a new one.')}</Alert>}

      <Tabs defaultValue="backups">
        <TabsList>
          <TabsTrigger value="backups" count={s?.total}>{t('Cadangan', 'Backups')}</TabsTrigger>
          <TabsTrigger value="restores">{t('Riwayat pemulihan', 'Restore history')}</TabsTrigger>
        </TabsList>
        <TabsContent value="backups">
          <DataTable<Backup>
            list={list}
            columns={columns}
            searchable
            searchPlaceholder={t('Cari catatan…', 'Search notes…')}
            onRowClick={(b) => nav(hostingPath(accountId, `backups/${b.id}`))}
            toolbar={
              <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
                <Select aria-label={t('Jenis', 'Type')} className="w-full sm:w-40" value={String(list.params.type ?? '')} onChange={(e) => list.setParams({ type: e.target.value })} placeholder={t('Semua jenis', 'All types')} options={BACKUP_TYPES.map((x) => ({ value: x.value, label: tm(x.label) }))} />
                <Select aria-label={t('Asal', 'Origin')} className="w-full sm:w-40" value={String(list.params.kind ?? '')} onChange={(e) => list.setParams({ kind: e.target.value })} placeholder={t('Semua asal', 'All origins')} options={Object.entries(KIND_LABEL).filter(([k]) => k !== 'import').map(([value, m]) => ({ value, label: tm(m) }))} />
                <Select aria-label="Status" className="w-full sm:w-40" value={String(list.params.status ?? '')} onChange={(e) => list.setParams({ status: e.target.value })} placeholder={t('Semua status', 'All statuses')} options={[{ value: 'ready', label: t('Siap', 'Ready') }, { value: 'creating', label: t('Sedang dibuat', 'Creating') }, { value: 'failed', label: t('Gagal', 'Failed') }]} />
              </div>
            }
            rowActions={(b) => [
              { label: t('Lihat rincian', 'View details'), icon: Eye, to: hostingPath(accountId, `backups/${b.id}`) },
              { label: t('Pulihkan', 'Restore'), icon: RotateCcw, onSelect: () => setRestoring(b), hidden: b.status !== 'ready' || suspended },
              { label: t('Unduh', 'Download'), icon: Download, onSelect: () => startDownload(`${base}/${b.id}/download`), hidden: b.status !== 'ready' },
              { label: t('Hapus', 'Delete'), icon: Trash2, danger: true, separator: true, onSelect: () => void del(b), hidden: b.status === 'creating' || (isCustomer(me) && b.kind === 'scheduled') },
            ]}
            empty={{
              icon: HardDrive,
              title: t('Belum ada cadangan', 'No backups yet'),
              description: t('Cadangan menyimpan salinan website, email, dan database Anda supaya aman jika terjadi kesalahan. Buat yang pertama sekarang.', 'Backups keep a copy of your website, email and databases so you are safe if something goes wrong. Create your first one now.'),
              action: createBtn,
            }}
          />
        </TabsContent>
        <TabsContent value="restores">
          <DataTable<Restore> list={restores} columns={restoreCols} onRowClick={(r) => setRestoreUrl(`${base}/restores/${r.id}`)}
            empty={<EmptyState compact icon={History} title={t('Belum ada pemulihan', 'No restores yet')} description={t('Setelah Anda memulihkan cadangan, riwayatnya muncul di sini.', 'After you restore a backup, its history shows up here.')} />} />
        </TabsContent>
      </Tabs>

      <CreateBackupDialog accountId={accountId} open={createOpen} onOpenChange={setCreateOpen} onStarted={setJobId} />
      <UploadBackupDialog accountId={accountId} open={uploadOpen} onOpenChange={setUploadOpen} />
      {restoring && <RestoreWizard accountId={accountId} backup={restoring} open onOpenChange={(v) => !v && setRestoring(null)} onStarted={setRestoreJob} />}
      <JobProgressDialog jobId={jobId} onClose={() => setJobId(null)} title={t('Membuat cadangan', 'Creating backup')} successMessage={t('Berhasil membuat cadangan', 'Backup created successfully')}
        onDone={() => { invalidate(base); }} onFailed={() => invalidate(base)} />
      <JobProgressDialog jobId={restoreJob} onClose={() => setRestoreJob(null)} title={t('Memulihkan cadangan', 'Restoring backup')} successMessage={t('Berhasil memulihkan cadangan', 'Backup restored successfully')} onDone={() => invalidate(base)} onFailed={() => invalidate(base)} />
      <RestoreDetailDialog url={restoreUrl} onClose={() => setRestoreUrl(null)} />
    </div>
  );
}
