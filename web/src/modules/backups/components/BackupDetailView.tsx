import { Download, FolderSearch, History, ListChecks, RotateCcw, Trash2, UserPlus } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';
import { Alert, Button, Card, CardContent, CardHeader, DataTable, EmptyState, ErrorState, JobProgressDialog, KeyValueList, PageHeader, PageLoader, Tabs, TabsContent, TabsList, TabsTrigger, confirm, type Column } from '@/components/ui';
import { isCustomer, useMe } from '@/lib/auth';
import { formatBytes, formatDateTime } from '@/lib/format';
import { t } from '@/lib/i18n';
import { adminPath, hostingPath, useAccountId } from '@/lib/modules';
import { api } from '@/lib/api';
import { invalidate, useApi } from '@/lib/query';
import { ADMIN, hostBase, restoreKindLabel, startDownload, typeLabel, type Backup, type Restore } from '../api';
import { BackupBrowser } from './BackupBrowser';
import { BackupStatusBadge, KindBadge, RunStatusBadge, StorageBadges, TypeBadge } from './badges';
import { RestoreAccountDialog } from './RestoreAccountDialog';
import { RestoreDetailDialog } from './RestoreDetailDialog';
import { RestoreWizard } from './RestoreWizard';

export function BackupDetailView({ mode, backupId }: { mode: 'hosting' | 'admin'; backupId: string | undefined }) {
  const routeAccount = useAccountId();
  const me = useMe();
  const nav = useNavigate();
  const admin = mode === 'admin';
  const url = admin ? `${ADMIN}/backups/${backupId}` : `${hostBase(routeAccount)}/${backupId}`;
  const q = useApi<Backup>(url, { staleTime: 0, refetchInterval: (query: any) => (query.state.data?.status === 'creating' ? 2000 : false) });
  const [wizard, setWizard] = useState<{ mode?: 'files'; paths?: string[] } | null>(null);
  const [jobId, setJobId] = useState<number | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [restoreUrl, setRestoreUrl] = useState<string | null>(null);
  const [recreate, setRecreate] = useState<Backup | null>(null);
  const [recreateJob, setRecreateJob] = useState<number | null>(null);
  const [deleting, setDeleting] = useState(false);

  if (q.isLoading) return <PageLoader />;
  const b = q.data;
  if (q.error || !b) return <ErrorState error={q.error} onRetry={() => q.refetch()} backTo={admin ? adminPath('backups') : hostingPath(routeAccount, 'backups')} />;

  const accountId = admin ? b.account_id : routeAccount;
  const listPath = admin ? adminPath('backups') : hostingPath(routeAccount, 'backups');
  const ready = b.status === 'ready';
  const orphan = !!b.orphan || (admin && b.account_id == null);
  const canDelete = b.status !== 'creating' && !(isCustomer(me) && b.kind === 'scheduled');
  const dlUrl = admin ? `${ADMIN}/backups/${b.id}/download` : `${hostBase(routeAccount)}/${b.id}/download`;
  const inc = b.includes ?? {};
  const restoreBase = admin ? `${ADMIN}/restores` : `${hostBase(routeAccount)}/restores`;

  const remove = async () => {
    const ok = await confirm({
      title: t(`Hapus cadangan #${b.id}?`, `Delete backup #${b.id}?`),
      description: t('Arsip ini dihapus dari server dan tujuan penyimpanan luar. Tindakan ini tidak bisa dibatalkan.', 'This archive is removed from the server and any remote destination. This cannot be undone.'),
      danger: true, confirmLabel: t('Hapus', 'Delete'),
      onConfirm: async () => {
        setDeleting(true);
        try {
          const res = await api<{ ok: boolean; warning?: string }>(url, { method: 'DELETE' });
          if (res.warning) toast.warning(res.warning);
        } finally { setDeleting(false); }
      },
    });
    if (ok) {
      toast.success(t('Berhasil menghapus cadangan', 'Backup deleted successfully'));
      invalidate({ url: admin ? `${ADMIN}/backups` : hostBase(routeAccount), exact: true }); invalidate(admin ? `${ADMIN}/summary` : `${hostBase(routeAccount)}/summary`);
      nav(listPath);
    }
  };

  const cols: Column<Restore>[] = [
    { key: 'created_at', header: t('Waktu', 'Time'), primary: true, render: (r) => formatDateTime(r.created_at) },
    { key: 'kind', header: t('Jenis', 'Type'), render: (r) => restoreKindLabel(r.kind) },
    { key: 'status', header: t('Status', 'Status'), render: (r) => <RunStatusBadge status={r.status} /> },
  ];

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
      <PageHeader
        back={{ to: listPath, label: t('Semua cadangan', 'All backups') }}
        title={t(`Cadangan #${b.id}`, `Backup #${b.id}`)}
        description={b.note || `${typeLabel(b.type)} · ${b.primary_domain ?? b.username}`}
        badge={<BackupStatusBadge status={b.status} />}
        actions={
          <>
            {canDelete && <Button variant="outline" icon={Trash2} loading={deleting} onClick={remove}>{t('Hapus', 'Delete')}</Button>}
            {ready && <Button variant="outline" icon={Download} onClick={() => startDownload(dlUrl)}>{t('Unduh', 'Download')}</Button>}
            {ready && orphan && <Button icon={UserPlus} onClick={() => setRecreate(b)}>{t('Buat ulang akun', 'Recreate account')}</Button>}
            {ready && !orphan && accountId != null && <Button icon={RotateCcw} onClick={() => setWizard({})}>{t('Pulihkan', 'Restore')}</Button>}
          </>
        }
      />
      {b.status === 'failed' && <Alert tone="danger" title={t('Cadangan ini gagal dibuat', 'This backup failed')}>{b.error ?? t('Coba buat cadangan baru. Jika terus gagal, hubungi dukungan.', 'Try creating a new backup. If it keeps failing, contact support.')}</Alert>}
      {b.status === 'creating' && <Alert tone="info" title={t('Cadangan sedang dibuat', 'Backup is being created')}>{t('Halaman ini diperbarui otomatis saat selesai.', 'This page refreshes automatically when it is done.')}</Alert>}
      {orphan && <Alert tone="warning" title={t('Akun asal sudah dihapus', 'The original account was deleted')}>{b.orphaned_at
        ? t(`Akun ini dihapus pada ${formatDateTime(b.orphaned_at)}. Cadangannya disimpan selama masa simpan yang diatur di Pengaturan cadangan, lalu dihapus otomatis. Selama masih ada, Anda bisa membuat ulang akunnya dari cadangan ini.`, `This account was deleted on ${formatDateTime(b.orphaned_at)}. Its backups are kept for the retention set in Backup settings, then removed automatically. Until then you can recreate the account from this backup.`)
        : t('Cadangannya disimpan selama masa simpan yang diatur, lalu dihapus otomatis. Anda bisa membuat ulang akunnya dari cadangan ini.', 'Its backups are kept for the configured retention, then removed automatically. You can recreate the account from this backup.')}</Alert>}
      {b.remote_state === 'failed' && <Alert tone="warning" title={t('Salinan ke tujuan luar gagal', 'Copy to the remote destination failed')}>{b.remote_error ?? t('Arsip tetap aman di server ini.', 'The archive is still safe on this server.')}</Alert>}

      <Tabs defaultValue="overview">
        <TabsList>
          <TabsTrigger value="overview" icon={ListChecks}>{t('Ringkasan', 'Summary')}</TabsTrigger>
          {ready && accountId != null && !orphan && b.type !== 'dns' && b.type !== 'databases' && <TabsTrigger value="browse" icon={FolderSearch}>{t('Isi cadangan', 'Contents')}</TabsTrigger>}
          <TabsTrigger value="restores" icon={History} count={b.restores?.length}>{t('Pemulihan', 'Restores')}</TabsTrigger>
        </TabsList>
        <TabsContent value="overview">
          <div className="grid gap-4 lg:grid-cols-2 [&>*]:min-w-0">
            <Card>
              <CardHeader title={t('Rincian', 'Details')} />
              <CardContent>
                <KeyValueList items={[
                  { label: t('Jenis', 'Type'), value: <TypeBadge type={b.type} /> },
                  { label: t('Asal', 'Origin'), value: <KindBadge kind={b.kind} /> },
                  { label: t('Ukuran', 'Size'), value: formatBytes(b.size_bytes) },
                  { label: t('Dibuat', 'Created'), value: formatDateTime(b.created_at) },
                  { label: t('Selesai', 'Finished'), value: b.finished_at ? formatDateTime(b.finished_at) : null },
                  { label: t('Disimpan di', 'Stored on'), value: <StorageBadges b={b} /> },
                  { label: t('Akun', 'Account'), value: b.primary_domain ? `${b.username} · ${b.primary_domain}` : b.username },
                  { label: t('Catatan', 'Note'), value: b.note ? <span className="[overflow-wrap:break-word] [word-break:normal]">{b.note}</span> : null },
                  { label: 'SHA-256', value: b.sha256 ? <span title={b.sha256}>{b.sha256.slice(0, 12)}…{b.sha256.slice(-8)}</span> : null, mono: true, copy: b.sha256 ?? undefined },
                  { label: t('Terlihat oleh pelanggan', 'Visible to customer'), value: b.customer_visible ? t('Ya', 'Yes') : t('Tidak', 'No'), hidden: !admin },
                ]} />
              </CardContent>
            </Card>
            <Card>
              <CardHeader title={t('Isi cadangan', 'What is inside')} />
              <CardContent>
                <KeyValueList items={[
                  { label: t('File website', 'Website files'), value: inc.files ? t('Ya', 'Yes') : t('Tidak', 'No') },
                  { label: t('Email', 'Email'), value: inc.mail ? t(`Ya · ${inc.mailboxes ?? 0} kotak surat`, `Yes · ${inc.mailboxes ?? 0} mailboxes`) : t('Tidak', 'No') },
                  { label: t('DNS', 'DNS'), value: inc.dns ? t('Ya', 'Yes') : t('Tidak', 'No') },
                  { label: t('Database', 'Databases'), value: inc.databases?.length ? <NameList names={inc.databases.map((d) => d.name)} /> : t('Tidak ada', 'None') },
                  { label: t('Domain', 'Domains'), value: inc.domains?.length ? <NameList names={inc.domains} /> : null },
                ]} />
              </CardContent>
            </Card>
          </div>
        </TabsContent>
        {ready && accountId != null && !orphan && (
          <TabsContent value="browse">
            <Card>
              <CardHeader title={t('Jelajahi isi cadangan', 'Browse the backup')} description={t('Pilih file atau folder lalu pulihkan hanya itu, tanpa menyentuh yang lain.', 'Pick files or folders and restore only those, leaving everything else alone.')}
                actions={<Button icon={RotateCcw} disabled={picked.length === 0} onClick={() => setWizard({ mode: 'files', paths: picked })}>{t('Pulihkan yang dipilih', 'Restore selected')}</Button>} />
              <CardContent><BackupBrowser accountId={accountId} backupId={b.id} selected={picked} onChange={setPicked} height="max-h-96" /></CardContent>
            </Card>
          </TabsContent>
        )}
        <TabsContent value="restores">
          <DataTable<Restore> rows={b.restores ?? []} columns={cols} pageSize={10} onRowClick={(r) => setRestoreUrl(`${restoreBase}/${r.id}`)}
            empty={<EmptyState compact icon={History} title={t('Belum pernah dipulihkan', 'Never restored')} description={t('Riwayat pemulihan dari cadangan ini muncul di sini.', 'Restores made from this backup appear here.')} />} />
        </TabsContent>
      </Tabs>

      {accountId != null && (
        <RestoreWizard accountId={accountId} backup={b} open={!!wizard} onOpenChange={(v) => !v && setWizard(null)} initialMode={wizard?.mode} initialPaths={wizard?.paths} onStarted={setJobId} />
      )}
      <JobProgressDialog jobId={jobId} onClose={() => setJobId(null)} title={t('Memulihkan cadangan', 'Restoring backup')} successMessage={t('Berhasil memulihkan cadangan', 'Backup restored successfully')}
        onDone={() => { invalidate(url); if (accountId != null) invalidate(hostBase(accountId)); }} onFailed={() => invalidate(url)} />
      <RestoreAccountDialog backup={recreate} onClose={() => setRecreate(null)} onStarted={setRecreateJob} />
      <JobProgressDialog jobId={recreateJob} onClose={() => setRecreateJob(null)} title={t('Membuat ulang akun', 'Recreating account')} successMessage={t('Akun berhasil dibuat ulang', 'Account recreated successfully')} onDone={() => invalidate(ADMIN)} />
      <RestoreDetailDialog url={restoreUrl} credentialsUrl={admin && restoreUrl ? `${restoreUrl}`.replace(/\/(\d+)$/, '/$1/credentials') : undefined} onClose={() => setRestoreUrl(null)} />
    </div>
  );
}

/** Short technical names (databases, domains) as wrapping chips, so a name never breaks in the middle. */
function NameList({ names }: { names: string[] }) {
  return (
    <span className="flex flex-wrap justify-end gap-1">
      {names.map((n) => <code key={n} className="rounded bg-surface-2 px-1.5 py-0.5 font-mono text-xs [overflow-wrap:normal] [word-break:normal]">{n}</code>)}
    </span>
  );
}
