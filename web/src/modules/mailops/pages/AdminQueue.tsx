import { ChevronDown, Eye, Inbox, Pause, Play, RefreshCw, Repeat, Send, Trash2, Zap } from 'lucide-react';
import { useState } from 'react';
import {
  Alert, Badge, Button, CodeBlock, DataTable, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger, ErrorState,
  Input, KeyValueList, PageHeader, Select, Sheet, Skeleton, Tabs, TabsList, TabsTrigger, confirm, type Column,
} from '@/components/ui';
import { formatBytes, formatDateTime, formatDuration, formatNumber } from '@/lib/format';
import { t, type Msg } from '@/lib/i18n';
import { useApi, useApiMutation, useListQuery } from '@/lib/query';
import { EmailText } from '../components/common';

interface QueueItem {
  queue_id: string; queue: string; arrival: string; age_s: number; size: number; sender: string;
  recipients: { address: string; reason: string | null }[]; recipient_count: number; reason: string | null;
}
interface QueueDetail {
  queue_id: string; headers: { name: string; value: string }[]; body: string; truncated: boolean; envelope: unknown; size: number; item: QueueItem | null;
}
type Action = 'delete' | 'hold' | 'release' | 'requeue' | 'deliver';
interface ActionResult { done: string[]; failed: { queue_id: string; error: Msg | string }[]; matched?: number }

const QUEUES = ['all', 'deferred', 'active', 'incoming', 'hold', 'maildrop', 'corrupt'] as const;
function queueLabel(q: string): string {
  switch (q) {
    case 'all': return t('Semua', 'All');
    case 'deferred': return t('Tertunda', 'Deferred');
    case 'active': return t('Sedang diproses', 'Active');
    case 'incoming': return t('Baru masuk', 'Incoming');
    case 'hold': return t('Ditahan', 'On hold');
    case 'maildrop': return t('Maildrop', 'Maildrop');
    case 'corrupt': return t('Rusak', 'Corrupt');
    default: return q;
  }
}
function actionLabel(a: Action): string {
  return a === 'delete' ? t('Hapus', 'Delete') : a === 'hold' ? t('Tahan', 'Hold') : a === 'release' ? t('Lepas', 'Release') : a === 'requeue' ? t('Antre ulang', 'Requeue') : t('Kirim sekarang', 'Deliver now');
}

