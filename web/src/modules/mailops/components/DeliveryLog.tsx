import { ArrowDownLeft, ArrowUpRight, Inbox, Info, RefreshCw, Repeat2, Send } from 'lucide-react';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import {
  Alert, Badge, Button, DataTable, Input, KeyValueList, Select, Sheet, Skeleton, type Column,
} from '@/components/ui';
import { formatBytes, formatDateTime, formatNumber } from '@/lib/format';
import { t } from '@/lib/i18n';
import { useApi, useListQuery } from '@/lib/query';
import { cn } from '@/lib/utils';
import { DELIVERY_STATUSES, deliveryLabel, directionLabel, type Delivery, type DeliverySummary } from '../api';
import { DeliveryBadge, EmailText, msgText } from './common';

interface AccountOption { id: number; username: string; primary_domain?: string }

function useAccountOptions(enabled: boolean) {
  const q = useApi<{ items: AccountOption[] }>(enabled ? '/api/admin/accounts' : null, { params: { perPage: 200, sort: 'username', order: 'asc' } });
  return q.data?.items ?? [];
}

const DIR_ICON = { inbound: ArrowDownLeft, outbound: ArrowUpRight, local: Repeat2 } as const;

/**
 * Searchable delivery log used by the hosting page (one account) and the admin page (all accounts in scope).
 * `base` = list endpoint; `detailBase` (hosting only) = endpoint for a single row incl. related recipients.
 */
