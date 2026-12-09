import { FolderGit2, GitBranch, KeyRound, Plus, Rocket, Trash2, Download, ArrowDownToLine } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import {
  Alert, Badge, Button, CopyButton, DataTable, FormDialog, FormField, Input, JobProgressDialog, PageHeader, RadioGroup, Select,
  StatusBadge, Tabs, TabsContent, TabsList, TabsTrigger, confirm, type Column,
} from '@/components/ui';
import { formatRelative, formatDateTime } from '@/lib/format';
import { t } from '@/lib/i18n';
import { hostingPath, useAccountId } from '@/lib/modules';
import { invalidate, useApi, useApiMutation, useListQuery } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { DeleteDialog } from '../components/DeleteDialog';
import type { GitKey, GitRepo } from '../api';

export default function Git() {
  const accountId = useAccountId();
  const base = `/api/accounts/${accountId}/git`;
  const navigate = useNavigate();
  const list = useListQuery<GitRepo>(`${base}/repos`, { perPage: 20 });
  const keys = useApi<{ items: GitKey[] }>(`${base}/keys`);
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<GitRepo | null>(null);
  const [job, setJob] = useState<{ id: number; title: string } | null>(null);

  const act = useApiMutation<{ repo: GitRepo; action: 'pull' | 'deploy' }, { job: { id: number } }>({
    url: (v) => `${base}/repos/${v.repo.id}/${v.action}`,
    body: () => ({}),
    onSuccess: (r, v) => setJob({ id: r.job.id, title: v.action === 'pull' ? t(`Menarik pembaruan ${v.repo.name}`, `Pulling updates for ${v.repo.name}`) : t(`Deploy ${v.repo.name}`, `Deploying ${v.repo.name}`) }),
  });
  const del = useApiMutation<{ repo: GitRepo; files: boolean }>({
    method: 'DELETE',
    url: (v) => `${base}/repos/${v.repo.id}${v.files ? '?delete_files=1' : ''}`,
    invalidate: [{ url: `${base}/repos`, exact: true }, `${base}/keys`, `/api/accounts/${accountId}/devtools`],
    success: { id: 'Berhasil menghapus repositori', en: 'Repository deleted' },
  });

  const newButton = <Button icon={Plus} onClick={() => setCreating(true)}>{t('Tambah repositori', 'Add repository')}</Button>;
  const columns: Column<GitRepo>[] = [
    {
      key: 'name', header: t('Repositori', 'Repository'), primary: true, sortable: true,
      render: (r) => (
        <div className="min-w-0">
          <div className="font-medium">{r.name}</div>
          <div className="break-all font-mono text-xs text-fg-muted">~/{r.path}</div>
        </div>
      ),
    },
    { key: 'branch', header: t('Cabang', 'Branch'), render: (r) => <Badge size="sm" icon={GitBranch} tone="neutral">{r.branch}</Badge> },
    {
      key: 'head_short', header: t('Commit terakhir', 'Latest commit'), hideBelowLg: true,
      render: (r) => (r.head_short ? <div className="min-w-0"><code className="font-mono text-xs">{r.head_short}</code> <span className="line-clamp-1 text-fg-muted">{r.head_subject}</span></div> : <span className="text-fg-muted">—</span>),
    },
    {
      key: 'status', header: t('Status', 'Status'),
      render: (r) => (
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge status={r.status === 'ready' ? 'active' : r.status === 'cloning' ? 'running' : 'error'} label={r.status === 'ready' ? t('Siap', 'Ready') : r.status === 'cloning' ? t('Menyalin…', 'Cloning…') : t('Bermasalah', 'Problem')} />
          {r.deploying && <Badge size="sm" tone="info" pulse dot>Deploy</Badge>}
        </div>
      ),
    },
    {
      key: 'last_deploy_at', header: t('Deploy terakhir', 'Last deploy'), hideBelowLg: true,
      render: (r) => (r.last_deploy_at ? <span title={formatDateTime(r.last_deploy_at)}>{formatRelative(r.last_deploy_at)}{r.last_deploy_status === 'failed' && <Badge size="sm" tone="danger" className="ml-2">{t('Gagal', 'Failed')}</Badge>}</span> : <span className="text-fg-muted">{t('Belum pernah', 'Never')}</span>),
    },
  ];

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={FolderGit2}
        title={t('Git', 'Git version control')}
        description={t('Simpan kode di repositori Git, tarik pembaruan dari GitHub atau GitLab, lalu deploy ke situs Anda dengan satu klik.', 'Keep code in Git repositories, pull updates from GitHub or GitLab, then deploy to your site in one click.')}
        actions={newButton}
      />
      <Tabs defaultValue="repos">
        <TabsList>
          <TabsTrigger value="repos" icon={FolderGit2}>{t('Repositori', 'Repositories')}</TabsTrigger>
          <TabsTrigger value="keys" icon={KeyRound} count={keys.data?.items.length}>{t('Kunci SSH', 'SSH keys')}</TabsTrigger>
        </TabsList>
        <TabsContent value="repos">
          <DataTable
            list={list}
            columns={columns}
            searchable
            searchPlaceholder={t('Cari repositori…', 'Search repositories…')}
            rowHref={(r) => hostingPath(accountId, `git/${r.id}`)}
            rowActions={(r) => [
              { label: t('Deploy', 'Deploy'), icon: Rocket, disabled: r.status !== 'ready' || !!r.deploying, onSelect: () => act.mutate({ repo: r, action: 'deploy' }) },
              { label: t('Tarik pembaruan (pull)', 'Pull updates'), icon: ArrowDownToLine, hidden: !r.remote_url, disabled: r.status !== 'ready', onSelect: () => act.mutate({ repo: r, action: 'pull' }) },
              { label: t('Buka detail', 'Open details'), icon: FolderGit2, onSelect: () => void navigate(hostingPath(accountId, `git/${r.id}`)) },
              { label: t('Hapus', 'Delete'), icon: Trash2, danger: true, separator: true, onSelect: () => setDeleting(r) },
            ]}
            empty={{
              icon: FolderGit2,
              title: t('Belum ada repositori', 'No repositories yet'),
              description: t('Salin (clone) repositori dari GitHub/GitLab, atau buat repositori kosong di server lalu push dari komputer Anda.', 'Clone a repository from GitHub/GitLab, or create an empty one on the server and push from your computer.'),
              action: newButton,
            }}
          />
        </TabsContent>
        <TabsContent value="keys"><KeysTab base={base} keys={keys.data?.items} loading={keys.isLoading} /></TabsContent>
      </Tabs>

      {creating && <RepoFormDialog base={base} accountId={accountId} keys={keys.data?.items ?? []} onClose={() => setCreating(false)} onCloneJob={(id, name) => setJob({ id, title: t(`Menyalin ${name}`, `Cloning ${name}`) })} onCreated={(r) => void navigate(hostingPath(accountId, `git/${r.id}`))} />}
      {deleting && (
        <DeleteDialog
          open
          onOpenChange={(v) => !v && setDeleting(null)}
          title={t(`Hapus repositori ${deleting.name}?`, `Delete repository ${deleting.name}?`)}
          description={t('Repositori dilepas dari panel. Folder kerjanya bisa ikut dihapus bila dicentang.', 'The repository is removed from the panel. Its working folder can be deleted too.')}
          confirmText={deleting.name}
          filesLabel={t('Hapus juga folder kerja dan seluruh file di dalamnya', 'Also delete the working folder and all files in it')}
          onConfirm={(files) => del.mutateAsync({ repo: deleting, files })}
        />
      )}
      <JobProgressDialog jobId={job?.id ?? null} onClose={() => setJob(null)} title={job?.title ?? ''} onDone={() => { void invalidate(`${base}/repos`); void invalidate(`/api/accounts/${accountId}/devtools`); }} onFailed={() => void invalidate(`${base}/repos`)} />
    </div>
  );
}

