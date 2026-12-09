import { AlertTriangle, ArrowDownToLine, FolderGit2, GitBranch, GitCommit as CommitIcon, Pencil, Rocket, Trash2, Webhook } from 'lucide-react';
import { useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import {
  Alert, Badge, Button, Card, CardContent, CardHeader, CodeBlock, DataTable, Dialog, ErrorState, FormDialog, FormField, Input, JobProgressDialog, KeyValueList, PageHeader,
  PageLoader, ReadonlyField, Section, SectionStack, Select, StatusBadge, Switch, Tabs, TabsContent, TabsList, TabsTrigger, type Column,
} from '@/components/ui';
import { formatDateTime, formatRelative } from '@/lib/format';
import { t, tm, useLocale } from '@/lib/i18n';
import { hostingPath, useAccountId } from '@/lib/modules';
import { invalidate, useApi, useApiMutation, useListQuery } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { DeleteDialog } from '../components/DeleteDialog';
import { LogViewer } from '../components/LogViewer';
import { msgText, type Deployment, type GitCommit, type GitKey, type GitRepoDetail } from '../api';

export default function GitRepoDetailPage() {
  const accountId = useAccountId();
  const { repoId } = useParams();
  const navigate = useNavigate();
  const locale = useLocale();
  const [params, setParams] = useSearchParams();
  const base = `/api/accounts/${accountId}/git`;
  const url = `${base}/repos/${repoId}`;
  const { data: repo, isLoading, error, refetch } = useApi<GitRepoDetail>(url, { refetchInterval: 5000 });
  const [job, setJob] = useState<{ id: number; title: string } | null>(null);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const tab = params.get('tab') ?? 'overview';

  const act = useApiMutation<{ action: 'pull' | 'deploy'; body?: object }, { job: { id: number } }>({
    url: (v) => `${url}/${v.action}`,
    body: (v) => v.body ?? {},
    onSuccess: (r, v) => setJob({ id: r.job.id, title: v.action === 'pull' ? t('Menarik pembaruan', 'Pulling updates') : t('Menjalankan deploy', 'Running deploy') }),
  });
  const del = useApiMutation<boolean>({
    method: 'DELETE',
    url: (files) => `${url}${files ? '?delete_files=1' : ''}`,
    invalidate: [{ url: `${base}/repos`, exact: true }, `/api/accounts/${accountId}/devtools`],
    success: { id: 'Berhasil menghapus repositori', en: 'Repository deleted' },
    onSuccess: () => void navigate(hostingPath(accountId, 'git')),
  });

  if (isLoading) return <PageLoader />;
  if (error || !repo) return <ErrorState error={error} onRetry={refetch} backTo={hostingPath(accountId, 'git')} />;
  const ready = repo.status === 'ready';
  const dirtyCount = Array.isArray(repo.dirty_files) ? repo.dirty_files.length : Number(repo.dirty_files ?? 0);

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
      <PageHeader
        icon={FolderGit2}
        back={{ to: hostingPath(accountId, 'git'), label: t('Semua repositori', 'All repositories') }}
        title={repo.name}
        badge={<StatusBadge status={ready ? 'active' : repo.status === 'cloning' ? 'running' : 'error'} label={ready ? t('Siap', 'Ready') : repo.status === 'cloning' ? t('Menyalin…', 'Cloning…') : t('Bermasalah', 'Problem')} />}
        description={<span className="break-all">{repo.remote_url ?? t('Repositori di server (tanpa remote)', 'Server-side repository (no remote)')}</span>}
        actions={(
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" icon={Pencil} onClick={() => setEditing(true)}>{t('Ubah', 'Edit')}</Button>
            {repo.remote_url && <Button variant="outline" icon={ArrowDownToLine} disabled={!ready} loading={act.isPending && act.variables?.action === 'pull'} onClick={() => act.mutate({ action: 'pull' })}>{t('Tarik pembaruan', 'Pull updates')}</Button>}
            <Button icon={Rocket} disabled={!ready || repo.deploying} loading={act.isPending && act.variables?.action === 'deploy'} onClick={() => act.mutate({ action: 'deploy', body: repo.remote_url ? { pull: true } : {} })}>{t('Deploy', 'Deploy')}</Button>
          </div>
        )}
      />
      {repo.status === 'error' && <Alert tone="danger" title={t('Repositori bermasalah', 'Repository problem')}>{repo.error ? tm(repo.error as never) : t('Coba hapus lalu tambahkan lagi.', 'Try deleting and adding it again.')}</Alert>}
      {repo.missing && <Alert tone="danger" title={t('Folder repositori tidak ditemukan', 'Repository folder not found')}>{t('Folder di server sudah terhapus. Hapus repositori ini dari panel lalu tambahkan lagi.', 'The folder on the server is gone. Remove this repository from the panel and add it again.')}</Alert>}
      {dirtyCount > 0 && (
        <Alert tone="warning" icon={AlertTriangle} title={t(`Ada ${dirtyCount} file yang belum di-commit`, `${dirtyCount} file(s) have uncommitted changes`)}>
          {t('Deploy dan pull ditolak selama ada perubahan yang belum di-commit. Commit atau buang perubahan lewat terminal.', 'Deploy and pull are refused while there are uncommitted changes. Commit or discard them from the terminal.')}
          {Array.isArray(repo.dirty_files) && <code className="mt-1 block break-all font-mono text-xs">{repo.dirty_files.slice(0, 5).join(', ')}{repo.dirty_files.length > 5 ? ' …' : ''}</code>}
        </Alert>
      )}

      <Tabs value={tab} onValueChange={(v) => setParams(v === 'overview' ? {} : { tab: v }, { replace: true })}>
        <TabsList>
          <TabsTrigger value="overview">{t('Ringkasan', 'Overview')}</TabsTrigger>
          <TabsTrigger value="deploys">{t('Deploy', 'Deployments')}</TabsTrigger>
          <TabsTrigger value="commits">{t('Commit', 'Commits')}</TabsTrigger>
          <TabsTrigger value="hook">{t('Push-to-deploy', 'Push-to-deploy')}</TabsTrigger>
          <TabsTrigger value="settings">{t('Pengaturan', 'Settings')}</TabsTrigger>
        </TabsList>

        <TabsContent value="overview">
          <div className="grid gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader title={t('Detail repositori', 'Repository details')} />
              <CardContent>
                <KeyValueList dense items={[
                  { label: t('Folder', 'Folder'), value: `~/${repo.path}`, mono: true, copy: repo.path },
                  { label: t('Remote', 'Remote'), value: repo.remote_url, mono: true, copy: repo.remote_url ?? undefined },
                  { label: t('Alamat push', 'Push address'), value: repo.push_url, mono: true, copy: repo.push_url ?? undefined, hidden: !repo.push_url, hint: t('Pakai ini sebagai remote di komputer Anda: git remote add krevia <alamat>', 'Use this as a remote on your computer: git remote add krevia <address>') },
                  { label: t('Cabang aktif', 'Current branch'), value: <Badge size="sm" icon={GitBranch}>{repo.current_branch ?? repo.branch}</Badge> },
                  { label: t('Kunci SSH', 'SSH key'), value: repo.key_name },
                  { label: t('Commit terakhir', 'Latest commit'), value: repo.head_short ? <span><code className="font-mono text-xs">{repo.head_short}</code> {repo.head_subject}</span> : null },
                  { label: t('Push-to-deploy', 'Push-to-deploy'), value: repo.hook?.enabled || repo.auto_deploy ? t('Aktif', 'On') : t('Mati', 'Off') },
                  { label: t('Deploy terakhir', 'Last deploy'), value: repo.last_deploy_at ? `${formatDateTime(repo.last_deploy_at)} (${repo.last_deploy_status === 'success' ? t('berhasil', 'succeeded') : repo.last_deploy_status === 'failed' ? t('gagal', 'failed') : repo.last_deploy_status})` : null },
                ]} />
              </CardContent>
            </Card>
            <Card>
              <CardHeader title={t('Apa yang dijalankan saat deploy?', 'What runs on deploy?')} description={t('Panel membaca tugas dari file .kpanel.yml (atau .cpanel.yml) di akar repositori.', 'The panel reads tasks from .kpanel.yml (or .cpanel.yml) in the repository root.')} />
              <CardContent className="grid gap-3">
                {repo.deploy_config?.file ? (
                  <>
                    <div className="flex items-center gap-2 text-sm"><code className="font-mono text-xs">{repo.deploy_config.file}</code><Badge size="sm" tone={repo.deploy_config.valid ? 'success' : 'danger'}>{repo.deploy_config.valid ? t('Valid', 'Valid') : t('Tidak valid', 'Invalid')}</Badge></div>
                    {repo.deploy_config.tasks.length > 0 && <CodeBlock code={repo.deploy_config.tasks.join('\n')} maxHeight="200px" />}
                    {repo.deploy_config.errors.map((e, i) => <Alert key={i} tone="danger">{msgText(e, locale)}</Alert>)}
                  </>
                ) : (
                  <>
                    <Alert tone="info" title={t('Belum ada file deploy', 'No deploy file yet')}>{t('Tambahkan file .kpanel.yml ke repositori. Contoh:', 'Add a .kpanel.yml file to the repository. Example:')}</Alert>
                    <CodeBlock title=".kpanel.yml" code={'deployment:\n  tasks:\n    - export DEPLOYPATH=/home/akun/public_html\n    - /bin/mkdir -p $DEPLOYPATH\n    - /bin/cp -R * $DEPLOYPATH'} />
                  </>
                )}
              </CardContent>
            </Card>
          </div>
          {repo.commits?.length > 0 && <div className="mt-6"><CommitList commits={repo.commits} title={t('Commit terbaru', 'Recent commits')} /></div>}
        </TabsContent>

        <TabsContent value="deploys"><DeploymentsTab base={url} /></TabsContent>
        <TabsContent value="commits"><CommitsTab base={url} /></TabsContent>
        <TabsContent value="hook"><HookTab base={url} repo={repo} /></TabsContent>
        <TabsContent value="settings">
          <SectionStack>
            <Section title={t('Pengaturan repositori', 'Repository settings')} description={t('Ganti nama, cabang yang dipakai, atau kunci SSH.', 'Change the name, the branch in use, or the SSH key.')}>
              <Button variant="outline" icon={Pencil} onClick={() => setEditing(true)}>{t('Ubah pengaturan', 'Edit settings')}</Button>
            </Section>
            <Section title={t('Hapus repositori', 'Delete repository')} description={t('Repositori dilepas dari panel. Folder kerja bisa ikut dihapus.', 'The repository is removed from the panel. Its working folder can be deleted too.')}>
              <Button variant="danger-outline" icon={Trash2} onClick={() => setDeleting(true)}>{t('Hapus repositori', 'Delete repository')}</Button>
            </Section>
          </SectionStack>
        </TabsContent>
      </Tabs>

      {editing && <EditRepoDialog repo={repo} base={base} url={url} onClose={() => setEditing(false)} />}
      {deleting && (
        <DeleteDialog
          open
          onOpenChange={(v) => !v && setDeleting(false)}
          title={t(`Hapus repositori ${repo.name}?`, `Delete repository ${repo.name}?`)}
          description={t('Ini tidak bisa dibatalkan.', 'This cannot be undone.')}
          confirmText={repo.name}
          filesLabel={t('Hapus juga folder kerja dan seluruh file di dalamnya', 'Also delete the working folder and all files in it')}
          onConfirm={(files) => del.mutateAsync(files)}
        />
      )}
      <JobProgressDialog jobId={job?.id ?? null} onClose={() => setJob(null)} title={job?.title ?? ''} onDone={() => { void invalidate(url); void invalidate(`${base}/repos`); }} onFailed={() => void invalidate(url)} />
    </div>
  );
}

