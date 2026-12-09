import { Download, ExternalLink, Eye, Package, Pencil, Play, RefreshCw, RotateCw, Save, Square, TerminalSquare, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import {
  Alert, Button, Card, CardContent, CardHeader, ErrorState, FormField, Input, JobProgressDialog, KeyValueList, PageHeader, PageLoader,
  Section, SectionStack, Select, StatusBadge, Switch, Tabs, TabsContent, TabsList, TabsTrigger,
} from '@/components/ui';
import { formatDateTime } from '@/lib/format';
import { t, useLocale } from '@/lib/i18n';
import { api, errorMessage } from '@/lib/api';
import { hostingPath, useAccountId } from '@/lib/modules';
import { invalidate, useApi, useApiMutation } from '@/lib/query';
import { toast } from 'sonner';
import { AppFormDialog } from '../components/AppFormDialog';
import { DeleteDialog } from '../components/DeleteDialog';
import { EnvEditor } from '../components/EnvEditor';
import { LogViewer } from '../components/LogViewer';
import { DEFAULT_STARTUP, MASK, RUNTIME_LABEL, modeLabel, msgText, type AppItem, type EnvItem } from '../api';

export default function NodeAppDetail() {
  const accountId = useAccountId();
  const { appId } = useParams();
  const navigate = useNavigate();
  const locale = useLocale();
  const [params, setParams] = useSearchParams();
  const base = `/api/accounts/${accountId}/apps`;
  const url = `${base}/${appId}`;
  const { data: app, isLoading, error, refetch } = useApi<AppItem>(url, { refetchInterval: 10_000 });
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [jobId, setJobId] = useState<number | null>(null);
  const [jobTitle, setJobTitle] = useState('');
  const tab = params.get('tab') ?? 'overview';

  const control = useApiMutation<'start' | 'stop' | 'restart', AppItem>({
    url: (a) => `${url}/${a}`,
    invalidate: [url, { url: base, exact: true }],
    success: (_r, a) => ({ start: { id: 'Berhasil menjalankan aplikasi', en: 'Application started' }, stop: { id: 'Berhasil menghentikan aplikasi', en: 'Application stopped' }, restart: { id: 'Berhasil memulai ulang aplikasi', en: 'Application restarted' } })[a],
  });
  const patch = useApiMutation<Record<string, unknown>, AppItem>({ method: 'PATCH', url, invalidate: [url, { url: base, exact: true }], success: { id: 'Berhasil menyimpan perubahan', en: 'Changes saved' } });
  const install = useApiMutation<void, { job: { id: number } }>({ url: `${url}/install`, onSuccess: (r) => { setJobTitle(t('Memasang dependensi', 'Installing dependencies')); setJobId(r.job.id); } });
  const runScript = useApiMutation<{ script: string }, { job: { id: number } }>({ url: `${url}/run-script`, onSuccess: (r, v) => { setJobTitle(t(`Menjalankan npm run ${v.script}`, `Running npm run ${v.script}`)); setJobId(r.job.id); } });
  const del = useApiMutation<boolean>({
    method: 'DELETE',
    url: (files) => `${url}${files ? '?delete_files=1' : ''}`,
    invalidate: [{ url: base, exact: true }, { url: `/api/accounts/${accountId}`, exact: true }, `/api/accounts/${accountId}/devtools`],
    success: { id: 'Berhasil menghapus aplikasi', en: 'Application deleted' },
    onSuccess: () => void navigate(hostingPath(accountId, 'nodeapps')),
  });

  if (isLoading) return <PageLoader />;
  if (error || !app) return <ErrorState error={error} onRetry={refetch} backTo={hostingPath(accountId, 'nodeapps')} />;
  const running = app.status === 'running';
  const addr = `${app.domain ?? '—'}${app.url_path === '/' ? '' : app.url_path}`;

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
      <PageHeader
        icon={Package}
        back={{ to: hostingPath(accountId, 'nodeapps'), label: t('Semua aplikasi', 'All applications') }}
        title={app.name}
        badge={<StatusBadge status={app.status} />}
        description={`${RUNTIME_LABEL[app.runtime] ?? app.runtime} ${app.runtime_version} · ${addr}`}
        actions={(
          <div className="flex flex-wrap gap-2">
            {running && app.url && <Button variant="outline" icon={ExternalLink} href={app.url}>{t('Buka', 'Open')}</Button>}
            <Button variant="outline" icon={Pencil} onClick={() => setEditing(true)}>{t('Ubah', 'Edit')}</Button>
            {running && <Button variant="outline" icon={Square} loading={control.isPending && control.variables === 'stop'} onClick={() => control.mutate('stop')}>{t('Hentikan', 'Stop')}</Button>}
            {running
              ? <Button icon={RotateCw} loading={control.isPending && control.variables === 'restart'} onClick={() => control.mutate('restart')}>{t('Mulai ulang', 'Restart')}</Button>
              : <Button icon={Play} loading={control.isPending && control.variables === 'start'} onClick={() => control.mutate('start')}>{t('Mulai', 'Start')}</Button>}
          </div>
        )}
      />
      {app.status === 'failed' && <Alert tone="danger" title={t('Aplikasi berhenti karena error', 'The app stopped because of an error')}>{t('Buka tab Log untuk melihat penyebabnya, perbaiki, lalu mulai lagi.', 'Open the Logs tab to see the cause, fix it, then start again.')}</Alert>}
      {(app.warnings ?? []).map((w, i) => <Alert key={i} tone="warning">{msgText(w, locale)}</Alert>)}

      <Tabs value={tab} onValueChange={(v) => setParams(v === 'overview' ? {} : { tab: v }, { replace: true })}>
        <TabsList>
          <TabsTrigger value="overview">{t('Ringkasan', 'Overview')}</TabsTrigger>
          <TabsTrigger value="logs">{t('Log', 'Logs')}</TabsTrigger>
          <TabsTrigger value="env" count={app.env.length}>{t('Variabel', 'Variables')}</TabsTrigger>
          <TabsTrigger value="settings">{t('Pengaturan', 'Settings')}</TabsTrigger>
        </TabsList>

        <TabsContent value="overview">
          <div className="grid gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader title={t('Detail aplikasi', 'Application details')} />
              <CardContent>
                <KeyValueList dense items={[
                  { label: t('Alamat', 'Address'), value: app.url ? <a className="break-all text-primary-text hover:underline" href={app.url} target="_blank" rel="noreferrer">{app.url}</a> : addr, copy: app.url ?? undefined },
                  { label: t('Jenis', 'Type'), value: `${RUNTIME_LABEL[app.runtime] ?? app.runtime} ${app.runtime_version}` },
                  { label: t('Folder', 'Folder'), value: `~/${app.app_root}`, mono: true, copy: app.app_root },
                  { label: t('File awal', 'Startup file'), value: app.startup_file || DEFAULT_STARTUP[app.runtime], mono: true, hidden: !!app.start_command },
                  { label: t('Perintah mulai', 'Start command'), value: app.start_command, mono: true, hidden: !app.start_command },
                  { label: t('Mode', 'Mode'), value: modeLabel(app.mode) },
                  { label: t('Port internal', 'Internal port'), value: String(app.port), mono: true, hint: t('Aplikasi Anda harus mendengarkan port dari variabel PORT.', 'Your app must listen on the port from the PORT variable.') },
                  { label: t('Dijalankan otomatis', 'Auto start'), value: app.autostart ? t('Ya', 'Yes') : t('Tidak', 'No') },
                  { label: t('Terakhir dijalankan', 'Last started'), value: app.last_started_at ? formatDateTime(app.last_started_at) : null },
                  { label: t('Dependensi terakhir dipasang', 'Dependencies last installed'), value: app.last_install_at ? formatDateTime(app.last_install_at) : null },
                ]} />
              </CardContent>
            </Card>
            <div className="grid content-start gap-6">
              <Card>
                <CardHeader title={t('Dependensi', 'Dependencies')} description={app.runtime === 'node' ? t('Menjalankan npm install di folder aplikasi.', 'Runs npm install in the app folder.') : app.runtime === 'python' ? t('Membuat venv dan menjalankan pip install -r requirements.txt.', 'Creates a venv and runs pip install -r requirements.txt.') : t('Menjalankan bundle install.', 'Runs bundle install.')} />
                <CardContent>
                  <Button variant="outline" icon={Download} loading={install.isPending} onClick={() => install.mutate()}>{app.runtime === 'node' ? t('Pasang dependensi (npm)', 'Install dependencies (npm)') : app.runtime === 'python' ? t('Pasang dependensi (pip)', 'Install dependencies (pip)') : t('Pasang dependensi (bundle)', 'Install dependencies (bundle)')}</Button>
                </CardContent>
              </Card>
              {app.runtime === 'node' && <RunScriptCard onRun={(script) => runScript.mutate({ script })} busy={runScript.isPending} />}
              <Card>
                <CardHeader title={t('Perlu akses baris perintah?', 'Need the command line?')} description={t('Buka terminal untuk mengecek file atau menjalankan perintah manual.', 'Open the terminal to check files or run commands manually.')} />
                <CardContent><Button variant="outline" icon={TerminalSquare} to={hostingPath(accountId, 'terminal')}>{t('Buka terminal', 'Open terminal')}</Button></CardContent>
              </Card>
            </div>
          </div>
        </TabsContent>

        <TabsContent value="logs"><AppLogs url={url} running={running} /></TabsContent>

        <TabsContent value="env"><AppEnv app={app} url={url} onSave={(env, restart) => patch.mutateAsync({ env, restart })} /></TabsContent>

        <TabsContent value="settings">
          <SectionStack>
            <Section title={t('Perilaku', 'Behaviour')} description={t('Atur apakah aplikasi aktif dan menyala sendiri.', 'Control whether the app is active and starts by itself.')}>
              <div className="grid gap-4">
                <Switch checked={app.enabled} onCheckedChange={(v) => patch.mutate({ enabled: v })} label={t('Aplikasi aktif', 'Application enabled')} description={t('Dinonaktifkan = berhenti dan tidak lagi melayani domain.', 'Disabled = stopped and no longer serving the domain.')} />
                <Switch checked={app.autostart} onCheckedChange={(v) => patch.mutate({ autostart: v })} label={t('Jalan otomatis saat server menyala', 'Start automatically at boot')} />
              </div>
            </Section>
            <Section title={t('Pengaturan lanjutan', 'Advanced settings')} description={t('Ganti domain, alamat, folder, versi, atau perintah mulai.', 'Change the domain, address, folder, version or start command.')}>
              <Button variant="outline" icon={Pencil} onClick={() => setEditing(true)}>{t('Ubah pengaturan', 'Edit settings')}</Button>
            </Section>
            <Section title={t('Hapus aplikasi', 'Delete application')} description={t('Aplikasi dihentikan dan dilepas dari domain. Folder file bisa ikut dihapus.', 'The app is stopped and detached from its domain. Its files can be deleted too.')}>
              <Button variant="danger-outline" icon={Trash2} onClick={() => setDeleting(true)}>{t('Hapus aplikasi', 'Delete application')}</Button>
            </Section>
          </SectionStack>
        </TabsContent>
      </Tabs>

      {editing && <AppFormDialog accountId={accountId} app={app} onClose={() => setEditing(false)} />}
      {deleting && (
        <DeleteDialog
          open
          onOpenChange={(v) => !v && setDeleting(false)}
          title={t(`Hapus aplikasi ${app.name}?`, `Delete application ${app.name}?`)}
          description={t('Ini tidak bisa dibatalkan.', 'This cannot be undone.')}
          confirmText={app.name}
          filesLabel={t('Hapus juga folder aplikasi dan venv Python (semua file di dalamnya)', 'Also delete the app folder and Python venv (all files inside)')}
          onConfirm={(files) => del.mutateAsync(files)}
        />
      )}
      <JobProgressDialog
        jobId={jobId}
        onClose={() => setJobId(null)}
        title={jobTitle}
        successMessage={t('Selesai', 'Finished')}
        onDone={() => void invalidate(url)}
      />
    </div>
  );
}