function RepoFormDialog({ base, accountId, keys, onClose, onCloneJob, onCreated }: { base: string; accountId: number; keys: GitKey[]; onClose: () => void; onCloneJob: (id: number, name: string) => void; onCreated: (r: GitRepo) => void }) {
  const form = useForm({ mode: 'clone' as 'clone' | 'create', name: '', remote_url: '', branch: 'main', key_id: '', path: '' }, {
    validate: (v) => ({
      name: !v.name.trim() && { id: 'Nama wajib diisi', en: 'Name is required' },
      remote_url: v.mode === 'clone' && (!v.remote_url.trim()
        ? { id: 'Alamat repositori wajib diisi', en: 'Repository address is required' }
        : !/^(https:\/\/|git@|ssh:\/\/)/.test(v.remote_url.trim()) && { id: 'Gunakan alamat https:// atau SSH (git@host:pemilik/repo.git)', en: 'Use an https:// or SSH (git@host:owner/repo.git) address' }),
    }),
  });
  const create = useApiMutation<Record<string, unknown>, any>({ url: `${base}/repos`, invalidate: [`${base}/repos`, `${base}/keys`, `/api/accounts/${accountId}/devtools`], errorToast: false });
  const isSsh = /^(git@|ssh:\/\/)/.test(form.values.remote_url.trim());
  return (
    <FormDialog
      open
      onOpenChange={(v) => !v && onClose()}
      icon={FolderGit2}
      size="lg"
      title={t('Tambah repositori', 'Add repository')}
      submitLabel={form.values.mode === 'clone' ? t('Salin repositori', 'Clone repository') : t('Buat repositori', 'Create repository')}
      submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => {
        const body: Record<string, unknown> = { name: v.name.trim(), mode: v.mode, branch: v.branch.trim() || 'main' };
        if (v.path.trim()) body.path = v.path.trim();
        if (v.mode === 'clone') body.remote_url = v.remote_url.trim();
        if (v.key_id) body.key_id = Number(v.key_id);
        const res = await create.mutateAsync(body);
        onClose();
        if (v.mode === 'clone') onCloneJob(res.job.id, v.name.trim());
        else onCreated(res);
      })}
    >
      <div className="grid gap-4">
        <RadioGroup
          variant="cards"
          columns={2}
          value={form.values.mode}
          onValueChange={(v) => form.setValue('mode', v as 'clone' | 'create')}
          options={[
            { value: 'clone', label: t('Salin dari GitHub / GitLab', 'Clone from GitHub / GitLab'), description: t('Ambil repositori yang sudah ada.', 'Fetch an existing repository.'), icon: Download },
            { value: 'create', label: t('Buat repositori baru di server', 'Create a new repository on the server'), description: t('Lalu push dari komputer Anda.', 'Then push from your computer.'), icon: FolderGit2 },
          ]}
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField label={t('Nama repositori', 'Repository name')} required error={form.errors.name}>
            <Input autoFocus placeholder="toko-online" {...form.bind('name')} />
          </FormField>
          <FormField label={t('Cabang', 'Branch')} error={form.errors.branch}>
            <Input mono {...form.bind('branch')} />
          </FormField>
        </div>
        {form.values.mode === 'clone' && (
          <FormField label={t('Alamat repositori', 'Repository address')} required error={form.errors.remote_url} hint={t('HTTPS (https://github.com/akun/repo.git) atau SSH (git@github.com:akun/repo.git).', 'HTTPS (https://github.com/user/repo.git) or SSH (git@github.com:user/repo.git).')}>
            <Input mono spellCheck={false} placeholder="https://github.com/akun/repo.git" {...form.bind('remote_url')} />
          </FormField>
        )}
        {(isSsh || form.values.key_id) && form.values.mode === 'clone' && (
          <FormField label={t('Kunci SSH', 'SSH key')} error={form.errors.key_id} hint={keys.length ? t('Tambahkan kunci publiknya sebagai "deploy key" di GitHub/GitLab.', 'Add its public key as a "deploy key" on GitHub/GitLab.') : t('Belum ada kunci. Buat dulu di tab Kunci SSH.', 'No keys yet. Create one first in the SSH keys tab.')}>
            <Select value={form.values.key_id} onChange={(e) => form.setValue('key_id', e.target.value)} placeholder={t('Pilih kunci', 'Choose a key')} options={keys.map((k) => ({ value: String(k.id), label: k.name }))} />
          </FormField>
        )}
        <FormField label={t('Folder di server', 'Folder on the server')} optional error={form.errors.path} hint={t('Bawaan: repositories/<nama>', 'Default: repositories/<name>')}>
          <Input mono prefix="~/" placeholder={`repositories/${form.values.name || 'nama'}`} {...form.bind('path')} />
        </FormField>
      </div>
    </FormDialog>
  );
}

