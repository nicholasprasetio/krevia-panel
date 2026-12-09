import { CircleAlert, History, Pencil, Play, Plus, Terminal, Trash2, Webhook } from 'lucide-react';
import { useState } from 'react';
import { Alert, Badge, Button, Callout, CodeBlock, confirm, DataTable, EmptyState, FormDialog, FormField, Input, KeyValueList, PageHeader, Select, Sheet, StatusBadge, Switch, Tabs, TabsContent, TabsList, TabsTrigger, Toolbar, type Column } from '@/components/ui';
import { formatDateTime, formatRelative } from '@/lib/format';
import { t } from '@/lib/i18n';
import { useApi, useApiMutation, useListQuery } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { fe, API, range, st, type Hook, type HookEvent, type HookRun } from '../api';

const URL_ = `${API}/settings/hooks`;
const RUN_STATUSES: [string, string, string][] = [['ok', 'Berhasil', 'Succeeded'], ['failed', 'Gagal', 'Failed'], ['timeout', 'Melewati batas waktu', 'Timed out'], ['blocked', 'Diblokir', 'Blocked'], ['simulated', 'Simulasi', 'Simulated']];
interface HooksData { items: Hook[]; events: HookEvent[]; executes: boolean; note: string }

export default function Hooks() {
  const q = useApi<HooksData>(URL_);
  const [edit, setEdit] = useState<Hook | 'new' | null>(null);
  const [runId, setRunId] = useState<HookRun | null>(null);
  const events = q.data?.events ?? [];
  const evLabel = (e: string) => events.find((x) => x.event === e)?.label ?? e;

  const toggle = useApiMutation<Hook>({ method: 'PUT', url: (h) => `${URL_}/${h.id}`, body: (h) => ({ enabled: !h.enabled }), invalidate: [URL_],
    success: (_r, h) => (h.enabled ? { id: `Berhasil mematikan hook ${h.name}`, en: `Hook ${h.name} turned off` } : { id: `Berhasil mengaktifkan hook ${h.name}`, en: `Hook ${h.name} turned on` }) });
  const del = useApiMutation<Hook>({ method: 'DELETE', url: (h) => `${URL_}/${h.id}`, invalidate: [URL_], success: { id: 'Berhasil menghapus hook', en: 'Hook deleted' } });
  const test = useApiMutation<Hook, { ok: boolean; run: HookRun }>({ url: (h) => `${URL_}/${h.id}/test`, invalidate: [URL_], errorToast: true,
    onSuccess: (r) => setRunId(r.run) });

  const columns: Column<Hook>[] = [
    { key: 'name', header: t('Nama', 'Name'), primary: true, render: (h) => (
      <div className="min-w-0"><div className="truncate font-medium" title={h.name}>{h.name}</div><div className="truncate font-mono text-xs text-fg-muted">{h.script_path}</div></div>) },
    { key: 'event', header: t('Dijalankan saat', 'Runs when'), render: (h) => <div className="grid gap-0.5"><span>{evLabel(h.event)}</span><span className="font-mono text-xs text-fg-muted">{h.event}</span></div> },
    { key: 'phase', header: t('Waktu', 'Timing'), hideBelowLg: true, render: (h) => <Badge tone={h.phase === 'before' ? 'warning' : 'info'} size="sm">{h.phase === 'before' ? t('Sebelum', 'Before') : t('Sesudah', 'After')}</Badge> },
    { key: 'last_status', header: t('Terakhir', 'Last run'), render: (h) => h.last_status ? <div className="grid justify-items-start gap-0.5"><StatusBadge {...st(h.last_status)} /><span className="text-xs text-fg-muted">{h.last_run_at ? formatRelative(h.last_run_at) : ''}</span></div> : <span className="text-fg-subtle">{t('Belum pernah', 'Never')}</span> },
    { key: 'script_ok', header: t('Skrip', 'Script'), hideBelowLg: true, render: (h) => h.script_ok === false ? <Badge tone="danger" size="sm" icon={CircleAlert} title={h.script_problem ?? ''}>{t('Bermasalah', 'Problem')}</Badge> : h.script_ok ? <Badge tone="success" size="sm">OK</Badge> : <span className="text-fg-subtle">—</span> },
    { key: 'enabled', header: '', label: t('Aktif', 'Enabled'), width: '70px', render: (h) => <Switch size="sm" checked={h.enabled} onCheckedChange={() => toggle.mutate(h)} aria-label={`${h.name}: ${t('aktif', 'enabled')}`} /> },
  ];

  return (
    <div className="grid gap-6">
      <PageHeader icon={Webhook} title={t('Hook operasi', 'Operation hooks')} description={t('Jalankan skrip Anda saat akun, domain, atau pengguna dibuat, diubah, dan dihapus.', 'Run your own script when accounts, domains or users are created, changed or deleted.')}
        actions={<Button icon={Plus} onClick={() => setEdit('new')}>{t('Tambah hook', 'Add hook')}</Button>} />
      {q.data && !q.data.executes && <Callout tone="info" title={t('Mode simulasi', 'Simulation mode')}>{q.data.note ? q.data.note.replace(/^(mode simulasi|simulation mode)\s*:\s*/i, '').replace(/^./, (c) => c.toUpperCase()) : t('Skrip tidak benar-benar dijalankan. Setiap pemicu hanya dicatat sebagai "simulasi".', 'Scripts are not really run. Every trigger is only recorded as "simulated".')}</Callout>}
      <Alert tone="neutral" icon={Terminal}>{t('Hook tidak pernah menggagalkan operasi aslinya. Skrip harus berada di folder milik root (misalnya /etc/krevia/hooks), tanpa symlink, dan tidak bisa ditulis oleh pengguna lain.', 'A hook never makes the real operation fail. Scripts must live in a root-owned folder (for example /etc/krevia/hooks), without symlinks, and not be writable by other users.')}</Alert>
      <Tabs defaultValue="hooks">
        <TabsList>
          <TabsTrigger value="hooks" icon={Webhook} count={q.data?.items.length}>Hooks</TabsTrigger>
          <TabsTrigger value="runs" icon={History}>{t('Riwayat', 'History')}</TabsTrigger>
        </TabsList>
        <TabsContent value="hooks">
          <DataTable rows={q.data?.items ?? []} loading={q.isLoading} error={q.error} onRetry={() => void q.refetch()} columns={columns} searchable searchText={(h) => `${h.name} ${h.script_path} ${h.event}`}
            rowActions={(h) => [
              { label: t('Uji jalankan', 'Test run'), icon: Play, onSelect: () => test.mutate(h) },
              { label: t('Ubah', 'Edit'), icon: Pencil, onSelect: () => setEdit(h) },
              { label: t('Hapus', 'Delete'), icon: Trash2, danger: true, separator: true, onSelect: () => void confirm({
                title: t(`Hapus hook "${h.name}"?`, `Delete hook "${h.name}"?`), description: t('Hook dan riwayat jalannya dihapus. Skrip di server tidak ikut terhapus.', 'The hook and its run history are deleted. The script on the server stays.'),
                danger: true, confirmLabel: t('Hapus', 'Delete'), onConfirm: () => del.mutateAsync(h) }) },
            ]}
            empty={{ icon: Webhook, title: t('Belum ada hook', 'No hooks yet'), description: t('Contoh: kirim pesan ke Slack setiap ada akun baru, atau siapkan folder khusus setelah domain dibuat.', 'Example: post to Slack for every new account, or prepare a folder after a domain is created.'),
              action: <Button icon={Plus} onClick={() => setEdit('new')}>{t('Tambah hook', 'Add hook')}</Button> }} />
        </TabsContent>
        <TabsContent value="runs"><Runs hooks={q.data?.items ?? []} onOpen={setRunId} /></TabsContent>
      </Tabs>
      {edit && <HookDialog hook={edit === 'new' ? null : edit} events={events} onClose={() => setEdit(null)} />}
      <Sheet open={!!runId} onOpenChange={(o) => !o && setRunId(null)} size="lg" title={runId ? `${runId.hook_name} #${runId.id}` : ''} description={runId ? evLabel(runId.event) : undefined}>
        {runId && (
          <div className="grid gap-4">
            <KeyValueList dense items={[
              { label: 'Status', value: <StatusBadge {...st(runId.status)} /> },
              { label: t('Kode keluar', 'Exit code'), value: runId.exit_code ?? null, mono: true },
              { label: t('Durasi', 'Duration'), value: `${runId.duration_ms} ms` },
              { label: t('Skrip', 'Script'), value: runId.script_path, mono: true },
              { label: t('Waktu', 'Time'), value: formatDateTime(runId.created_at) },
              { label: t('Jenis', 'Kind'), value: runId.is_test ? t('Uji coba', 'Test run') : runId.simulated ? t('Simulasi', 'Simulated') : t('Nyata', 'Real') },
            ]} />
            <CodeBlock title={t('Keluaran skrip', 'Script output')} code={runId.output || t('(tidak ada keluaran)', '(no output)')} wrap maxHeight="260px" />
            <CodeBlock title={t('Data yang dikirim', 'Data passed to the script')} code={JSON.stringify(runId.context ?? {}, null, 2)} maxHeight="260px" />
          </div>
        )}
      </Sheet>
    </div>
  );
}

