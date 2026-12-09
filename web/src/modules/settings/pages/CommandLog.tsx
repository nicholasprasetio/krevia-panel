import { CircleX, Clock, Download, FlaskConical, Terminal, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Badge, Button, Card, CardContent, CodeBlock, DataTable, FormDialog, FormField, Input, KeyValueList, PageHeader, Select, Sheet, StatCard, Toolbar, ToolbarSpacer, type Column } from '@/components/ui';
import { api } from '@/lib/api';
import { formatDateTime, formatNumber } from '@/lib/format';
import { t } from '@/lib/i18n';
import { useApi, useApiMutation, useListQuery } from '@/lib/query';
import { useForm } from '@/lib/useForm';
import { fe, API, downloadUrl, qs, range, type CommandRow } from '../api';

const URL_ = `${API}/command-log`;
interface Stats { total: number; last_24h: number; failed_24h: number; simulated: number; real: number; top_commands: { command: string; n: number; failed: number }[]; oldest: string | null }

export default function CommandLog() {
  const list = useListQuery<CommandRow>(URL_, { perPage: 25, simulated: '', failed: '', from: '', to: '', sort: 'id', order: 'desc' });
  const stats = useApi<Stats>(`${URL_}/stats`);
  const [row, setRow] = useState<CommandRow | null>(null);
  const [prune, setPrune] = useState(false);
  const detail = useApi<CommandRow>(row ? `${URL_}/${row.id}` : null);
  const p = list.params;
  const exportUrl = `${URL_}/export${qs({ search: p.search, simulated: String(p.simulated ?? ''), failed: String(p.failed ?? ''), from: String(p.from ?? ''), to: String(p.to ?? ''), sort: p.sort, order: p.order })}`;
  const s = stats.data;
  const columns: Column<CommandRow>[] = [
    { key: 'created_at', header: t('Waktu', 'Time'), sortable: true, width: '150px', render: (r) => formatDateTime(r.created_at) },
    { key: 'command', header: t('Perintah', 'Command'), sortable: true, primary: true, render: (r) => <span className="font-mono text-xs">{r.line || r.command}</span> },
    { key: 'ok', header: 'Status', render: (r) => <div className="flex flex-wrap gap-1.5"><Badge size="sm" tone={r.ok ? 'success' : 'danger'} dot>{r.ok ? t('Berhasil', 'OK') : t(`Gagal (${r.exit_code ?? '?'})`, `Failed (${r.exit_code ?? '?'})`)}</Badge>{r.simulated && <Badge size="sm" tone="warning">{t('Simulasi', 'Simulated')}</Badge>}</div> },
    { key: 'account_username', header: t('Akun', 'Account'), hideBelowLg: true, render: (r) => r.account_username ?? '—' },
    { key: 'duration_ms', header: t('Durasi', 'Duration'), sortable: true, align: 'right', hideBelowLg: true, render: (r) => `${r.duration_ms} ms` },
  ];
  const d = detail.data ?? row;
  return (
    <div className="grid gap-6">
      <PageHeader icon={Terminal} title={t('Log perintah sistem', 'System command log')} description={t('Semua perintah yang dijalankan panel di server, nyata atau simulasi. Berguna untuk mencari penyebab masalah.', 'Every command the panel runs on the server, real or simulated. Handy when troubleshooting.')}
        actions={<><Button variant="outline" icon={Download} onClick={() => downloadUrl(exportUrl)}>{t('Ekspor CSV', 'Export CSV')}</Button><Button variant="outline" icon={Trash2} onClick={() => setPrune(true)}>{t('Bersihkan', 'Clean up')}</Button></>} />
      <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        <StatCard loading={!s} label={t('Total perintah', 'Total commands')} icon={Terminal} value={s ? formatNumber(s.total) : ''} hint={s?.oldest ? t(`sejak ${formatDateTime(s.oldest)}`, `since ${formatDateTime(s.oldest)}`) : undefined} />
        <StatCard loading={!s} label={t('24 jam terakhir', 'Last 24 hours')} icon={Clock} tone="info" value={s ? formatNumber(s.last_24h) : ''} />
        <StatCard loading={!s} label={t('Gagal 24 jam', 'Failed 24 hours')} icon={CircleX} tone={s && s.failed_24h > 0 ? 'danger' : 'success'} value={s ? formatNumber(s.failed_24h) : ''} />
        <StatCard loading={!s} label={t('Nyata / simulasi', 'Real / simulated')} icon={FlaskConical} tone="warning" value={s ? `${formatNumber(s.real)} / ${formatNumber(s.simulated)}` : ''} />
      </div>
      <DataTable list={list} columns={columns} searchable searchPlaceholder={t('Cari perintah atau keluaran…', 'Search commands or output…')} onRowClick={setRow}
        toolbar={
          <Toolbar>
            <Select aria-label={t('Jenis', 'Type')} selectSize="sm" value={String(p.simulated ?? '')} onChange={(e) => list.setParams({ simulated: e.target.value })}
              options={[{ value: '', label: t('Nyata + simulasi', 'Real + simulated') }, { value: '0', label: t('Hanya nyata', 'Real only') }, { value: '1', label: t('Hanya simulasi', 'Simulated only') }]} />
            <Select aria-label="Status" selectSize="sm" value={String(p.failed ?? '')} onChange={(e) => list.setParams({ failed: e.target.value })}
              options={[{ value: '', label: t('Semua hasil', 'All results') }, { value: '1', label: t('Hanya yang gagal', 'Failed only') }, { value: '0', label: t('Hanya berhasil', 'Successful only') }]} />
            <label className="flex items-center gap-1.5 text-xs text-fg-muted">{t('Dari', 'From')}<Input type="date" inputSize="sm" value={String(p.from ?? '')} onChange={(e) => list.setParams({ from: e.target.value })} /></label>
            <label className="flex items-center gap-1.5 text-xs text-fg-muted">{t('Sampai', 'To')}<Input type="date" inputSize="sm" value={String(p.to ?? '')} onChange={(e) => list.setParams({ to: e.target.value })} /></label>
            <ToolbarSpacer />
          </Toolbar>
        }
        empty={{ icon: Terminal, title: t('Belum ada perintah', 'No commands yet'), description: t('Setiap perintah sistem yang dijalankan panel akan tercatat di sini.', 'Every system command the panel runs is recorded here.') }} />
      {s && s.top_commands.length > 0 && (
        <Card><CardContent>
          <h2 className="mb-3 text-sm font-semibold">{t('Perintah paling sering', 'Most used commands')}</h2>
          <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {s.top_commands.map((c) => (
              <li key={c.command} className="flex items-center justify-between gap-2 rounded-lg bg-surface-2 px-3 py-2 text-sm"><span className="truncate font-mono text-xs">{c.command}</span>
                <span className="shrink-0 tabular-nums text-fg-muted">{formatNumber(c.n)}{c.failed > 0 && <span className="text-danger"> · {formatNumber(c.failed)} {t('gagal', 'failed')}</span>}</span></li>
            ))}
          </ul>
        </CardContent></Card>
      )}
      <Sheet open={!!row} onOpenChange={(o) => !o && setRow(null)} size="lg" title={d?.command ?? ''} description={d ? formatDateTime(d.created_at) : undefined}>
        {d && (
          <div className="grid gap-4">
            <Card><CardContent><KeyValueList dense items={[
              { label: 'Status', value: <Badge size="sm" tone={d.ok ? 'success' : 'danger'} dot>{d.ok ? t('Berhasil', 'OK') : t('Gagal', 'Failed')}</Badge> },
              { label: t('Kode keluar', 'Exit code'), value: d.exit_code, mono: true },
              { label: t('Mode', 'Mode'), value: d.simulated ? t('Simulasi', 'Simulated') : t('Nyata', 'Real') },
              { label: t('Durasi', 'Duration'), value: `${d.duration_ms} ms` },
              { label: t('Akun', 'Account'), value: d.account_username },
            ]} /></CardContent></Card>
            <CodeBlock title={t('Perintah', 'Command')} code={d.line || d.command} wrap />
            <CodeBlock title={t('Keluaran', 'Output')} code={d.output || t('(tidak ada keluaran)', '(no output)')} wrap maxHeight="360px" />
          </div>
        )}
      </Sheet>
      {prune && <PruneDialog onClose={() => setPrune(false)} />}
    </div>
  );
}

