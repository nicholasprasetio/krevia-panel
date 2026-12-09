import { AlertTriangle, CalendarClock, History, Mail, Pencil, Play, Plus, Save, ScrollText, Trash2 } from 'lucide-react';
import { useState } from 'react';
import {
  Alert, Badge, Button, CodeBlock, DataTable, Dialog, FormDialog, FormField, Input, PageHeader, PageLoader, RadioGroup, Section,
  SectionStack, Select, Switch, Tabs, TabsContent, TabsList, TabsTrigger, Textarea, UsageMeter, confirm, type Column,
} from '@/components/ui';
import { formatDateTime, formatRelative } from '@/lib/format';
import { toast } from 'sonner';
import { t, useLocale } from '@/lib/i18n';
import { useAccountId } from '@/lib/modules';
import { useApi, useApiMutation, useListQuery } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { CronBuilder } from '../components/CronBuilder';
import { LogViewer } from '../components/LogViewer';
import { describeCron, isValidSchedule } from '../cron';
import { msgText, type CronJob, type CronPreset, type CronRun } from '../api';

interface CronMeta { presets?: CronPreset[]; limit?: number; used?: number; mailto?: string; effective_mailto?: string }

export default function CronJobs() {
  const accountId = useAccountId();
  const base = `/api/accounts/${accountId}/cron`;
  const list = useListQuery<CronJob>(base, { perPage: 20 });
  const meta = (list.data ?? {}) as CronMeta;
  const [editing, setEditing] = useState<CronJob | 'new' | null>(null);
  const locale = useLocale();
  const [runResult, setRunResult] = useState<{ job: CronJob; run: CronRun | null } | null>(null);
  const [history, setHistory] = useState<CronJob | null>(null);
  const atLimit = !!meta.limit && (meta.used ?? 0) >= meta.limit;

  const toggle = useApiMutation<CronJob>({ method: 'PATCH', url: (j) => `${base}/${j.id}`, body: (j) => ({ enabled: !j.enabled }), invalidate: [base],
    success: (_r, j) => (j.enabled ? { id: 'Berhasil menonaktifkan jadwal', en: 'Schedule turned off' } : { id: 'Berhasil mengaktifkan jadwal', en: 'Schedule turned on' }) });
  const run = useApiMutation<CronJob, CronRun>({ url: (j) => `${base}/${j.id}/run`, invalidate: [base] });
  const del = useApiMutation<CronJob>({ method: 'DELETE', url: (j) => `${base}/${j.id}`, invalidate: [{ url: base, exact: true }, `/api/accounts/${accountId}`, `/api/accounts/${accountId}/devtools`],
    success: { id: 'Berhasil menghapus jadwal', en: 'Schedule deleted' } });

  // The dialog opens right away with a loader: a run can take up to 120 s on the server.
  const runNow = async (job: CronJob) => {
    setRunResult({ job, run: null });
    try {
      const res = await run.mutateAsync(job);
      setRunResult((cur) => (cur?.job.id === job.id ? { job, run: res } : cur));
    } catch {
      setRunResult(null); // the mutation already showed the error toast
    }
  };

  const newButton = <Button icon={Plus} onClick={() => setEditing('new')} disabled={atLimit}>{t('Buat jadwal', 'Create schedule')}</Button>;

  const columns: Column<CronJob>[] = [
    {
      key: 'name', header: t('Tugas', 'Task'), primary: true,
      render: (j) => (
        <div className="min-w-0">
          <div className="font-medium">{j.name || t('Tanpa nama', 'Untitled')}</div>
          <code className="line-clamp-1 break-all font-mono text-xs text-fg-muted" title={j.command}>{j.command}</code>
        </div>
      ),
    },
    {
      key: 'schedule', header: t('Jadwal', 'Schedule'),
      render: (j) => (
        <div className="min-w-0">
          <div className="text-sm">{describeCron(j.schedule) ?? j.schedule}</div>
          <code className="font-mono text-xs text-fg-muted">{j.schedule}</code>
          {(j.warnings ?? []).map((w, i) => (
            <p key={i} className="mt-1 flex items-start gap-1 text-xs whitespace-normal text-warning"><AlertTriangle className="mt-0.5 size-3 shrink-0" aria-hidden /><span className="min-w-0 break-words">{msgText(w, locale)}</span></p>
          ))}
        </div>
      ),
    },
    {
      key: 'last_run_at', header: t('Terakhir jalan', 'Last run'), hideBelowLg: true,
      render: (j) => (j.last_run_at ? (
        <div className="flex flex-wrap items-center gap-2">
          <span title={formatDateTime(j.last_run_at)}>{formatRelative(j.last_run_at)}</span>
          {j.last_exit_code !== null && <Badge size="sm" tone={j.last_exit_code === 0 ? 'success' : 'danger'}>{j.last_exit_code === 0 ? t('Sukses', 'OK') : t(`Gagal (${j.last_exit_code})`, `Failed (${j.last_exit_code})`)}</Badge>}
        </div>
      ) : <span className="text-fg-muted">{t('Belum pernah', 'Never')}</span>),
    },
    {
      key: 'enabled', header: t('Aktif', 'On'), align: 'center', label: t('Aktifkan atau nonaktifkan', 'Turn on or off'),
      render: (j) => <Switch checked={j.enabled} aria-label={t(`Aktif: ${j.name || j.command}`, `Enabled: ${j.name || j.command}`)} onCheckedChange={() => toggle.mutate(j)} disabled={toggle.isPending} />,
    },
  ];

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={CalendarClock}
        title={t('Cron Jobs', 'Cron Jobs')}
        description={t('Jalankan perintah atau skrip otomatis sesuai jadwal, misalnya backup harian atau pembersihan cache.', 'Run commands or scripts automatically on a schedule, such as daily backups or cache cleanup.')}
        actions={newButton}
      />
      {meta.limit !== undefined && <UsageMeter compact label={t('Jadwal cron', 'Cron jobs')} value={meta.used ?? 0} limit={meta.limit} unit="count" />}
      {atLimit && <Alert tone="warning" title={t('Batas jadwal paket Anda sudah tercapai', 'Your package limit for schedules is reached')}>{t('Hapus jadwal yang tidak dipakai atau naikkan paket untuk menambah.', 'Delete unused schedules or upgrade your package to add more.')}</Alert>}

      <Tabs defaultValue="jobs">
        <TabsList>
          <TabsTrigger value="jobs" count={meta.used}>{t('Jadwal', 'Schedules')}</TabsTrigger>
          <TabsTrigger value="email">{t('Email hasil', 'Result email')}</TabsTrigger>
          <TabsTrigger value="crontab">Crontab</TabsTrigger>
        </TabsList>
        <TabsContent value="jobs">
          <DataTable
            list={list}
            columns={columns}
            searchable
            searchPlaceholder={t('Cari nama atau perintah…', 'Search name or command…')}
            toolbar={(
              <Select
                className="w-40"
                aria-label={t('Filter status', 'Filter by status')}
                value={String(list.params.status ?? '')}
                onChange={(e) => list.setParams({ status: e.target.value })}
                placeholder={t('Semua status', 'All statuses')}
                options={[{ value: 'enabled', label: t('Aktif', 'Enabled') }, { value: 'disabled', label: t('Nonaktif', 'Disabled') }]}
              />
            )}
            rowActions={(j) => [
              { label: t('Jalankan sekarang', 'Run now'), icon: Play, onSelect: () => void runNow(j) },
              { label: t('Riwayat & log', 'History & log'), icon: History, onSelect: () => setHistory(j) },
              { label: t('Ubah', 'Edit'), icon: Pencil, onSelect: () => setEditing(j) },
              {
                label: t('Hapus', 'Delete'), icon: Trash2, danger: true, separator: true,
                onSelect: () => void confirm({
                  title: t(`Hapus jadwal "${j.name || j.command}"?`, `Delete schedule "${j.name || j.command}"?`),
                  description: t('Tugas ini tidak akan berjalan lagi. Skrip atau file yang dipanggilnya tidak ikut terhapus.', 'This task will stop running. Scripts or files it calls are not deleted.'),
                  danger: true, confirmLabel: t('Hapus', 'Delete'), onConfirm: () => del.mutateAsync(j),
                }),
              },
            ]}
            empty={{
              icon: CalendarClock,
              title: t('Belum ada jadwal', 'No schedules yet'),
              description: t('Cron menjalankan tugas berulang tanpa Anda sentuh: backup, kirim laporan, bersihkan cache, sinkron data.', 'Cron runs recurring tasks hands-free: backups, reports, cache cleanup, data sync.'),
              action: newButton,
            }}
          />
        </TabsContent>
        <TabsContent value="email">
          <MailtoSection base={base} meta={meta} />
        </TabsContent>
        <TabsContent value="crontab">
          <CrontabView base={base} />
        </TabsContent>
      </Tabs>

      {editing && <CronFormDialog key={editing === 'new' ? 'new' : editing.id} job={editing === 'new' ? null : editing} base={base} presets={meta.presets} onClose={() => setEditing(null)} accountId={accountId} />}
      <RunResultDialog result={runResult} onClose={() => setRunResult(null)} />
      {history && <HistoryDialog job={history} base={base} onClose={() => setHistory(null)} onRun={() => { const j = history; setHistory(null); void runNow(j); }} />}
    </div>
  );
}

