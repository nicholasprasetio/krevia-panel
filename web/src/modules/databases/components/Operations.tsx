import { Archive, ArrowRightLeft, DatabaseBackup, Download, FileUp, History, RefreshCw, ShieldCheck, Stethoscope, Table2, Trash2, Wrench, Zap } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Alert, Badge, Button, confirm, DataTable, Dialog, FileDropzone, FormDialog, FormField, Input, JobProgressDialog, Select, StatusBadge, Switch, Textarea, type ActionItem, type Column } from '@/components/ui';
import { formatBytes, formatDateTime } from '@/lib/format';
import { t } from '@/lib/i18n';
import { hostingPath } from '@/lib/modules';
import { invalidate, useApi, useApiMutation, useListQuery } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { dbBase, ENGINE_LABEL, type Backup, type Database, type DbMeta, type Engine, type JobRef } from '../api';

type JobState = { id: number; title: string; success: string } | null;

interface MaintResult { action: string; ok: boolean; results: { table: string; status: string; message: string }[] }

/** Shared per-database operations + their dialogs (used by the list and the detail page). */
export function useDatabaseOps(accountId: number, meta: DbMeta | undefined, opts: { onDeleted?: () => void } = {}) {
  const base = dbBase(accountId);
  const [job, setJob] = useState<JobState>(null);
  const [importing, setImporting] = useState<Database | null>(null);
  const [deleting, setDeleting] = useState<Database | null>(null);
  const [backingUp, setBackingUp] = useState<Database | null>(null);
  const [maint, setMaint] = useState<{ db: Database; data: MaintResult } | null>(null);

  const refresh = useApiMutation<Database>({ url: (d) => `${base}/${d.id}/refresh`, invalidate: [base], success: { id: 'Berhasil memperbarui ukuran database', en: 'Database size refreshed' } });
  const maintenance = useApiMutation<{ db: Database; action: string }, MaintResult>({
    url: (v) => `${base}/${v.db.id}/maintenance`,
    body: (v) => ({ action: v.action }),
    invalidate: [base],
    onSuccess: (data, v) => setMaint({ db: v.db, data }),
  });

  const actionsFor = (db: Database): ActionItem[] => [
    { label: t('Kelola hak akses', 'Manage access'), icon: ShieldCheck, to: hostingPath(accountId, `databases/${db.id}`) },
    { label: t('Buka pengelola database', 'Open database manager'), icon: Table2, to: hostingPath(accountId, `databases/manager/${db.id}`), hidden: !meta?.features.db_manager },
    { label: t('Buat cadangan', 'Create backup'), icon: DatabaseBackup, onSelect: () => setBackingUp(db), separator: true },
    { label: t('Impor file SQL', 'Import SQL file'), icon: FileUp, onSelect: () => setImporting(db) },
    { label: t('Perbarui ukuran', 'Refresh size'), icon: RefreshCw, onSelect: () => refresh.mutate(db) },
    { label: t('Periksa tabel', 'Check tables'), icon: Stethoscope, onSelect: () => maintenance.mutate({ db, action: 'check' }), hidden: db.engine !== 'mysql', separator: true },
    { label: t('Perbaiki tabel', 'Repair tables'), icon: Wrench, onSelect: () => maintenance.mutate({ db, action: 'repair' }), hidden: db.engine !== 'mysql' },
    { label: t('Optimalkan tabel', 'Optimize tables'), icon: Zap, onSelect: () => maintenance.mutate({ db, action: 'optimize' }), hidden: db.engine !== 'mysql' },
    { label: t('Hapus database', 'Delete database'), icon: Trash2, danger: true, separator: true, onSelect: () => setDeleting(db) },
  ];

  const dialogs: ReactNode = (
    <>
      <DeleteDatabaseDialog accountId={accountId} db={deleting} onClose={() => setDeleting(null)} onDeleted={opts.onDeleted} />
      <BackupDialog accountId={accountId} db={backingUp} onClose={() => setBackingUp(null)} onJob={(id, db) => setJob({ id, title: t(`Mencadangkan ${db.name}`, `Backing up ${db.name}`), success: t('Cadangan selesai dibuat', 'Backup created successfully') })} />
      <ImportDialog accountId={accountId} meta={meta} db={importing} onClose={() => setImporting(null)} onJob={(id, db) => { setImporting(null); setJob({ id, title: t(`Mengimpor ke ${db.name}`, `Importing into ${db.name}`), success: t('Impor selesai', 'Import finished') }); }} />
      <MaintenanceResult data={maint} onClose={() => setMaint(null)} />
      <JobProgressDialog
        jobId={job?.id ?? null}
        title={job?.title}
        successMessage={job?.success}
        onClose={() => setJob(null)}
        onDone={() => { void invalidate(base); void invalidate(`/api/accounts/${accountId}`); }}
      />
    </>
  );
  return { actionsFor, dialogs, openBackup: setBackingUp, openImport: setImporting, openDelete: setDeleting };
}