function KeysTab({ base, keys, loading }: { base: string; keys?: GitKey[]; loading: boolean }) {
  const [creating, setCreating] = useState(false);
  const form = useForm({ name: '' }, { validate: (v) => ({ name: !v.name.trim() && { id: 'Nama wajib diisi', en: 'Name is required' } }) });
  const create = useApiMutation<{ name: string }>({ url: `${base}/keys`, invalidate: [`${base}/keys`, `/api/accounts/${(base.match(/accounts\/(\d+)/) ?? [])[1]}/devtools`], errorToast: false, success: { id: 'Berhasil membuat kunci SSH', en: 'SSH key created' } });
  const del = useApiMutation<{ key: GitKey; force: boolean }>({ method: 'DELETE', url: (v) => `${base}/keys/${v.key.id}${v.force ? '?force=1' : ''}`, invalidate: [`${base}/keys`, `${base}/repos`], success: { id: 'Berhasil menghapus kunci', en: 'Key deleted' } });
  const columns: Column<GitKey>[] = [
    { key: 'name', header: t('Nama', 'Name'), primary: true, render: (k) => <span className="font-medium">{k.name}</span> },
    { key: 'fingerprint', header: t('Sidik jari', 'Fingerprint'), mono: true, hideBelowLg: true },
    { key: 'used_by', header: t('Dipakai oleh', 'Used by'), render: (k) => (k.used_by.length ? k.used_by.map((u) => u.name).join(', ') : <span className="text-fg-muted">{t('Belum dipakai', 'Not used')}</span>) },
    { key: 'public_key', header: t('Kunci publik', 'Public key'), label: t('Salin kunci publik', 'Copy public key'), render: (k) => <CopyButton value={k.public_key} label={t('Salin kunci', 'Copy key')} /> },
  ];
  return (
    <div className="grid gap-4">
      <Alert tone="info" title={t('Untuk apa kunci SSH?', 'What are SSH keys for?')}>
        {t('Dipakai agar server bisa menyalin repositori privat. Buat kunci, salin kunci publiknya, lalu tambahkan sebagai "deploy key" (akses baca) di GitHub atau GitLab.', 'They let the server clone private repositories. Create a key, copy its public part, then add it as a read-only "deploy key" on GitHub or GitLab.')}
      </Alert>
      <DataTable
        rows={keys ?? []}
        loading={loading}
        columns={columns}
        toolbar={<Button icon={Plus} size="sm" onClick={() => setCreating(true)}>{t('Buat kunci', 'Create key')}</Button>}
        rowActions={(k) => [{
          label: t('Hapus', 'Delete'), icon: Trash2, danger: true,
          onSelect: () => void confirm({
            title: t(`Hapus kunci ${k.name}?`, `Delete key ${k.name}?`),
            description: k.used_by.length
              ? t(`Kunci ini dipakai ${k.used_by.map((u) => u.name).join(', ')}. Repositori tersebut tidak bisa menarik pembaruan lagi sampai diberi kunci baru.`, `This key is used by ${k.used_by.map((u) => u.name).join(', ')}. Those repositories can no longer pull until given a new key.`)
              : t('Kunci dihapus dari server. Hapus juga di GitHub/GitLab.', 'The key is removed from the server. Remove it on GitHub/GitLab too.'),
            danger: true, confirmLabel: t('Hapus', 'Delete'), onConfirm: () => del.mutateAsync({ key: k, force: k.used_by.length > 0 }),
          }),
        }]}
        empty={{
          icon: KeyRound,
          title: t('Belum ada kunci SSH', 'No SSH keys yet'),
          description: t('Buat kunci bila Anda perlu menyalin repositori privat lewat SSH. Untuk repositori publik (HTTPS) tidak perlu kunci.', 'Create a key if you need to clone private repositories over SSH. Public (HTTPS) repositories need none.'),
          action: <Button icon={Plus} onClick={() => setCreating(true)}>{t('Buat kunci', 'Create key')}</Button>,
        }}
      />
      <FormDialog
        open={creating}
        onOpenChange={(v) => { setCreating(v); if (!v) form.reset(); }}
        icon={KeyRound}
        title={t('Buat kunci SSH', 'Create SSH key')}
        submitLabel={t('Buat kunci', 'Create key')}
        submitting={form.submitting}
        onSubmit={form.handleSubmit(async (v) => { await create.mutateAsync({ name: v.name.trim() }); setCreating(false); form.reset(); })}
      >
        <FormField label={t('Nama kunci', 'Key name')} required error={form.errors.name} hint={t('Contoh: github-toko', 'Example: github-shop')}>
          <Input autoFocus {...form.bind('name')} />
        </FormField>
      </FormDialog>
    </div>
  );
}

