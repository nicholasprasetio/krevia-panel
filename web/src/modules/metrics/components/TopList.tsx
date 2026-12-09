import { SearchX } from 'lucide-react';
import { useEffect } from 'react';
import { Badge, DataTable, Progress, type Column } from '@/components/ui';
import { formatBytes, formatDateTime, formatNumber, formatPercent } from '@/lib/format';
import { t } from '@/lib/i18n';
import { useListQuery } from '@/lib/query';
import type { TopItem } from '../api';

export type TopKind = 'page' | 'referrer' | 'browser' | 'os' | 'device' | 'status' | 'bot' | 'ip' | 'not-found';

/** Ranked list of one visitor dimension (pages, referrers, browsers, ...). */
export default function TopList({ base, kind, range, domain }: { base: string; kind: TopKind; range: string; domain: string }) {
  const notFound = kind === 'not-found';
  const url = notFound ? `${base}/visitors/not-found` : `${base}/visitors/top`;
  const list = useListQuery<TopItem>(url, { perPage: 10, sort: 'hits', order: 'desc', range, domain, ...(notFound ? {} : { kind }) });
  const { setParams } = list;
  useEffect(() => {
    setParams({ range, domain });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [range, domain]);

  const keyHeader: Record<TopKind, string> = {
    page: t('Halaman', 'Page'),
    referrer: t('Asal pengunjung', 'Referrer'),
    browser: 'Browser',
    os: t('Sistem operasi', 'Operating system'),
    device: t('Perangkat', 'Device'),
    status: t('Kode status', 'Status code'),
    bot: 'Bot',
    ip: t('Alamat IP', 'IP address'),
    'not-found': t('Alamat yang tidak ditemukan', 'URL not found'),
  };
  const showSeen = kind !== 'ip';

  const columns: Column<TopItem>[] = [
    {
      key: 'key', header: keyHeader[kind], sortable: true, primary: true, mono: kind === 'page' || kind === 'ip' || notFound || kind === 'status',
      render: (r) => (
        <span className="block max-w-[28rem] break-all" title={r.key}>
          {r.key}
          {kind === 'ip' && r.bot ? <Badge tone="warning" size="sm" className="ml-2">Bot</Badge> : null}
        </span>
      ),
    },
    { key: 'hits', header: t('Kunjungan', 'Hits'), sortable: true, align: 'right', render: (r) => formatNumber(r.hits) },
    {
      key: 'percent', header: t('Porsi', 'Share'), hideBelowLg: true, width: '170px',
      render: (r) => (
        <div className="flex items-center gap-2">
          <Progress value={Math.min(100, r.percent)} tone="primary" size="sm" className="min-w-16 flex-1" />
          <span className="w-12 text-right text-xs tabular-nums text-fg-muted">{formatPercent(r.percent, 1)}</span>
        </div>
      ),
    },
    { key: 'bytes', header: 'Bandwidth', sortable: true, align: 'right', hideBelowLg: true, render: (r) => formatBytes(r.bytes) },
    ...(showSeen ? [{ key: 'last_seen', header: t('Terakhir', 'Last seen'), hideBelowLg: true, render: (r: TopItem) => (r.last_seen ? formatDateTime(r.last_seen) : '—') } as Column<TopItem>] : []),
  ];

  return (
    <DataTable
      list={list}
      columns={columns}
      rowKey={(r) => r.key}
      searchable
      searchPlaceholder={t('Cari…', 'Search…')}
      empty={{
        icon: SearchX,
        title: t('Belum ada data untuk rentang ini', 'No data for this range yet'),
        description: t('Coba pilih rentang waktu yang lebih panjang atau semua domain.', 'Try a longer time range or all domains.'),
      }}
    />
  );
}