export function DeliveryLog({
  base, detailBase, admin, onRefreshLog, refreshing, accountId,
}: {
  base: string; detailBase?: string; admin?: boolean; onRefreshLog?: () => void; refreshing?: boolean; accountId?: number;
}) {
  // Admin links such as "View account deliveries" pass ?account_id= (and optionally ?status=).
  const [urlParams] = useSearchParams();
  const list = useListQuery<Delivery>(base, {
    perPage: 25, order: 'desc', status: urlParams.get('status') ?? '', direction: '', domain: '', from: '', to: '',
    account_id: admin ? (urlParams.get('account_id') ?? '') : '',
  });
  const accounts = useAccountOptions(!!admin);
  const [open, setOpen] = useState<Delivery | null>(null);
  const summary = ((list.data as unknown as { summary?: DeliverySummary } | undefined)?.summary) ?? null;
  const selected = String(list.params.status || '').split(',').filter(Boolean);
  const dirty = !!(selected.length || list.params.direction || list.params.domain || list.params.from || list.params.to || list.params.account_id || list.params.search);

  const toggleStatus = (s: string) => {
    const next = selected.includes(s) ? selected.filter((x) => x !== s) : [...selected, s];
    list.setParams({ status: next.join(',') });
  };

  const columns: Column<Delivery>[] = [
    { key: 'time', header: t('Waktu', 'Time'), width: '150px', render: (d) => <span className="whitespace-nowrap tabular-nums">{formatDateTime(d.time)}</span> },
    {
      key: 'from', header: t('Dari', 'From'), primary: true,
      render: (d) => <EmailText value={d.from} className="font-medium" />,
    },
    { key: 'to', header: t('Ke', 'To'), render: (d) => <EmailText value={d.to} /> },
    {
      key: 'direction', header: t('Arah', 'Direction'), hideBelowLg: true,
      render: (d) => {
        const Icon = DIR_ICON[d.direction as keyof typeof DIR_ICON] ?? Send;
        return <span className="inline-flex items-center gap-1.5 text-fg-muted"><Icon className="size-3.5" aria-hidden />{directionLabel(d.direction)}</span>;
      },
    },
    { key: 'status', header: t('Status', 'Status'), render: (d) => <DeliveryBadge status={d.status} /> },
    {
      key: 'reason', header: t('Keterangan', 'Details'), hideBelowLg: true,
      render: (d) => (d.hint ? <span className="line-clamp-2 max-w-sm [overflow-wrap:anywhere] text-fg-muted">{msgText(d.hint)}</span> : d.reason ? <span className="line-clamp-2 max-w-sm [overflow-wrap:anywhere] text-fg-subtle">{d.reason}</span> : <span className="text-fg-subtle">—</span>),
    },
  ];

  return (
    <div className="grid gap-4">
      {summary && (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5" role="group" aria-label={t('Saring menurut status', 'Filter by status')}>
          {DELIVERY_STATUSES.map((s) => {
            const on = selected.includes(s);
            return (
              <button
                key={s}
                type="button"
                aria-pressed={on}
                onClick={() => toggleStatus(s)}
                className={cn(
                  'flex flex-col items-start gap-0.5 rounded-xl border bg-surface px-3.5 py-2.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary',
                  on ? 'border-primary bg-primary-soft' : 'border-line hover:bg-surface-2',
                )}
              >
                <span className="text-xs font-medium text-fg-muted">{deliveryLabel(s)}</span>
                <span className="text-xl font-bold tabular-nums text-fg">{formatNumber(summary[s as keyof DeliverySummary] ?? 0)}</span>
              </button>
            );
          })}
        </div>
      )}

      <DataTable
        list={list}
        columns={columns}
        searchable
        searchPlaceholder={t('Cari pengirim, penerima, atau alasan…', 'Search sender, recipient or reason…')}
        onRowClick={setOpen}
        caption={t('Riwayat pengiriman email', 'Email delivery history')}
        toolbar={
          <>
            <div className="w-full sm:w-40">
              <Select
                aria-label={t('Arah', 'Direction')}
                selectSize="md"
                value={String(list.params.direction ?? '')}
                onChange={(e) => list.setParams({ direction: e.target.value })}
                options={[
                  { value: '', label: t('Semua arah', 'All directions') },
                  { value: 'outbound', label: t('Keluar', 'Outgoing') },
                  { value: 'inbound', label: t('Masuk', 'Incoming') },
                  { value: 'local', label: t('Antar kotak surat', 'Local') },
                ]}
              />
            </div>
            <div className="w-full sm:w-36">
              <Input aria-label={t('Domain', 'Domain')} placeholder={t('Domain…', 'Domain…')} value={String(list.params.domain ?? '')} onChange={(e) => list.setParams({ domain: e.target.value.trim() })} />
            </div>
            {admin && (
              <div className="w-full sm:w-48">
                <Select
                  aria-label={t('Akun hosting', 'Hosting account')}
                  value={String(list.params.account_id ?? '')}
                  onChange={(e) => list.setParams({ account_id: e.target.value })}
                  options={[{ value: '', label: t('Semua akun', 'All accounts') }, ...accounts.map((a) => ({ value: String(a.id), label: a.username }))]}
                />
              </div>
            )}
            <div className="grid w-full grid-cols-[1fr_auto_1fr] items-center gap-2 sm:w-[19.5rem]">
              <Input type="date" aria-label={t('Dari tanggal', 'From date')} value={String(list.params.from ?? '')} max={String(list.params.to || '') || undefined} onChange={(e) => list.setParams({ from: e.target.value })} />
              <span className="text-fg-subtle" aria-hidden>–</span>
              <Input type="date" aria-label={t('Sampai tanggal', 'To date')} value={String(list.params.to ?? '')} min={String(list.params.from || '') || undefined} onChange={(e) => list.setParams({ to: e.target.value })} />
            </div>
            {dirty && (
              <Button variant="ghost" size="sm" onClick={() => list.setParams({ status: '', direction: '', domain: '', from: '', to: '', account_id: '', search: '' })}>
                {t('Hapus filter', 'Clear filters')}
              </Button>
            )}
            <Button variant="outline" size="sm" icon={RefreshCw} loading={list.isFetching || refreshing} onClick={() => (onRefreshLog ? onRefreshLog() : void list.refetch())}>
              {onRefreshLog ? t('Baca log terbaru', 'Read latest log') : t('Muat ulang', 'Refresh')}
            </Button>
          </>
        }
        empty={{
          icon: Inbox,
          title: dirty ? t('Tidak ada pengiriman yang cocok', 'No deliveries match') : t('Belum ada riwayat pengiriman', 'No delivery history yet'),
          description: dirty
            ? t('Coba ubah atau hapus filter di atas.', 'Try changing or clearing the filters above.')
            : t('Setiap email yang dikirim atau diterima domain Anda akan muncul di sini beserta statusnya.', 'Every email your domains send or receive shows up here with its status.'),
        }}
      />
      <DeliverySheet row={open} detailBase={detailBase} accountId={accountId} onClose={() => setOpen(null)} />
    </div>
  );
}