function PruneDialog({ onClose }: { onClose: () => void }) {
  const form = useForm({ days: 30 }, { validate: (v) => ({ days: range(v.days, 1, 3650) }) });
  const prune = useApiMutation<number, { ok: boolean; deleted: number; message?: string }>({
    fn: (days) => api(`${URL_}${qs({ olderThanDays: days })}`, { method: 'DELETE' }), invalidate: [URL_],
    success: (r) => ({ id: `Berhasil menghapus ${r.deleted} catatan`, en: `Deleted ${r.deleted} entries` }), errorToast: false,
  });
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} icon={Trash2} danger title={t('Bersihkan log perintah', 'Clean up the command log')} submitLabel={t('Hapus', 'Delete')} submitting={form.submitting}
      onSubmit={form.handleSubmit(async (v) => { await prune.mutateAsync(Number(v.days)); onClose(); })}>
      <FormField label={t('Hapus yang lebih lama dari', 'Delete entries older than')} hint={t('Catatan yang dihapus tidak bisa dikembalikan.', 'Deleted entries cannot be recovered.')} error={fe(form.errors.days)}>
        <Input type="number" min={1} max={3650} suffix={t('hari', 'days')} autoFocus {...form.bind('days')} />
      </FormField>
    </FormDialog>
  );
}