function CronFormDialog({ job, base, presets, onClose, accountId }: { job: CronJob | null; base: string; presets?: CronPreset[]; onClose: () => void; accountId: number }) {
  const locale = useLocale();
  const form = useForm({
    name: job?.name ?? '',
    schedule: job?.schedule ?? '0 2 * * *',
    command: job?.command ?? '',
    output: (job?.output ?? 'mail') as CronJob['output'],
    enabled: job?.enabled ?? true,
  }, {
    validate: (v) => ({
      command: !v.command.trim() && { id: 'Perintah wajib diisi', en: 'Command is required' },
      schedule: !isValidSchedule(v.schedule) && { id: 'Jadwal belum valid. Periksa kelima kolomnya.', en: 'The schedule is not valid. Check all five fields.' },
    }),
  });
  const save = useApiMutation<typeof form.values, CronJob>({
    method: job ? 'PATCH' : 'POST',
    url: job ? `${base}/${job.id}` : base,
    invalidate: [base, `/api/accounts/${accountId}`, `/api/accounts/${accountId}/devtools`],
    errorToast: false,
    success: job ? { id: 'Berhasil menyimpan jadwal', en: 'Schedule saved' } : { id: 'Berhasil membuat jadwal', en: 'Schedule created' },
  });
  return (
    <FormDialog
      open
      onOpenChange={(v) => !v && onClose()}
      icon={CalendarClock}
      size="xl"
      title={job ? t('Ubah jadwal', 'Edit schedule') : t('Buat jadwal', 'Create schedule')}
      submitLabel={job ? t('Simpan', 'Save') : t('Buat jadwal', 'Create schedule')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        const res = await save.mutateAsync({ ...v, command: v.command.trim() });
        onClose();
        for (const w of res.warnings ?? []) toast.warning(msgText(w, locale));
      })}
    >
      <div className="grid gap-5">
        <FormField label={t('Nama', 'Name')} optional hint={t('Hanya untuk Anda, supaya mudah dikenali.', 'Only for you, to recognise it easily.')} error={form.errors.name}>
          <Input autoFocus placeholder={t('Backup harian', 'Daily backup')} {...form.bind('name')} />
        </FormField>
        <CronBuilder value={form.values.schedule} onChange={(v) => form.setValue('schedule', v)} presets={presets} error={form.errors.schedule} />
        <FormField
          label={t('Perintah', 'Command')}
          required
          hint={t('Satu baris. Pakai path lengkap, contoh: /usr/bin/php /home/akun/public_html/cron.php', 'One line. Use full paths, e.g. /usr/bin/php /home/account/public_html/cron.php')}
          error={form.errors.command}
        >
          <Textarea mono rows={3} spellCheck={false} {...form.bind('command')} />
        </FormField>
        <FormField label={t('Hasil perintah', 'Command output')} htmlFor="cron-output">
          <RadioGroup
            id="cron-output"
            value={form.values.output}
            onValueChange={(v) => form.setValue('output', v as CronJob['output'])}
            variant="cards"
            columns={3}
            options={[
              { value: 'mail', label: t('Kirim ke email', 'Email me'), description: t('Hasil dikirim bila ada keluaran', 'Sent when there is output') },
              { value: 'log', label: t('Simpan ke log', 'Save to log'), description: t('Dapat dibaca di panel', 'Readable in the panel') },
              { value: 'discard', label: t('Abaikan', 'Discard'), description: t('Tidak disimpan', 'Not stored') },
            ]}
          />
        </FormField>
        <Switch {...form.bindCheck('enabled')} label={t('Aktifkan jadwal ini', 'Turn this schedule on')} />
      </div>
    </FormDialog>
  );
}

