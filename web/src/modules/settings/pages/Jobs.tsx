import { Ban, ListChecks, RotateCw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { Alert, Button, Card, CardContent, CodeBlock, confirm, DataTable, FormDialog, FormField, Input, JobProgressDialog, KeyValueList, PageHeader, Progress, Select, Sheet, StatusBadge, Tabs, TabsList, TabsTrigger, Toolbar, ToolbarSpacer, type Column } from '@/components/ui';
import { api } from '@/lib/api';
import { isSuperAdmin, useMe } from '@/lib/auth';
import { formatDateTime, formatDuration } from '@/lib/format';
import { t } from '@/lib/i18n';
import { useApi, useApiMutation, useListQuery } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { fe, API, qs, range, type JobRow } from '../api';

const URL_ = `${API}/jobs`;
type Summary = { queued: number; running: number; done: number; failed: number; cancelled: number };
const STATUSES: [keyof Summary | '', string, string][] = [['', 'Semua', 'All'], ['queued', 'Antre', 'Queued'], ['running', 'Berjalan', 'Running'], ['done', 'Selesai', 'Done'], ['failed', 'Gagal', 'Failed'], ['cancelled', 'Dibatalkan', 'Cancelled']];

export default function Jobs() {
  const me = useMe();
  const [sp] = useSearchParams();
  const list = useListQuery<JobRow>(URL_, { perPage: 20, status: sp.get('status') ?? '', type: sp.get('type') ?? '', sort: '', from: '', to: '' });
  const types = useApi<{ items: { type: string; n: number }[] }>(`${URL_}/types`);
  const [row, setRow] = useState<JobRow | null>(null);
  const [watch, setWatch] = useState<number | null>(null);
  const [prune, setPrune] = useState(false);
  const detail = useApi<JobRow>(row ? `${URL_}/${row.id}` : null, { refetchInterval: row && (row.status === 'running' || row.status === 'queued') ? 2000 : undefined });
  const summary = (list.data as any)?.summary as Summary | undefined;
  const p = list.params;

  const retry = useApiMutation<JobRow, { job: { id: number }; message?: string }>({ url: (j) => `${URL_}/${j.id}/retry`, invalidate: [URL_], onSuccess: (r) => { setRow(null); setWatch(r.job.id); } });
  const cancel = useApiMutation<JobRow>({ url: (j) => `${URL_}/${j.id}/cancel`, invalidate: [URL_], success: { id: 'Berhasil membatalkan tugas', en: 'Job cancelled' } });

  const doCancel = (j: JobRow) => void confirm({ title: t('Batalkan tugas ini?', 'Cancel this job?'), description: t('Tugas yang masih antre tidak akan dijalankan. Tugas yang sudah berjalan tidak bisa dibatalkan.', 'A queued job will not run. A job that already started cannot be cancelled.'),
    danger: true, confirmLabel: t('Batalkan tugas', 'Cancel job'), onConfirm: () => cancel.mutateAsync(j) });
  const actions = (j: JobRow) => [
    { label: t('Coba lagi', 'Retry'), icon: RotateCw, hidden: !j.can_retry, onSelect: () => retry.mutate(j) },
    { label: t('Batalkan', 'Cancel'), icon: Ban, danger: true, hidden: !j.can_cancel, onSelect: () => doCancel(j) },
  ];

  const columns: Column<JobRow>[] = [
    { key: 'title', header: t('Tugas', 'Job'), primary: true, render: (j) => <div className="min-w-0"><div className="font-medium">{j.title || j.type}</div><div className="font-mono text-xs text-fg-muted">#{j.id} · {j.type}</div></div> },
    { key: 'status', header: 'Status', render: (j) => <div className="grid gap-1.5"><StatusBadge status={j.status} />{(j.status === 'running' || j.status === 'queued') && <Progress value={j.progress} size="sm" />}</div> },
    { key: 'account_username', header: t('Akun', 'Account'), hideBelowLg: true, render: (j) => j.account_username ?? '—' },
    { key: 'username', header: t('Oleh', 'By'), hideBelowLg: true, render: (j) => j.username ?? t('sistem', 'system') },
    { key: 'created_at', header: t('Dibuat', 'Created'), sortable: true, render: (j) => formatDateTime(j.created_at) },
    { key: 'duration_seconds', header: t('Durasi', 'Duration'), hideBelowLg: true, align: 'right', render: (j) => j.duration_seconds == null ? '—' : formatDuration(j.duration_seconds) },
  ];
  const d = detail.data ?? row;

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
      <PageHeader icon={ListChecks} title={t('Tugas latar belakang', 'Background jobs')} description={t('Pekerjaan yang berjalan di belakang layar, seperti membuat akun, backup, dan pemasangan aplikasi.', 'Work that runs behind the scenes, such as creating accounts, backups and app installs.')}
        actions={isSuperAdmin(me) ? <Button variant="outline" icon={Trash2} onClick={() => setPrune(true)}>{t('Bersihkan', 'Clean up')}</Button> : undefined} />
      <Tabs value={String(p.status ?? '')} onValueChange={(v) => list.setParams({ status: v })}>
        <TabsList variant="pills">
          {STATUSES.map(([k, id, en]) => <TabsTrigger key={k || 'all'} value={k} count={k && summary ? summary[k] || undefined : undefined}>{t(id, en)}</TabsTrigger>)}
        </TabsList>
      </Tabs>
      <DataTable list={list} columns={columns} searchable searchPlaceholder={t('Cari tugas…', 'Search jobs…')} onRowClick={setRow} rowActions={actions}
        toolbar={
          <Toolbar>
            <Select aria-label={t('Jenis tugas', 'Job type')} selectSize="sm" value={String(p.type ?? '')} onChange={(e) => list.setParams({ type: e.target.value })}
              options={[{ value: '', label: t('Semua jenis', 'All types') }, ...(types.data?.items ?? []).map((x) => ({ value: x.type, label: `${x.type} (${x.n})` }))]} />
            <label className="flex items-center gap-1.5 text-xs text-fg-muted">{t('Dari', 'From')}<Input type="date" inputSize="sm" value={String(p.from ?? '')} onChange={(e) => list.setParams({ from: e.target.value })} /></label>
            <label className="flex items-center gap-1.5 text-xs text-fg-muted">{t('Sampai', 'To')}<Input type="date" inputSize="sm" value={String(p.to ?? '')} onChange={(e) => list.setParams({ to: e.target.value })} /></label>
            <ToolbarSpacer />
          </Toolbar>
        }
        empty={{ icon: ListChecks, title: t('Tidak ada tugas', 'No jobs'), description: t('Tugas muncul di sini saat panel mengerjakan sesuatu yang butuh waktu.', 'Jobs show up here when the panel does something that takes a while.') }} />

      <Sheet open={!!row} onOpenChange={(o) => !o && setRow(null)} size="lg" title={d?.title || d?.type || ''} description={d ? `#${d.id} · ${d.type}` : undefined}
        footer={d && (d.can_retry || d.can_cancel) ? <div className="flex flex-wrap justify-end gap-2">
          {d.can_cancel && <Button variant="outline" icon={Ban} onClick={() => doCancel(d)}>{t('Batalkan', 'Cancel')}</Button>}
          {d.can_retry && <Button icon={RotateCw} loading={retry.isPending} onClick={() => retry.mutate(d)}>{t('Coba lagi', 'Retry')}</Button>}
        </div> : undefined}>
        {d && (
          <div className="grid gap-4">
            <Card><CardContent className="grid gap-3">
              <KeyValueList dense items={[
                { label: 'Status', value: <StatusBadge status={d.status} /> },
                { label: t('Kemajuan', 'Progress'), value: `${d.progress}%` },
                { label: t('Akun', 'Account'), value: d.account_username },
                { label: t('Oleh', 'By'), value: d.username ?? t('sistem', 'system') },
                { label: t('Dibuat', 'Created'), value: formatDateTime(d.created_at) },
                { label: t('Selesai', 'Finished'), value: d.finished_at ? formatDateTime(d.finished_at) : null },
                { label: t('Pesan', 'Message'), value: d.message },
              ]} />
              {(d.status === 'running' || d.status === 'queued') && <Progress value={d.progress} />}
            </CardContent></Card>
            {d.error && <Alert tone="danger" title={t('Penyebab gagal', 'Failure reason')}><span className="break-words">{d.error}</span></Alert>}
            <CodeBlock title={t('Log', 'Log')} code={d.log || t('(belum ada log)', '(no log yet)')} wrap maxHeight="280px" />
            {d.payload != null && <CodeBlock title="Payload" code={JSON.stringify(d.payload, null, 2)} maxHeight="200px" />}
            {d.result != null && <CodeBlock title={t('Hasil', 'Result')} code={JSON.stringify(d.result, null, 2)} maxHeight="200px" />}
          </div>
        )}
      </Sheet>
      <JobProgressDialog jobId={watch} onClose={() => setWatch(null)} title={t('Mengulang tugas', 'Retrying job')} onDone={() => void list.refetch()} onFailed={() => void list.refetch()} />
      {prune && <PruneDialog onClose={() => setPrune(false)} />}
    </div>
  );
}

function PruneDialog({ onClose }: { onClose: () => void }) {
  const form = useForm({ days: 30, status: '' }, { validate: (v) => ({ days: range(v.days, 1, 3650) }) });
  const prune = useApiMutation<{ days: number; status: string }, { ok: boolean; deleted: number }>({
    fn: (v) => api(`${URL_}${qs({ olderThanDays: v.days, status: v.status })}`, { method: 'DELETE' }), invalidate: [URL_], errorToast: false,
    success: (r) => ({ id: `Berhasil menghapus ${r.deleted} tugas`, en: `Deleted ${r.deleted} jobs` }),
  });
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} icon={Trash2} danger title={t('Bersihkan tugas lama', 'Clean up old jobs')} submitLabel={t('Hapus', 'Delete')} submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => { await prune.mutateAsync({ days: Number(v.days), status: v.status }); onClose(); })}>
      <div className="grid gap-4">
        <FormField label={t('Lebih lama dari', 'Older than')} error={fe(form.errors.days)}><Input type="number" min={1} max={3650} suffix={t('hari', 'days')} autoFocus {...form.bind('days')} /></FormField>
        <FormField label="Status" hint={t('Hanya tugas yang sudah selesai yang dihapus.', 'Only finished jobs are deleted.')} error={fe(form.errors.status)}>
          <Select {...form.bind('status')} options={[{ value: '', label: t('Selesai, gagal, dan dibatalkan', 'Done, failed and cancelled') }, { value: 'done', label: t('Hanya yang selesai', 'Done only') }, { value: 'failed', label: t('Hanya yang gagal', 'Failed only') }, { value: 'cancelled', label: t('Hanya yang dibatalkan', 'Cancelled only') }]} />
        </FormField>
      </div>
    </FormDialog>
  );
}