function Runs({ hooks, onOpen }: { hooks: Hook[]; onOpen: (r: HookRun) => void }) {
  const list = useListQuery<HookRun>(`${URL_}/runs`, { perPage: 20, hookId: '', status: '' });
  const columns: Column<HookRun>[] = [
    { key: 'hook_name', header: 'Hook', primary: true, render: (r) => <div><div className="font-medium">{r.hook_name}</div><div className="font-mono text-xs text-fg-muted">{r.event}</div></div> },
    { key: 'status', header: 'Status', render: (r) => <div className="flex flex-wrap items-center gap-1.5"><StatusBadge {...st(r.status)} />{r.is_test && <Badge size="sm">{t('Uji', 'Test')}</Badge>}</div> },
    { key: 'exit_code', header: t('Kode', 'Code'), mono: true, hideBelowLg: true, render: (r) => r.exit_code ?? '—' },
    { key: 'duration_ms', header: t('Durasi', 'Duration'), hideBelowLg: true, align: 'right', render: (r) => `${r.duration_ms} ms` },
    { key: 'created_at', header: t('Waktu', 'Time'), render: (r) => formatDateTime(r.created_at) },
  ];
  return (
    <DataTable list={list} columns={columns} onRowClick={onOpen} hidePagination={false}
      toolbar={<Toolbar>
        <Select aria-label="Hook" selectSize="sm" value={String(list.params.hookId ?? '')} onChange={(e) => list.setParams({ hookId: e.target.value })}
          options={[{ value: '', label: t('Semua hook', 'All hooks') }, ...hooks.map((h) => ({ value: String(h.id), label: h.name }))]} />
        <Select aria-label="Status" selectSize="sm" value={String(list.params.status ?? '')} onChange={(e) => list.setParams({ status: e.target.value })}
          options={[{ value: '', label: t('Semua status', 'All statuses') }, ...RUN_STATUSES.map(([s, id, en]) => ({ value: s, label: t(id, en) }))]} />
      </Toolbar>}
      empty={<EmptyState icon={History} title={t('Belum ada riwayat', 'No history yet')} description={t('Setiap kali hook berjalan, hasilnya tercatat di sini (100 terakhir per hook).', 'Every time a hook runs, the result shows up here (latest 100 per hook).')} />} />
  );
}