function RunResultDialog({ result, onClose }: { result: { job: CronJob; run: CronRun | null } | null; onClose: () => void }) {
  const r = result?.run;
  return (
    <Dialog
      open={!!result}
      onOpenChange={(v) => !v && onClose()}
      size="lg"
      icon={Play}
      title={t('Hasil menjalankan tugas', 'Run result')}
      description={result?.job.name || result?.job.command}
      footer={<Button onClick={onClose}>{t('Tutup', 'Close')}</Button>}
    >
      {result && !r && <PageLoader />}
      {r && (
        <div className="grid gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={r.success ? 'success' : 'danger'} dot>{r.success ? t('Berhasil', 'Succeeded') : t(`Gagal (kode ${r.exit_code ?? '?'})`, `Failed (code ${r.exit_code ?? '?'})`)}</Badge>
            <span className="text-sm text-fg-muted">{t(`Selesai dalam ${r.duration_ms} ms`, `Finished in ${r.duration_ms} ms`)}</span>
          </div>
          <LogViewer lines={r.output ? r.output.split('\n') : []} empty={t('Perintah tidak menghasilkan keluaran.', 'The command produced no output.')} height="240px" />
        </div>
      )}
    </Dialog>
  );
}

function HistoryDialog({ job, base, onClose, onRun }: { job: CronJob; base: string; onClose: () => void; onRun: () => void }) {
  const runs = useApi<{ items: CronRun[] }>(`${base}/${job.id}/runs`, { staleTime: 0 });
  const log = useApi<{ available: boolean; path: string | null; lines: string[] }>(job.output === 'log' ? `${base}/${job.id}/log` : null, { params: { lines: 200 }, staleTime: 0 });
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()} size="xl" icon={History} title={t('Riwayat & log', 'History & log')} description={job.name || job.command}
      footer={<><Button variant="outline" icon={Play} onClick={onRun}>{t('Jalankan sekarang', 'Run now')}</Button><Button onClick={onClose}>{t('Tutup', 'Close')}</Button></>}>
      <Tabs defaultValue="runs">
        <TabsList>
          <TabsTrigger value="runs">{t('Dijalankan manual', 'Manual runs')}</TabsTrigger>
          {job.output === 'log' && <TabsTrigger value="log" icon={ScrollText}>{t('File log', 'Log file')}</TabsTrigger>}
        </TabsList>
        <TabsContent value="runs">
          {runs.isLoading ? <PageLoader /> : (runs.data?.items ?? []).length === 0 ? (
            <p className="text-sm text-fg-muted">{t('Belum ada eksekusi manual. Pilih "Jalankan sekarang" untuk mencoba.', 'No manual runs yet. Choose "Run now" to try it.')}</p>
          ) : (
            <ul className="grid gap-3">
              {runs.data!.items.map((r) => (
                <li key={r.id} className="rounded-lg border border-line p-3">
                  <div className="mb-2 flex flex-wrap items-center gap-2 text-sm">
                    <Badge size="sm" tone={r.success ? 'success' : 'danger'}>{r.success ? t('Berhasil', 'Succeeded') : t(`Gagal (${r.exit_code ?? '?'})`, `Failed (${r.exit_code ?? '?'})`)}</Badge>
                    <span className="text-fg-muted">{formatDateTime(r.started_at)} · {r.duration_ms} ms</span>
                  </div>
                  <LogViewer lines={r.output ? r.output.split('\n') : []} empty={t('Tanpa keluaran.', 'No output.')} height="96px" />
                </li>
              ))}
            </ul>
          )}
        </TabsContent>
        {job.output === 'log' && (
          <TabsContent value="log">
            {log.isLoading ? <PageLoader /> : log.data?.available ? <LogViewer lines={log.data.lines} height="320px" /> : (
              <p className="text-sm text-fg-muted">{t('File log belum ada. Log dibuat setelah jadwal berjalan pertama kali.', 'The log file does not exist yet. It is created after the first scheduled run.')}</p>
            )}
            {log.data?.path && <p className="mt-2 font-mono text-xs text-fg-muted">~/{log.data.path}</p>}
          </TabsContent>
        )}
      </Tabs>
    </Dialog>
  );
}