export default function AdminQueue() {
  const list = useListQuery<QueueItem>('/api/admin/mail/queue', { perPage: 25, queue: 'all', domain: '', sort: 'arrival', order: 'desc' });
  const counts = ((list.data as unknown as { counts?: Record<string, number> } | undefined)?.counts) ?? {};
  const [view, setView] = useState<string | null>(null);

  const act = useApiMutation<{ action: Action; ids?: string[]; matching?: { queue?: string; search?: string; domain?: string } }, ActionResult>({
    url: '/api/admin/mail/queue/actions',
    invalidate: ['/api/admin/mail/queue', '/api/admin/mail/overview'],
    success: (r, v) => {
      const verb = { delete: ['menghapus', 'deleted'], hold: ['menahan', 'held'], release: ['melepas', 'released'], requeue: ['mengantre ulang', 'requeued'], deliver: ['mengirim ulang', 'sent for delivery'] }[v.action];
      const failed = r.failed.length ? { id: `, ${r.failed.length} gagal`, en: `, ${r.failed.length} failed` } : { id: '', en: '' };
      return r.done.length
        ? { id: `Berhasil ${verb[0]} ${r.done.length} email${failed.id}`, en: `${r.done.length} message(s) ${verb[1]} successfully${failed.en}` }
        : { id: `Tidak ada email yang diproses${failed.id}`, en: `No messages were processed${failed.en}` };
    },
  });
  const flush = useApiMutation<void, { ok: boolean; delivered: number | null }>({
    url: '/api/admin/mail/queue/flush', body: () => ({}),
    invalidate: ['/api/admin/mail/queue', '/api/admin/mail/overview'],
    success: (r) => ({ id: `Berhasil memproses antrean${r.delivered != null ? `: ${r.delivered} terkirim` : ''}`, en: `Queue processed${r.delivered != null ? `: ${r.delivered} delivered` : ''}` }),
  });
  const purge = useApiMutation<{ queue: 'deferred' | 'hold' | 'all'; confirm: true }, { ok: boolean; removed: number | null }>({
    url: '/api/admin/mail/queue/purge',
    invalidate: ['/api/admin/mail/queue', '/api/admin/mail/overview'],
    success: (r) => ({ id: `Berhasil mengosongkan antrean${r.removed != null ? `: ${r.removed} email dihapus` : ''}`, en: `Queue emptied${r.removed != null ? `: ${r.removed} messages removed` : ''}` }),
  });

  const runAction = async (action: Action, ids: string[], clear?: () => void) => {
    if (!ids.length) return;
    if (action === 'delete') {
      const ok = await confirm({
        title: t(`Hapus ${ids.length} email dari antrean?`, `Delete ${ids.length} message(s) from the queue?`),
        description: t('Email yang dihapus tidak akan pernah terkirim dan tidak bisa dikembalikan.', 'Deleted messages will never be delivered and cannot be recovered.'),
        danger: true, confirmLabel: t('Hapus', 'Delete'),
      });
      if (!ok) return;
    }
    await act.mutateAsync({ action, ids });
    clear?.();
  };

  const runMatching = async (action: Action) => {
    const matching = { queue: String(list.params.queue || 'all'), search: list.params.search || undefined, domain: String(list.params.domain || '') || undefined };
    const ok = await confirm({
      title: t(`${actionLabel(action)} semua ${formatNumber(list.total)} email hasil filter?`, `${actionLabel(action)} all ${formatNumber(list.total)} filtered messages?`),
      description: action === 'delete'
        ? t('Semua email yang cocok dengan filter saat ini akan dihapus permanen, termasuk yang tidak tampil di halaman ini.', 'Every message that matches the current filter is deleted permanently, including those not shown on this page.')
        : t('Berlaku untuk semua email yang cocok dengan filter saat ini, termasuk yang tidak tampil di halaman ini.', 'Applies to every message that matches the current filter, including those not shown on this page.'),
      danger: action === 'delete', confirmLabel: actionLabel(action),
      typeToConfirm: action === 'delete' && list.total > 20 ? String(list.total) : undefined,
    });
    if (ok) await act.mutateAsync({ action, matching });
  };

  const columns: Column<QueueItem>[] = [
    { key: 'queue_id', header: 'ID', mono: true, render: (m) => <span className="font-mono text-xs">{m.queue_id}</span> },
    { key: 'sender', header: t('Pengirim', 'Sender'), primary: true, sortable: true, render: (m) => (m.sender ? <EmailText value={m.sender} /> : <span className="text-fg-subtle">{t('(kosong, pesan pantulan)', '(empty, bounce message)')}</span>) },
    {
      key: 'recipients', header: t('Penerima', 'Recipients'),
      render: (m) => (
        <div className="min-w-0">
          <div><EmailText value={m.recipients[0]?.address} /></div>
          {m.recipient_count > 1 && <div className="text-xs text-fg-subtle">{t(`+${m.recipient_count - 1} lainnya`, `+${m.recipient_count - 1} more`)}</div>}
        </div>
      ),
    },
    { key: 'queue', header: t('Antrean', 'Queue'), render: (m) => <Badge tone={m.queue === 'hold' ? 'info' : m.queue === 'deferred' ? 'warning' : m.queue === 'corrupt' ? 'danger' : 'neutral'}>{queueLabel(m.queue)}</Badge> },
    { key: 'reason', header: t('Alasan', 'Reason'), hideBelowLg: true, render: (m) => <span className="line-clamp-2 text-xs text-fg-muted">{m.reason || m.recipients.find((r) => r.reason)?.reason || '—'}</span> },
    { key: 'size', header: t('Ukuran', 'Size'), sortable: true, align: 'right', hideOnMobile: true, render: (m) => formatBytes(m.size) },
    { key: 'arrival', header: t('Lama antre', 'Age'), sortable: true, hideOnMobile: true, render: (m) => (<span className="whitespace-nowrap" title={formatDateTime(m.arrival)}>{formatDuration(m.age_s)}</span>) },
  ];

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={Inbox}
        title={t('Antrean email', 'Mail queue')}
        description={t('Email yang menunggu dikirim. Tahan, lepas, antre ulang atau hapus email yang bermasalah.', 'Messages waiting to be sent. Hold, release, requeue or delete problem messages.')}
        actions={
          <>
            <Button variant="outline" icon={RefreshCw} loading={list.isFetching && !list.isLoading} onClick={() => void list.refetch()}>{t('Segarkan', 'Refresh')}</Button>
            <Button
              icon={Zap}
              loading={flush.isPending}
              onClick={() => void confirm({
                title: t('Coba kirim ulang semua antrean sekarang?', 'Try to deliver the whole queue now?'),
                description: t('Server akan mencoba mengirim ulang semua email tertunda tanpa menunggu jadwal berikutnya.', 'The server retries every deferred message right away instead of waiting for the next schedule.'),
                confirmLabel: t('Kirim sekarang', 'Deliver now'),
                onConfirm: () => flush.mutateAsync(),
              })}
            >
              {t('Proses antrean', 'Flush queue')}
            </Button>
          </>
        }
      />

      <Tabs value={String(list.params.queue || 'all')} onValueChange={(v) => list.setParams({ queue: v })}>
        <TabsList variant="pills" className="flex-wrap">
          {QUEUES.map((q) => (
            <TabsTrigger key={q} value={q} count={counts[q] ?? (q === 'all' ? counts.total : undefined)}>{queueLabel(q)}</TabsTrigger>
          ))}
        </TabsList>
      </Tabs>

      <DataTable
        list={list}
        columns={columns}
        rowKey={(m) => m.queue_id}
        searchable
        searchPlaceholder={t('Cari pengirim, penerima atau ID…', 'Search sender, recipient or ID…')}
        selectable
        onRowClick={(m) => setView(m.queue_id)}
        toolbar={
          <div className="flex flex-wrap items-center gap-2">
            <div className="w-full sm:w-44"><Input placeholder={t('Domain…', 'Domain…')} aria-label={t('Filter domain', 'Domain filter')} value={String(list.params.domain || '')} onChange={(e) => list.setParams({ domain: e.target.value })} /></div>
            <div className="w-full sm:w-48"><Select
              aria-label={t('Urutkan', 'Sort')}
              value={`${list.params.sort}:${list.params.order}`}
              onChange={(e) => { const [s, o] = e.target.value.split(':'); list.setParams({ sort: s, order: o as 'asc' | 'desc' }); }}
              options={[
                { value: 'arrival:desc', label: t('Terbaru dulu', 'Newest first') },
                { value: 'arrival:asc', label: t('Terlama dulu', 'Oldest first') },
                { value: 'size:desc', label: t('Terbesar dulu', 'Largest first') },
                { value: 'sender:asc', label: t('Pengirim A–Z', 'Sender A–Z') },
              ]}
            /></div>
            {list.total > 0 && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" iconRight={ChevronDown} loading={act.isPending}>{t(`Semua ${formatNumber(list.total)} hasil`, `All ${formatNumber(list.total)} results`)}</Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem icon={Send} onSelect={() => void runMatching('deliver')}>{t('Kirim sekarang', 'Deliver now')}</DropdownMenuItem>
                  <DropdownMenuItem icon={Pause} onSelect={() => void runMatching('hold')}>{t('Tahan', 'Hold')}</DropdownMenuItem>
                  <DropdownMenuItem icon={Play} onSelect={() => void runMatching('release')}>{t('Lepas', 'Release')}</DropdownMenuItem>
                  <DropdownMenuItem icon={Repeat} onSelect={() => void runMatching('requeue')}>{t('Antre ulang', 'Requeue')}</DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem icon={Trash2} danger onSelect={() => void runMatching('delete')}>{t('Hapus semua hasil', 'Delete all results')}</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        }
        bulkActions={[
          { label: t('Kirim sekarang', 'Deliver now'), icon: Send, onSelect: (rows, clear) => void runAction('deliver', rows.map((r) => r.queue_id), clear) },
          { label: t('Tahan', 'Hold'), icon: Pause, onSelect: (rows, clear) => void runAction('hold', rows.map((r) => r.queue_id), clear) },
          { label: t('Lepas', 'Release'), icon: Play, onSelect: (rows, clear) => void runAction('release', rows.map((r) => r.queue_id), clear) },
          { label: t('Hapus', 'Delete'), icon: Trash2, danger: true, onSelect: (rows, clear) => void runAction('delete', rows.map((r) => r.queue_id), clear) },
        ]}
        rowActions={(m) => [
          { label: t('Lihat isi', 'View message'), icon: Eye, onSelect: () => setView(m.queue_id) },
          { label: t('Kirim sekarang', 'Deliver now'), icon: Send, onSelect: () => void runAction('deliver', [m.queue_id]), separator: true },
          m.queue === 'hold'
            ? { label: t('Lepas', 'Release'), icon: Play, onSelect: () => void runAction('release', [m.queue_id]) }
            : { label: t('Tahan', 'Hold'), icon: Pause, onSelect: () => void runAction('hold', [m.queue_id]) },
          { label: t('Antre ulang', 'Requeue'), icon: Repeat, onSelect: () => void runAction('requeue', [m.queue_id]) },
          { label: t('Hapus', 'Delete'), icon: Trash2, danger: true, separator: true, onSelect: () => void runAction('delete', [m.queue_id]) },
        ]}
        empty={{
          icon: Inbox,
          title: t('Antrean kosong', 'The queue is empty'),
          description: t('Bagus: semua email sudah terkirim. Email yang tertunda akan muncul di sini.', 'Good news: every message was delivered. Delayed messages will show up here.'),
        }}
      />

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-danger/30 bg-danger-soft px-4 py-3">
        <div className="text-sm text-fg">
          <strong>{t('Kosongkan antrean', 'Empty the queue')}</strong>
          <span className="ml-2 text-fg-muted">{t('Menghapus seluruh email di satu jenis antrean. Tidak bisa dibatalkan.', 'Deletes every message in one kind of queue. Cannot be undone.')}</span>
        </div>
        <div className="flex flex-wrap gap-2">
          {(['deferred', 'hold', 'all'] as const).map((q) => (
            <Button
              key={q}
              size="sm"
              variant="danger-outline"
              icon={Trash2}
              onClick={() => void confirm({
                title: q === 'all' ? t('Kosongkan SELURUH antrean?', 'Empty the ENTIRE queue?') : t(`Kosongkan antrean “${queueLabel(q)}”?`, `Empty the “${queueLabel(q)}” queue?`),
                description: t('Semua email di dalamnya dihapus permanen dan tidak akan terkirim. Tindakan ini tidak bisa dibatalkan.', 'Every message in it is deleted permanently and will never be delivered. This cannot be undone.'),
                danger: true, confirmLabel: t('Kosongkan', 'Empty'), typeToConfirm: 'KOSONGKAN',
                onConfirm: () => purge.mutateAsync({ queue: q, confirm: true }),
              })}
            >
              {q === 'all' ? t('Semua', 'All') : queueLabel(q)}
            </Button>
          ))}
        </div>
      </div>

      <MessageSheet id={view} onClose={() => setView(null)} onAction={(a, id) => runAction(a, [id]).then(() => { if (a === 'delete') setView(null); })} />
    </div>
  );
}