function RunScriptCard({ onRun, busy }: { onRun: (script: string) => void; busy: boolean }) {
  const [script, setScript] = useState('build');
  const ok = /^[A-Za-z0-9:_.][A-Za-z0-9:_.-]{0,63}$/.test(script);
  return (
    <Card>
      <CardHeader title={t('Jalankan skrip npm', 'Run an npm script')} description={t('Contoh: build, migrate, seed. Skrip yang tidak ada dilewati.', 'Examples: build, migrate, seed. Missing scripts are skipped.')} />
      <CardContent>
        <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (ok) onRun(script); }}>
          <div className="min-w-40 flex-1">
            <FormField label={t('Nama skrip', 'Script name')} error={script && !ok ? t('Hanya huruf, angka, : _ . -', 'Letters, digits, : _ . - only') : undefined}>
              <Input mono prefix="npm run" value={script} onChange={(e) => setScript(e.target.value)} />
            </FormField>
          </div>
          <Button type="submit" variant="outline" icon={Play} loading={busy} disabled={!ok}>{t('Jalankan', 'Run')}</Button>
        </form>
      </CardContent>
    </Card>
  );
}

function AppLogs({ url, running }: { url: string; running: boolean }) {
  const [lines, setLines] = useState(200);
  const [auto, setAuto] = useState(running);
  const logs = useApi<{ source: string; lines: string[] }>(`${url}/logs`, { params: { lines }, staleTime: 0, refetchInterval: auto ? 5000 : undefined });
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <div className="w-40">
          <Select aria-label={t('Jumlah baris', 'Number of lines')} value={String(lines)} onChange={(e) => setLines(Number(e.target.value))}
            options={[100, 200, 500, 1000].map((n) => ({ value: String(n), label: t(`${n} baris`, `${n} lines`) }))} />
        </div>
        <Button variant="outline" size="sm" icon={RefreshCw} loading={logs.isFetching} onClick={() => void logs.refetch()}>{t('Muat ulang', 'Refresh')}</Button>
        <Switch checked={auto} onCheckedChange={setAuto} label={t('Perbarui otomatis', 'Auto refresh')} />
        {logs.data?.source && <span className="text-xs text-fg-muted">{logs.data.source === 'journal' ? t('Sumber: journald', 'Source: journald') : t('Sumber: file log', 'Source: log file')}</span>}
      </div>
      {logs.isLoading ? <PageLoader /> : <LogViewer lines={logs.data?.lines ?? []} empty={t('Belum ada log. Jalankan aplikasi untuk melihat keluarannya.', 'No logs yet. Start the app to see its output.')} height="420px" />}
    </div>
  );
}