function MailtoSection({ base, meta }: { base: string; meta: CronMeta }) {
  const form = useForm({ mailto: meta.mailto ?? '' });
  const save = useApiMutation<{ mailto: string }>({ method: 'PUT', url: `${base}/settings`, invalidate: [base], errorToast: false, success: { id: 'Berhasil menyimpan alamat email', en: 'Email address saved' } });
  return (
    <SectionStack>
      <Section
        title={t('Email hasil cron', 'Cron result email')}
        description={t('Jadwal yang memilih "Kirim ke email" mengirim keluarannya ke alamat ini.', 'Schedules set to "Email me" send their output to this address.')}
        footer={<Button icon={Save} loading={form.submitting} disabled={!form.dirty} onClick={form.handleSubmit(async (v) => { await save.mutateAsync(v); form.reset(v); })}>{t('Simpan', 'Save')}</Button>}
      >
        <div className="grid max-w-xl gap-3">
          <FormField label={t('Alamat email tujuan', 'Destination email')} hint={t('Kosongkan untuk memakai email pemilik akun.', "Leave empty to use the account owner's email.")} error={form.errors.mailto}>
            <Input type="email" icon={Mail} placeholder={meta.effective_mailto ?? 'nama@contoh.id'} {...form.bind('mailto')} />
          </FormField>
          {meta.effective_mailto && <p className="text-sm text-fg-muted">{t('Saat ini dikirim ke', 'Currently sent to')} <strong className="text-fg">{meta.effective_mailto}</strong></p>}
        </div>
      </Section>
    </SectionStack>
  );
}

function CrontabView({ base }: { base: string }) {
  const { data, isLoading } = useApi<{ content: string; foreign: number }>(`${base}/crontab`, { staleTime: 0 });
  if (isLoading) return <PageLoader />;
  return (
    <div className="grid gap-4">
      <Alert tone="info" title={t('Hanya untuk dibaca', 'Read only')}>
        {t('Ini isi crontab akun Anda yang sebenarnya. Panel hanya mengubah baris yang ia tandai (#KP); baris buatan Anda sendiri dibiarkan apa adanya.', 'This is the real crontab of your account. The panel only edits the lines it marks (#KP); lines you wrote yourself are left untouched.')}
        {!!data?.foreign && ` ${t(`Ada ${data.foreign} baris di luar panel.`, `${data.foreign} line(s) are outside the panel.`)}`}
      </Alert>
      <CodeBlock code={data?.content || t('# crontab masih kosong', '# crontab is empty')} title="crontab" maxHeight="360px" />
    </div>
  );
}