function MaintenanceResult({ data, onClose }: { data: { db: Database; data: MaintResult } | null; onClose: () => void }) {
  const titles: Record<string, string> = { check: t('Hasil pemeriksaan tabel', 'Table check result'), repair: t('Hasil perbaikan tabel', 'Table repair result'), optimize: t('Hasil optimasi tabel', 'Table optimization result') };
  return (
    <Dialog open={!!data} onOpenChange={(v) => !v && onClose()} icon={Stethoscope} size="lg" title={data ? titles[data.data.action] ?? '' : ''} description={data?.db.name}
      footer={<Button onClick={onClose}>{t('Tutup', 'Close')}</Button>}>
      {data && (
        <div className="grid gap-3">
          <Alert tone={data.data.ok ? 'success' : 'warning'}>{data.data.ok ? t('Semua tabel dalam kondisi baik.', 'All tables look fine.') : t('Ada tabel yang perlu perhatian. Lihat rinciannya di bawah.', 'Some tables need attention. See details below.')}</Alert>
          <div className="max-h-72 overflow-auto rounded-lg border border-line">
            <table className="w-full text-sm">
              <thead className="bg-surface-2 text-left text-xs text-fg-muted"><tr><th className="px-3 py-2">{t('Tabel', 'Table')}</th><th className="px-3 py-2">{t('Status', 'Status')}</th><th className="px-3 py-2">{t('Keterangan', 'Message')}</th></tr></thead>
              <tbody>
                {data.data.results.length === 0 && <tr><td colSpan={3} className="px-3 py-4 text-center text-fg-muted">{t('Database ini belum punya tabel.', 'This database has no tables yet.')}</td></tr>}
                {data.data.results.map((r, i) => (
                  <tr key={i} className="border-t border-line"><td className="px-3 py-2 font-mono text-xs">{r.table}</td><td className="px-3 py-2">{r.status}</td><td className="px-3 py-2 text-fg-muted">{r.message}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </Dialog>
  );
}

function DeleteDatabaseDialog({ accountId, db, onClose, onDeleted }: { accountId: number; db: Database | null; onClose: () => void; onDeleted?: () => void }) {
  const base = dbBase(accountId);
  const [typed, setTyped] = useState('');
  const [dropUsers, setDropUsers] = useState(false);
  const del = useApiMutation<Database, { dropped_users: string[] }>({
    method: 'DELETE',
    url: (d) => `${base}/${d.id}${dropUsers ? '?drop_users=1' : ''}`,
    invalidate: [base, `/api/accounts/${accountId}`],
    success: (res) => ({ id: res.dropped_users?.length ? `Berhasil menghapus database dan ${res.dropped_users.length} pengguna` : 'Berhasil menghapus database', en: res.dropped_users?.length ? `Database and ${res.dropped_users.length} user(s) deleted` : 'Database deleted' }),
  });
  useEffect(() => { if (db) { setTyped(''); setDropUsers(false); } }, [db]);
  const orphanUsers = db ? db.users.length : 0;
  return (
    <FormDialog
      open={!!db}
      onOpenChange={(v) => !v && onClose()}
      danger
      title={db ? t(`Hapus database ${db.name}?`, `Delete database ${db.name}?`) : ''}
      description={t('Semua tabel dan data di dalamnya terhapus permanen dan tidak bisa dikembalikan. Pertimbangkan membuat cadangan dulu.', 'All tables and data inside are permanently deleted and cannot be recovered. Consider creating a backup first.')}
      submitLabel={t('Hapus database', 'Delete database')}
      submitDisabled={typed !== db?.name}
      submitting={del.isPending}
      onSubmit={async () => { if (!db) return; await del.mutateAsync(db); onClose(); onDeleted?.(); }}
    >
      <div className="grid gap-4">
        {orphanUsers > 0 && (
          <Switch checked={dropUsers} onCheckedChange={setDropUsers} label={t('Hapus juga pengguna yang tidak punya database lain', 'Also delete users left without any database')} description={t(`Pengguna terhubung: ${db!.users.map((u) => u.username).join(', ')}`, `Linked users: ${db!.users.map((u) => u.username).join(', ')}`)} />
        )}
        <FormField label={t(`Ketik ${db?.name ?? ''} untuk melanjutkan`, `Type ${db?.name ?? ''} to continue`)} required>
          <Input mono autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
        </FormField>
      </div>
    </FormDialog>
  );
}

function BackupDialog({ accountId, db, onClose, onJob }: { accountId: number; db: Database | null; onClose: () => void; onJob: (jobId: number, db: Database) => void }) {
  const base = dbBase(accountId);
  const form = useForm({ note: '' });
  const create = useApiMutation<{ note: string }, JobRef>({ url: () => `${base}/${db?.id}/backups`, invalidate: [`${base}/backups`], errorToast: false });
  return (
    <FormDialog
      open={!!db}
      onOpenChange={(v) => { if (!v) { onClose(); form.reset(); } }}
      icon={DatabaseBackup}
      title={db ? t(`Cadangkan ${db.name}`, `Back up ${db.name}`) : ''}
      description={t('Membuat file .sql.gz berisi seluruh tabel dan data. Proses berjalan di latar belakang.', 'Creates a .sql.gz file with all tables and data. It runs in the background.')}
      submitLabel={t('Mulai cadangan', 'Start backup')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        if (!db) return;
        const res = await create.mutateAsync({ note: v.note.trim() || undefined } as any);
        const d = db;
        onClose();
        form.reset();
        onJob(res.job.id, d);
      })}
    >
      <FormField label={t('Catatan', 'Note')} optional error={form.errors.note} hint={t('Contoh: sebelum update plugin.', 'Example: before plugin update.')}>
        <Input maxLength={200} {...form.bind('note')} autoFocus />
      </FormField>
    </FormDialog>
  );
}

function ImportDialog({ accountId, meta, db, onClose, onJob }: { accountId: number; meta?: DbMeta; db: Database | null; onClose: () => void; onJob: (jobId: number, db: Database) => void }) {
  const base = dbBase(accountId);
  const [pre, setPre] = useState(true);
  useEffect(() => { if (db) setPre(true); }, [db]);
  const maxMb = meta?.policy.max_upload_mb ?? 64;
  return (
    <Dialog
      open={!!db}
      onOpenChange={(v) => !v && onClose()}
      icon={FileUp}
      size="lg"
      title={db ? t(`Impor ke ${db.name}`, `Import into ${db.name}`) : ''}
      description={t('Unggah file .sql atau .sql.gz dari phpMyAdmin, mysqldump, atau pg_dump.', 'Upload a .sql or .sql.gz file from phpMyAdmin, mysqldump or pg_dump.')}
      footer={<Button variant="outline" onClick={onClose}>{t('Batal', 'Cancel')}</Button>}
    >
      {db && (
        <div className="grid gap-4">
          <Alert tone="warning">{t('Isi file akan dijalankan di database ini dan bisa menimpa tabel yang sudah ada.', 'The file is executed on this database and can overwrite existing tables.')}</Alert>
          <Switch checked={pre} onCheckedChange={setPre} label={t('Buat cadangan pengaman sebelum impor', 'Create a safety backup before importing')} description={t('Disarankan. Anda bisa memulihkannya jika hasil impor tidak sesuai.', 'Recommended. You can restore it if the result is not what you expected.')} />
          <FileDropzone
            url={`${base}/${db.id}/import`}
            field="file"
            data={{ pre_backup: pre ? '1' : '0' }}
            accept=".sql,.gz,.sql.gz"
            maxSize={maxMb * 1024 * 1024}
            hint={t(`Maksimal ${maxMb} MB. Format: .sql, .sql.gz`, `Up to ${maxMb} MB. Formats: .sql, .sql.gz`)}
            onUploaded={(_f, res) => { const id = (res as JobRef | undefined)?.job?.id; if (id) onJob(id, db); }}
          />
        </div>
      )}
    </Dialog>
  );
}

/** Backups table (all databases, or only one when databaseId is given). */
export function BackupsTable({ accountId, meta, databaseId, toolbar }: { accountId: number; meta?: DbMeta; databaseId?: number; toolbar?: ReactNode }) {
  const base = dbBase(accountId);
  const list = useListQuery<Backup>(`${base}/backups`, { perPage: 10, ...(databaseId ? { database_id: databaseId } : {}) });
  const [job, setJob] = useState<{ id: number; title: string } | null>(null);
  const [restoring, setRestoring] = useState<Backup | null>(null);
  const [pre, setPre] = useState(true);
  const busy = list.items.some((b) => b.status === 'creating');
  useEffect(() => {
    if (!busy) return;
    const h = setInterval(() => void list.refetch(), 3000);
    return () => clearInterval(h);
  }, [busy]); // eslint-disable-line react-hooks/exhaustive-deps

  const del = useApiMutation<Backup>({ method: 'DELETE', url: (b) => `${base}/backups/${b.id}`, invalidate: [`${base}/backups`], success: { id: 'Berhasil menghapus cadangan', en: 'Backup deleted' } });
  const restore = useApiMutation<{ b: Backup; pre: boolean }, JobRef>({
    url: (v) => `${base}/backups/${v.b.id}/restore`,
    body: (v) => ({ pre_backup: v.pre }),
    invalidate: [`${base}/backups`],
    onSuccess: (res, v) => { setRestoring(null); setJob({ id: res.job.id, title: t(`Memulihkan ${v.b.database}`, `Restoring ${v.b.database}`) }); },
  });

  const columns: Column<Backup>[] = [
    { key: 'database', header: t('Database', 'Database'), primary: true, render: (b) => (
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2"><span className="font-medium">{b.database}</span><Badge size="sm" tone="neutral">{ENGINE_LABEL[b.engine]}</Badge></div>
        <div className="truncate font-mono text-xs text-fg-muted" title={b.file_name}>{b.file_name}</div>
        {b.note && <div className="text-xs text-fg-muted">{b.note}</div>}
      </div>
    ) },
    { key: 'kind', header: t('Jenis', 'Type'), hideBelowLg: true, render: (b) => b.kind === 'pre-restore' ? <Badge tone="info" size="sm" icon={History}>{t('Otomatis sebelum pemulihan', 'Auto, before restore')}</Badge> : <Badge tone="neutral" size="sm">{t('Manual', 'Manual')}</Badge> },
    { key: 'size_bytes', header: t('Ukuran', 'Size'), align: 'right', render: (b) => b.status === 'ready' ? formatBytes(b.size_bytes) : '-' },
    { key: 'status', header: t('Status', 'Status'), render: (b) => <StatusBadge status={b.status === 'creating' ? 'running' : b.status === 'ready' ? 'done' : 'failed'} label={b.status === 'creating' ? t('Sedang dibuat', 'Creating') : b.status === 'ready' ? t('Siap', 'Ready') : t('Gagal', 'Failed')} /> },
    { key: 'created_at', header: t('Dibuat', 'Created'), hideBelowLg: true, render: (b) => formatDateTime(b.created_at) },
  ];

  return (
    <>
      <DataTable
        list={list}
        columns={columns}
        searchable={!databaseId}
        searchPlaceholder={t('Cari cadangan…', 'Search backups…')}
        toolbar={toolbar}
        rowActions={(b) => [
          { label: t('Unduh (.sql.gz)', 'Download (.sql.gz)'), icon: Download, onSelect: () => { window.location.href = `${base}/backups/${b.id}/download`; }, hidden: b.status !== 'ready' },
          { label: t('Pulihkan', 'Restore'), icon: ArrowRightLeft, onSelect: () => { setPre(true); setRestoring(b); }, hidden: b.status !== 'ready' },
          { label: t('Hapus cadangan', 'Delete backup'), icon: Trash2, danger: true, separator: true, hidden: b.status === 'creating',
            onSelect: () => void confirm({
              title: t('Hapus cadangan ini?', 'Delete this backup?'),
              description: t(`File ${b.file_name} akan dihapus permanen dan tidak bisa dikembalikan.`, `The file ${b.file_name} is permanently deleted and cannot be recovered.`),
              danger: true, confirmLabel: t('Hapus', 'Delete'), onConfirm: () => del.mutateAsync(b),
            }) },
        ]}
        empty={{
          icon: Archive,
          title: t('Belum ada cadangan', 'No backups yet'),
          description: t(`Cadangan menyimpan seluruh isi database sebagai satu file. Server menyimpan maksimal ${meta?.policy.backup_keep ?? 5} cadangan per database.`, `A backup saves your whole database as one file. Up to ${meta?.policy.backup_keep ?? 5} backups are kept per database.`),
        }}
      />
      <FormDialog
        open={!!restoring}
        onOpenChange={(v) => !v && setRestoring(null)}
        danger
        icon={ArrowRightLeft}
        title={restoring ? t(`Pulihkan ${restoring.database}?`, `Restore ${restoring.database}?`) : ''}
        description={t('Isi database akan diganti dengan isi cadangan ini. Data yang dibuat setelah cadangan dibuat akan hilang.', 'The database content is replaced by this backup. Data created after the backup was made will be lost.')}
        submitLabel={t('Pulihkan sekarang', 'Restore now')}
        submitting={restore.isPending}
        onSubmit={async () => { if (restoring) await restore.mutateAsync({ b: restoring, pre }); }}
      >
        <Switch checked={pre} onCheckedChange={setPre} label={t('Buat cadangan pengaman dulu', 'Create a safety backup first')} description={t('Kondisi database saat ini disimpan, jadi pemulihan bisa dibatalkan.', 'The current state is saved so you can undo the restore.')} />
      </FormDialog>
      <JobProgressDialog jobId={job?.id ?? null} title={job?.title} successMessage={t('Pemulihan selesai', 'Restore finished')} onClose={() => setJob(null)} onDone={() => { void invalidate(base); }} />
    </>
  );
}

/** Dialog to start a backup from a database picker (backups page). */
export function PickBackupDialog({ accountId, engines, open, onOpenChange, onJob }: { accountId: number; engines?: Engine[]; open: boolean; onOpenChange: (v: boolean) => void; onJob: (id: number, name: string) => void }) {
  const base = dbBase(accountId);
  const dbs = useApi<{ items: Database[] }>(open ? base : null, { params: { perPage: 100 } });
  const [dbId, setDbId] = useState<number | ''>('');
  const [note, setNote] = useState('');
  const create = useApiMutation<void, JobRef>({ url: () => `${base}/${dbId}/backups`, body: () => (note.trim() ? { note: note.trim() } : {}), invalidate: [`${base}/backups`] });
  return (
    <FormDialog
      open={open}
      onOpenChange={(v) => { onOpenChange(v); if (!v) { setDbId(''); setNote(''); } }}
      icon={DatabaseBackup}
      title={t('Buat cadangan database', 'Back up a database')}
      submitLabel={t('Mulai cadangan', 'Start backup')}
      submitDisabled={!dbId}
      submitting={create.isPending}
      onSubmit={async () => {
        const res = await create.mutateAsync();
        const name = dbs.data?.items.find((d) => d.id === dbId)?.name ?? '';
        onOpenChange(false);
        onJob(res.job.id, name);
        setDbId(''); setNote('');
      }}
    >
      <div className="grid gap-4">
        <FormField label={t('Database', 'Database')} required>
          <Select value={dbId} onChange={(e) => setDbId(Number(e.target.value) || '')} placeholder={t('Pilih database', 'Pick a database')} options={(dbs.data?.items ?? []).filter((d) => !engines || engines.includes(d.engine)).map((d) => ({ value: d.id, label: `${d.name} (${ENGINE_LABEL[d.engine]})` }))} />
        </FormField>
        <FormField label={t('Catatan', 'Note')} optional>
          <Textarea rows={2} maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} />
        </FormField>
      </div>
    </FormDialog>
  );
}