interface HookValues { name: string; event: string; script_path: string; timeout_seconds: number; enabled: boolean }
function HookDialog({ hook, events, onClose }: { hook: Hook | null; events: HookEvent[]; onClose: () => void }) {
  const form = useForm<HookValues>({ name: hook?.name ?? '', event: hook?.event ?? events[0]?.event ?? 'account.created', script_path: hook?.script_path ?? '/etc/krevia/hooks/', timeout_seconds: hook?.timeout_seconds ?? 30, enabled: hook?.enabled ?? true },
    { validate: (v) => ({ name: !v.name.trim() && { id: 'Nama wajib diisi', en: 'Name is required' }, script_path: !v.script_path.startsWith('/') && { id: 'Gunakan path absolut yang diawali /', en: 'Use an absolute path starting with /' }, timeout_seconds: range(v.timeout_seconds, 1, 300) }) });
  const save = useApiMutation<HookValues>({ method: hook ? 'PUT' : 'POST', url: hook ? `${URL_}/${hook.id}` : URL_, errorToast: false, invalidate: [URL_],
    success: hook ? { id: 'Berhasil menyimpan hook', en: 'Hook saved' } : { id: 'Berhasil menambah hook', en: 'Hook added' } });
  const ev = events.find((e) => e.event === form.values.event);
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} icon={Webhook} title={hook ? t('Ubah hook', 'Edit hook') : t('Tambah hook', 'Add hook')} submitLabel={hook ? t('Simpan', 'Save') : t('Tambah', 'Add')} submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => { await save.mutateAsync(v); onClose(); })}>
      <div className="grid gap-4">
        <FormField label={t('Nama', 'Name')} error={fe(form.errors.name)} required><Input autoFocus maxLength={80} placeholder={t('Kabari Slack', 'Notify Slack')} {...form.bind('name')} /></FormField>
        <FormField label={t('Dijalankan saat', 'Runs when')} error={fe(form.errors.event)} hint={ev ? `${ev.phase === 'before' ? t('Sebelum', 'Before') : t('Sesudah', 'After')} · ${t('variabel', 'variables')}: ${ev.variables.map((x) => `KP_${x.toUpperCase()}`).join(', ')}` : undefined}>
          <Select options={events.map((e) => ({ value: e.event, label: `${e.label} (${e.event})` }))} {...form.bind('event')} />
        </FormField>
        <FormField label={t('Lokasi skrip', 'Script path')} error={fe(form.errors.script_path)} hint={t('Path absolut, milik root, tidak bisa ditulis orang lain.', 'Absolute path, owned by root, not writable by others.')} required><Input mono {...form.bind('script_path')} /></FormField>
        <FormField label={t('Batas waktu', 'Timeout')} error={fe(form.errors.timeout_seconds)}><Input type="number" min={1} max={300} suffix={t('detik', 'seconds')} {...form.bind('timeout_seconds')} /></FormField>
        <Switch {...form.bindCheck('enabled')} label={t('Aktif', 'Enabled')} />
      </div>
    </FormDialog>
  );
}
