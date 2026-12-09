import { Archive, Download, Eye, HardDrive, Plus, Trash2, TriangleAlert, UserPlus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';
import { Badge, Button, Card, CardContent, CardHeader, DataTable, JobProgressDialog, PageHeader, Progress, Select, StatCard, confirm, type Column } from '@/components/ui';
import { isSuperAdmin, useMe } from '@/lib/auth';
import { formatBytes, formatDateTime, formatRelative } from '@/lib/format';
import { t, tm } from '@/lib/i18n';
import { adminPath } from '@/lib/modules';
import { api } from '@/lib/api';
import { invalidate, useApi, useListQuery } from '@/lib/query';
import { ADMIN, BACKUP_TYPES, KIND_LABEL, startDownload, type Backup } from '../api';
import { AccountPickDialog } from '../components/AccountPickDialog';
import { BackupStatusBadge, KindBadge, RunStatusBadge, StorageBadges, TypeBadge } from '../components/badges';
import { CreateBackupDialog } from '../components/CreateBackupDialog';
import { RestoreAccountDialog } from '../components/RestoreAccountDialog';

interface Summary { backups: number; total_bytes: number; orphans: number; failed_24h: number; policies: number; destinations: number; last_run: { status: string; finished_at: string | null; created_at: string; policy_name?: string } | null; disk_free_bytes?: number }

export default function AdminBackups() {
  const nav = useNavigate();
  const me = useMe();
  const sa = isSuperAdmin(me);
  const summary = useApi<Summary>(`${ADMIN}/summary`);
  const list = useListQuery<Backup>(`${ADMIN}/backups`, { perPage: 15, type: '', kind: '', status: '', orphan: '' });
  const s = summary.data;
  const anyCreating = list.items.some((b) => b.status === 'creating');
  useEffect(() => {
    if (!anyCreating) return;
    const h = setInterval(() => { void list.refetch(); }, 3000);
    return () => clearInterval(h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anyCreating]);
  const [pick, setPick] = useState(false);
  const [createFor, setCreateFor] = useState<number | null>(null);
  const [jobId, setJobId] = useState<number | null>(null);
  const [recreate, setRecreate] = useState<Backup | null>(null);
  const [recreateJob, setRecreateJob] = useState<number | null>(null);

  const refresh = () => { invalidate(ADMIN); };
  const del = (b: Backup) => confirm({
    title: t(`Hapus cadangan #${b.id}?`, `Delete backup #${b.id}?`),
    description: t(`Arsip milik ${b.username} dihapus permanen dari server dan tujuan penyimpanan luar. Tidak bisa dibatalkan.`, `The archive of ${b.username} is permanently removed from the server and any remote destination. This cannot be undone.`),
    danger: true, confirmLabel: t('Hapus', 'Delete'),
    onConfirm: async () => {
      const res = await api<{ ok: boolean; warning?: string }>(`${ADMIN}/backups/${b.id}`, { method: 'DELETE' });
      toast.success(t('Berhasil menghapus cadangan', 'Backup deleted successfully'));
      if (res.warning) toast.warning(res.warning);
      refresh();
    },
  });

  const columns: Column<Backup>[] = [
    { key: 'account', header: t('Akun', 'Account'), primary: true, render: (b) => (
      <div className="grid"><span className="flex items-center gap-2 font-medium">{b.username}{b.orphan && <Badge tone="warning" size="sm">{t('Akun dihapus', 'Account deleted')}</Badge>}</span>
        <span className="text-xs text-fg-muted">{b.primary_domain ?? '—'} · #{b.id}</span>{b.note && <span className="max-w-xs truncate text-xs text-fg-muted" title={b.note}>{b.note}</span>}</div>
    ) },
    { key: 'type', header: t('Jenis', 'Type'), render: (b) => <TypeBadge type={b.type} /> },
    { key: 'kind', header: t('Asal', 'Origin'), hideBelowLg: true, render: (b) => <KindBadge kind={b.kind} /> },
    { key: 'size_bytes', header: t('Ukuran', 'Size'), align: 'right', render: (b) => (b.status === 'ready' ? formatBytes(b.size_bytes) : '—') },
    { key: 'storage', header: t('Disimpan di', 'Stored on'), hideBelowLg: true, render: (b) => <StorageBadges b={b} /> },
    { key: 'status', header: t('Status', 'Status'), render: (b) => <BackupStatusBadge status={b.status} /> },
    { key: 'created_at', header: t('Dibuat', 'Created'), hideBelowLg: true, render: (b) => formatDateTime(b.created_at) },
  ];

  const used = s ? s.total_bytes : 0;
  const free = s?.disk_free_bytes;
  const pct = free != null && used + free > 0 ? Math.round((used / (used + free)) * 100) : 0;

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
      <PageHeader icon={HardDrive} title={t('Cadangan', 'Backups')} description={t('Semua cadangan akun hosting, penyimpanan, dan akun yang sudah dihapus tetapi masih bisa dipulihkan.', 'All hosting account backups, storage use, and deleted accounts that can still be restored.')}
        actions={<Button icon={Plus} onClick={() => setPick(true)}>{t('Cadangkan akun', 'Back up an account')}</Button>} />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard loading={summary.isLoading} label={t('Total cadangan', 'Total backups')} value={s ? String(s.backups) : '—'} icon={Archive} hint={s ? formatBytes(s.total_bytes) : undefined} />
        <StatCard loading={summary.isLoading} label={t('Gagal 24 jam terakhir', 'Failed in last 24h')} value={s ? String(s.failed_24h) : '—'} icon={TriangleAlert} tone={s && s.failed_24h > 0 ? 'danger' : undefined} />
        <StatCard loading={summary.isLoading} label={t('Akun terhapus', 'Deleted accounts')} value={s ? String(s.orphans) : '—'} icon={UserPlus} hint={t('Cadangan yang masih bisa dipakai membuat ulang akun', 'Backups that can still recreate an account')} />
        <StatCard loading={summary.isLoading} label={t('Jadwal & tujuan', 'Schedules & destinations')} value={s ? `${s.policies} / ${s.destinations}` : '—'} icon={HardDrive} to={adminPath('backups/policies')} />
      </div>
      <div className="grid gap-4 lg:grid-cols-2 [&>*]:min-w-0">
        <Card>
          <CardHeader title={t('Penyimpanan', 'Storage')} description={t('Ruang yang dipakai semua arsip cadangan di server ini.', 'Space used by all backup archives on this server.')} />
          <CardContent className="grid gap-3">
            <div className="flex items-baseline justify-between"><span className="text-2xl font-semibold">{s ? formatBytes(s.total_bytes) : '—'}</span>
              {free != null && <span className="text-sm text-fg-muted">{t(`${formatBytes(free)} masih kosong`, `${formatBytes(free)} free`)}</span>}</div>
            {sa && free != null && <Progress value={pct} tone="auto" />}
            {!sa && <p className="text-sm text-fg-muted">{t('Sisa ruang server hanya terlihat oleh super admin.', 'Free server space is only visible to the super admin.')}</p>}
          </CardContent>
        </Card>
        <Card>
          <CardHeader title={t('Jadwal terakhir berjalan', 'Latest scheduled run')} actions={<Button size="sm" variant="outline" to={adminPath('backups/runs')}>{t('Semua riwayat', 'All runs')}</Button>} />
          <CardContent>
            {s?.last_run ? (
              <div className="flex flex-wrap items-center gap-3"><RunStatusBadge status={s.last_run.status} /><span className="text-sm">{s.last_run.policy_name ?? t('Jadwal', 'Schedule')}</span>
                <span className="text-sm text-fg-muted">{formatRelative(s.last_run.finished_at ?? s.last_run.created_at)}</span></div>
            ) : <p className="text-sm text-fg-muted">{t('Belum ada jadwal yang berjalan. Buat jadwal agar cadangan dibuat otomatis.', 'No schedule has run yet. Create a schedule to back up automatically.')}</p>}
          </CardContent>
        </Card>
      </div>

      <DataTable<Backup>
        list={list}
        columns={columns}
        searchable
        searchPlaceholder={t('Cari catatan atau nama pengguna…', 'Search notes or username…')}
        onRowClick={(b) => nav(adminPath(`backups/${b.id}`))}
        toolbar={
          <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
            <Select aria-label={t('Jenis', 'Type')} className="w-full sm:w-36" value={String(list.params.type ?? '')} onChange={(e) => list.setParams({ type: e.target.value })} placeholder={t('Semua jenis', 'All types')} options={BACKUP_TYPES.map((x) => ({ value: x.value, label: tm(x.label) }))} />
            <Select aria-label={t('Asal', 'Origin')} className="w-full sm:w-36" value={String(list.params.kind ?? '')} onChange={(e) => list.setParams({ kind: e.target.value })} placeholder={t('Semua asal', 'All origins')} options={Object.entries(KIND_LABEL).map(([value, m]) => ({ value, label: tm(m) }))} />
            <Select aria-label="Status" className="w-full sm:w-36" value={String(list.params.status ?? '')} onChange={(e) => list.setParams({ status: e.target.value })} placeholder={t('Semua status', 'All statuses')} options={[{ value: 'ready', label: t('Siap', 'Ready') }, { value: 'creating', label: t('Sedang dibuat', 'Creating') }, { value: 'failed', label: t('Gagal', 'Failed') }]} />
            <Select aria-label={t('Akun', 'Account')} className="w-full sm:w-44" value={String(list.params.orphan ?? '')} onChange={(e) => list.setParams({ orphan: e.target.value })} placeholder={t('Semua akun', 'All accounts')} options={[{ value: '1', label: t('Hanya akun terhapus', 'Deleted accounts only') }]} />
          </div>
        }
        rowActions={(b) => [
          { label: t('Lihat rincian', 'View details'), icon: Eye, to: adminPath(`backups/${b.id}`) },
          { label: t('Buat ulang akun', 'Recreate account'), icon: UserPlus, onSelect: () => setRecreate(b), hidden: !b.orphan || b.status !== 'ready' },
          { label: t('Unduh', 'Download'), icon: Download, onSelect: () => startDownload(`${ADMIN}/backups/${b.id}/download`), hidden: b.status !== 'ready' },
          { label: t('Hapus', 'Delete'), icon: Trash2, danger: true, separator: true, onSelect: () => void del(b), hidden: b.status === 'creating' },
        ]}
        empty={{ icon: HardDrive, title: t('Belum ada cadangan', 'No backups yet'), description: t('Cadangan dari akun hosting akan muncul di sini, baik yang dibuat pelanggan maupun yang terjadwal.', 'Backups of hosting accounts show up here, whether customers made them or a schedule did.'),
          action: <Button icon={Plus} onClick={() => setPick(true)}>{t('Cadangkan akun', 'Back up an account')}</Button> }}
      />

      <AccountPickDialog open={pick} onOpenChange={setPick} onPick={setCreateFor} />
      {createFor != null && <CreateBackupDialog accountId={createFor} open onOpenChange={(v) => !v && setCreateFor(null)} onStarted={(id) => { setCreateFor(null); setJobId(id); }} />}
      <JobProgressDialog jobId={jobId} onClose={() => setJobId(null)} title={t('Membuat cadangan', 'Creating backup')} successMessage={t('Berhasil membuat cadangan', 'Backup created successfully')} onDone={refresh} onFailed={refresh} />
      <RestoreAccountDialog backup={recreate} onClose={() => setRecreate(null)} onStarted={setRecreateJob} />
      <JobProgressDialog jobId={recreateJob} onClose={() => setRecreateJob(null)} title={t('Membuat ulang akun', 'Recreating account')} successMessage={t('Akun berhasil dibuat ulang', 'Account recreated successfully')} onDone={refresh} onFailed={refresh} />
    </div>
  );
}