function CommitList({ commits, title }: { commits: GitCommit[]; title: string }) {
  return (
    <Card>
      <CardHeader title={title} icon={CommitIcon} />
      <CardContent>
        <ul className="divide-y divide-line">
          {commits.map((c) => (
            <li key={c.sha} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-2">
              <code className="font-mono text-xs text-primary-text" title={c.sha}>{c.short}</code>
              <span className="min-w-0 flex-1 basis-48 break-words text-sm">{c.subject}</span>
              <span className="text-xs text-fg-muted">{c.author} · {formatRelative(c.date)}</span>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

function CommitsTab({ base }: { base: string }) {
  const [limit, setLimit] = useState(20);
  const { data, isLoading } = useApi<{ items: GitCommit[] }>(`${base}/commits`, { params: { limit } });
  if (isLoading) return <PageLoader />;
  return (
    <div className="grid gap-4">
      <CommitList commits={data?.items ?? []} title={t('Riwayat commit', 'Commit history')} />
      {(data?.items.length ?? 0) >= limit && limit < 100 && <div><Button variant="outline" onClick={() => setLimit(Math.min(100, limit + 30))}>{t('Tampilkan lebih banyak', 'Show more')}</Button></div>}
    </div>
  );
}

function DeploymentsTab({ base }: { base: string }) {
  const list = useListQuery<Deployment>(`${base}/deployments`, { perPage: 10 });
  const [open, setOpen] = useState<Deployment | null>(null);
  const triggerLabel = (x: string) => (x === 'manual' ? t('Manual', 'Manual') : x === 'webhook' ? 'Webhook' : x === 'push' ? 'Push' : x);
  const columns: Column<Deployment>[] = [
    { key: 'started_at', header: t('Waktu', 'Time'), primary: true, render: (d) => <span title={formatDateTime(d.started_at)}>{formatDateTime(d.started_at)}</span> },
    { key: 'status', header: t('Hasil', 'Result'), render: (d) => <StatusBadge status={d.status === 'success' ? 'done' : d.status === 'failed' ? 'failed' : 'running'} label={d.status === 'success' ? t('Berhasil', 'Succeeded') : d.status === 'failed' ? t('Gagal', 'Failed') : t('Berjalan', 'Running')} /> },
    { key: 'commit_subject', header: t('Commit', 'Commit'), render: (d) => <div className="min-w-0"><code className="font-mono text-xs">{d.to_sha?.slice(0, 7) ?? '—'}</code> <span className="line-clamp-1 text-fg-muted">{d.commit_subject}</span></div> },
    { key: 'trigger', header: t('Pemicu', 'Trigger'), hideBelowLg: true, render: (d) => <Badge size="sm">{triggerLabel(d.trigger)}</Badge> },
    { key: 'tasks_run', header: t('Tugas', 'Tasks'), align: 'right', hideBelowLg: true },
  ];
  return (
    <>
      <DataTable
        list={list}
        columns={columns}
        onRowClick={(d) => setOpen(d)}
        empty={{ icon: Rocket, title: t('Belum ada deploy', 'No deployments yet'), description: t('Klik Deploy di atas untuk menjalankan tugas dari .kpanel.yml. Hasil dan lognya muncul di sini.', 'Click Deploy above to run the tasks from .kpanel.yml. Results and logs show up here.') }}
      />
      {open && <DeploymentDialog base={base} id={open.id} onClose={() => setOpen(null)} />}
    </>
  );
}

function DeploymentDialog({ base, id, onClose }: { base: string; id: number; onClose: () => void }) {
  const { data, isLoading } = useApi<Deployment>(`${base}/deployments/${id}`, { refetchInterval: 3000 });
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()} size="xl" icon={Rocket} title={t('Log deploy', 'Deployment log')} description={data?.commit_subject ?? undefined} footer={<Button onClick={onClose}>{t('Tutup', 'Close')}</Button>}>
      {isLoading || !data ? <PageLoader /> : (
        <div className="grid gap-3">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <StatusBadge status={data.status === 'success' ? 'done' : data.status === 'failed' ? 'failed' : 'running'} label={data.status === 'success' ? t('Berhasil', 'Succeeded') : data.status === 'failed' ? t('Gagal', 'Failed') : t('Berjalan', 'Running')} />
            <span className="text-fg-muted">{formatDateTime(data.started_at)}{data.branch ? ` · ${data.branch}` : ''}</span>
          </div>
          <LogViewer lines={data.log ? data.log.split('\n') : []} height="360px" empty={t('Belum ada log.', 'No log yet.')} />
        </div>
      )}
    </Dialog>
  );
}

function HookTab({ base, repo }: { base: string; repo: GitRepoDetail }) {
  const [secret, setSecret] = useState<{ token: string; url: string; note?: unknown } | null>(null);
  const enabled = !!repo.hook?.enabled;
  const enable = useApiMutation<void, { enabled: true; token: string; url: string; note?: unknown }>({ url: `${base}/hook`, invalidate: [base], success: { id: 'Berhasil mengaktifkan push-to-deploy', en: 'Push-to-deploy turned on' }, onSuccess: (r) => setSecret({ token: r.token, url: r.url, note: r.note }) });
  const disable = useApiMutation<void>({ method: 'DELETE', url: `${base}/hook`, invalidate: [base], success: { id: 'Berhasil mematikan push-to-deploy', en: 'Push-to-deploy turned off' }, onSuccess: () => setSecret(null) });
  return (
    <div className="grid max-w-3xl gap-4">
      <Card>
        <CardHeader icon={Webhook} title={t('Deploy otomatis saat push', 'Deploy automatically on push')} description={t('Setiap kali Anda push ke cabang ini, panel menarik pembaruan dan menjalankan deploy sendiri.', 'Every time you push to this branch, the panel pulls and deploys by itself.')} />
        <CardContent className="grid gap-4">
          <Switch
            checked={enabled}
            disabled={enable.isPending || disable.isPending}
            onCheckedChange={(v) => (v ? enable.mutate() : disable.mutate())}
            label={enabled ? t('Aktif', 'On') : t('Mati', 'Off')}
            description={repo.remote_url ? t('Tempel alamat webhook di pengaturan GitHub/GitLab (event push).', 'Paste the webhook address into GitHub/GitLab settings (push events).') : t('Untuk repositori di server, hook post-receive dipasang otomatis.', 'For server-side repositories, a post-receive hook is installed automatically.')}
          />
          {secret && (
            <div className="grid gap-3">
              <Alert tone="warning" title={t('Salin sekarang, alamat ini hanya tampil sekali', 'Copy it now, this address is shown only once')}>{secret.note ? tm(secret.note as never) : t('Token disimpan terenkripsi dan tidak bisa dilihat lagi. Matikan lalu aktifkan ulang untuk membuat yang baru.', 'The token is stored hashed and cannot be shown again. Turn it off and on again to get a new one.')}</Alert>
              <FormField label={t('Alamat webhook', 'Webhook address')} htmlFor="hook-url"><ReadonlyField value={secret.url} id="hook-url" /></FormField>
            </div>
          )}
          {enabled && !secret && repo.hook?.url_template && (
            <FormField label={t('Format alamat webhook', 'Webhook address format')} hint={t('Token asli hanya ditampilkan saat diaktifkan.', 'The real token is only shown when turned on.')} htmlFor="hook-tpl"><ReadonlyField value={repo.hook.url_template} id="hook-tpl" /></FormField>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function EditRepoDialog({ repo, base, url, onClose }: { repo: GitRepoDetail; base: string; url: string; onClose: () => void }) {
  const keys = useApi<{ items: GitKey[] }>(`${base}/keys`);
  const form = useForm({ name: repo.name, branch: repo.branch, key_id: repo.key_id ? String(repo.key_id) : '' });
  const save = useApiMutation<Record<string, unknown>>({ method: 'PATCH', url, invalidate: [url, `${base}/repos`], errorToast: false, success: { id: 'Berhasil menyimpan repositori', en: 'Repository saved' } });
  const branches = [...new Set([repo.branch, ...(repo.branches?.local ?? []), ...(repo.branches?.remote ?? []).map((b) => b.replace(/^origin\//, ''))])];
  return (
    <FormDialog
      open
      onOpenChange={(v) => !v && onClose()}
      icon={Pencil}
      title={t('Ubah repositori', 'Edit repository')}
      submitLabel={t('Simpan', 'Save')}
      submitting={form.submitting}
      submitDisabled={!form.dirty}
      onSubmit={form.handleSubmit(async (v) => {
        const body: Record<string, unknown> = {};
        if (v.name !== repo.name) body.name = v.name.trim();
        if (v.branch !== repo.branch) body.branch = v.branch;
        if (v.key_id !== (repo.key_id ? String(repo.key_id) : '')) body.key_id = v.key_id ? Number(v.key_id) : null;
        await save.mutateAsync(body);
        onClose();
      })}
    >
      <div className="grid gap-4">
        <FormField label={t('Nama', 'Name')} error={form.errors.name}><Input {...form.bind('name')} /></FormField>
        <FormField label={t('Cabang', 'Branch')} error={form.errors.branch} hint={t('Mengganti cabang ditolak bila ada perubahan belum di-commit atau deploy sedang berjalan.', 'Switching is refused with uncommitted changes or a running deploy.')}>
          <Select value={form.values.branch} onChange={(e) => form.setValue('branch', e.target.value)} options={branches.map((b) => ({ value: b, label: b }))} />
        </FormField>
        {repo.remote_url && (
          <FormField label={t('Kunci SSH', 'SSH key')} error={form.errors.key_id} optional>
            <Select value={form.values.key_id} onChange={(e) => form.setValue('key_id', e.target.value)} options={[{ value: '', label: t('Tanpa kunci (HTTPS)', 'No key (HTTPS)') }, ...(keys.data?.items ?? []).map((k) => ({ value: String(k.id), label: k.name }))]} />
          </FormField>
        )}
      </div>
    </FormDialog>
  );
}