function AppEnv({ app, url, onSave }: { app: AppItem; url: string; onSave: (env: EnvItem[], restart: boolean) => Promise<unknown> }) {
  const initial = JSON.stringify(app.env);
  const [env, setEnv] = useState<EnvItem[]>(app.env);
  const [restart, setRestart] = useState(true);
  const [saving, setSaving] = useState(false);
  const [revealing, setRevealing] = useState(false);
  useEffect(() => setEnv(JSON.parse(initial)), [initial]);
  const dirty = JSON.stringify(env) !== initial;
  const running = app.status === 'running';
  const reveal = async () => {
    setRevealing(true);
    try {
      const r = await api<{ items: EnvItem[] }>(`${url}/env`);
      setEnv(r.items);
      toast.success(t('Nilai asli ditampilkan. Aksi ini tercatat di log audit.', 'Real values shown. This action is recorded in the audit log.'));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setRevealing(false);
    }
  };
  const save = async () => {
    setSaving(true);
    try {
      await onSave(env.filter((e) => e.key.trim()), running && restart);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Card>
      <CardHeader
        title={t('Variabel lingkungan', 'Environment variables')}
        description={t('Dibaca aplikasi saat dijalankan. PORT dan HOST diatur otomatis oleh panel.', 'Read by the app when it starts. PORT and HOST are set automatically by the panel.')}
        actions={env.some((e) => e.secret && e.value === MASK) ? <Button variant="outline" size="sm" icon={Eye} loading={revealing} onClick={() => void reveal()}>{t('Tampilkan nilai rahasia', 'Reveal secret values')}</Button> : undefined}
      />
      <CardContent className="grid gap-4">
        <EnvEditor value={env} onChange={setEnv} />
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
          {running ? <Switch checked={restart} onCheckedChange={setRestart} label={t('Mulai ulang aplikasi setelah disimpan', 'Restart the app after saving')} /> : <span className="text-sm text-fg-muted">{t('Berlaku saat aplikasi dijalankan.', 'Applies when the app is started.')}</span>}
          <div className="flex gap-2">
            <Button variant="ghost" disabled={!dirty} onClick={() => setEnv(JSON.parse(initial))}>{t('Batalkan', 'Discard')}</Button>
            <Button icon={Save} loading={saving} disabled={!dirty} onClick={() => void save()}>{t('Simpan variabel', 'Save variables')}</Button>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