function DeliverySheet({ row, detailBase, onClose }: { row: Delivery | null; detailBase?: string; accountId?: number; onClose: () => void }) {
  const detail = useApi<Delivery>(row && detailBase ? `${detailBase}/${row.id}` : null);
  const d = detail.data ?? row;
  return (
    <Sheet open={!!row} onOpenChange={(v) => !v && onClose()} title={t('Detail pengiriman', 'Delivery details')} description={d ? `ID ${d.queue_id}` : undefined} size="lg">
      {d && (
        <div className="grid gap-5">
          <div className="flex flex-wrap items-center gap-2">
            <DeliveryBadge status={d.status} />
            <Badge tone="neutral">{directionLabel(d.direction)}</Badge>
            {d.attempts > 1 && <Badge tone="warning">{t(`${d.attempts} kali percobaan`, `${d.attempts} attempts`)}</Badge>}
          </div>
          {d.hint && (
            <Alert tone={d.status === 'sent' ? 'success' : d.status === 'deferred' ? 'warning' : 'danger'} icon={Info} title={t('Apa artinya?', 'What does this mean?')}>
              {msgText(d.hint)}
            </Alert>
          )}
          <KeyValueList
            dense
            items={[
              { label: t('Waktu', 'Time'), value: formatDateTime(d.time) },
              { label: t('Dari', 'From'), value: d.from || '—', mono: true, copy: d.from || undefined },
              { label: t('Ke', 'To'), value: d.to || '—', mono: true, copy: d.to || undefined },
              { label: t('Alamat asli', 'Original recipient'), value: d.orig_to, mono: true, hidden: !d.orig_to },
              { label: t('Server tujuan', 'Relay'), value: d.relay || '—', mono: true },
              { label: t('Waktu tunda', 'Delay'), value: d.delay != null ? `${d.delay} ${t('detik', 'sec')}` : '—' },
              { label: t('Ukuran', 'Size'), value: d.size != null ? formatBytes(d.size) : '—' },
              { label: t('Kode status', 'Status code'), value: d.dsn || '—', mono: true },
              { label: 'Message-ID', value: d.message_id || '—', mono: true, copy: d.message_id || undefined, hidden: !d.message_id },
            ]}
          />
          {d.reason && (
            <div className="grid gap-1.5">
              <h3 className="text-sm font-semibold text-fg">{t('Pesan dari server', 'Server message')}</h3>
              <pre className="whitespace-pre-wrap break-words rounded-lg border border-line bg-surface-2 p-3 font-mono text-xs text-fg-muted">{d.reason}</pre>
            </div>
          )}
          {detailBase && detail.isLoading && <Skeleton className="h-16 w-full" />}
          {!!d.related?.length && (
            <div className="grid gap-2">
              <h3 className="text-sm font-semibold text-fg">{t('Penerima lain dari email yang sama', 'Other recipients of the same email')}</h3>
              <ul className="grid gap-1.5">
                {d.related.map((r) => (
                  <li key={r.id} className="flex items-center justify-between gap-3 rounded-lg border border-line px-3 py-2 text-sm">
                    <EmailText value={r.to} className="min-w-0" />
                    <DeliveryBadge status={r.status} />
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </Sheet>
  );
}