function MessageSheet({ id, onClose, onAction }: { id: string | null; onClose: () => void; onAction: (a: Action, id: string) => Promise<void> | void }) {
  const q = useApi<QueueDetail>(id ? `/api/admin/mail/queue/${id}` : null, { staleTime: 0 });
  const d = q.data;
  return (
    <Sheet
      open={!!id}
      onOpenChange={(v) => { if (!v) onClose(); }}
      title={t('Isi email di antrean', 'Queued message')}
      description={id ?? undefined}
      size="xl"
      footer={d && id ? (
        <div className="flex flex-wrap gap-2">
          <Button icon={Send} variant="outline" onClick={() => void onAction('deliver', id)}>{t('Kirim sekarang', 'Deliver now')}</Button>
          {d.item?.queue === 'hold'
            ? <Button icon={Play} variant="outline" onClick={() => void onAction('release', id)}>{t('Lepas', 'Release')}</Button>
            : <Button icon={Pause} variant="outline" onClick={() => void onAction('hold', id)}>{t('Tahan', 'Hold')}</Button>}
          <Button icon={Trash2} variant="danger-outline" onClick={() => void onAction('delete', id)}>{t('Hapus', 'Delete')}</Button>
        </div>
      ) : undefined}
    >
      {q.isLoading ? (
        <div className="grid gap-3"><Skeleton className="h-8" /><Skeleton className="h-40" /><Skeleton className="h-56" /></div>
      ) : q.error || !d ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        <div className="grid gap-5">
          <Alert tone="info" icon={false}>{t('Membuka isi email dicatat di log audit.', 'Opening a message is recorded in the audit log.')}</Alert>
          {d.item && (
            <KeyValueList
              columns={2}
              dense
              items={[
                { label: t('Pengirim', 'Sender'), value: d.item.sender || '—', mono: true },
                { label: t('Antrean', 'Queue'), value: queueLabel(d.item.queue) },
                { label: t('Penerima', 'Recipients'), value: d.item.recipients.map((r) => r.address).join(', ') || '—', mono: true },
                { label: t('Ukuran', 'Size'), value: formatBytes(d.size) },
                { label: t('Masuk antrean', 'Arrived'), value: formatDateTime(d.item.arrival) },
                { label: t('Alasan tertunda', 'Reason delayed'), value: d.item.reason || d.item.recipients.find((r) => r.reason)?.reason || '—' },
              ]}
            />
          )}
          <div>
            <h4 className="mb-2 text-sm font-semibold text-fg">{t('Header', 'Headers')}</h4>
            <div className="overflow-x-auto rounded-lg border border-line bg-surface-2">
              <table className="w-full text-xs">
                <tbody>
                  {d.headers.map((h, i) => (
                    <tr key={i} className="border-b border-line last:border-0 align-top">
                      <th className="whitespace-nowrap px-3 py-1.5 text-left font-semibold text-fg-muted">{h.name}</th>
                      <td className="break-all px-3 py-1.5 font-mono text-fg">{h.value}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          <div>
            <h4 className="mb-2 text-sm font-semibold text-fg">{t('Isi pesan', 'Message body')}</h4>
            <CodeBlock code={d.body || t('(kosong)', '(empty)')} maxHeight="20rem" wrap />
            {d.truncated && <p className="mt-1 text-xs text-fg-subtle">{t('Hanya 64 KB pertama yang ditampilkan.', 'Only the first 64 KB are shown.')}</p>}
          </div>
        </div>
      )}
    </Sheet>
  );
}
