import { History } from 'lucide-react';
import { useState } from 'react';
import { Badge, CodeBlock, DataTable, Dialog, Select, type Column } from '@/components/ui';
import { formatDateTime } from '@/lib/format';
import { t } from '@/lib/i18n';
import { useListQuery } from '@/lib/query';
import { PROVIDER_LABEL, type HistoryEntry } from '../api';
import { NamesList, SimBadge } from './common';

const ACTIONS = ['issue', 'renew', 'install', 'selfsigned', 'delete', 'check'];
const actionLabel = (a: string) =>
  ({
    issue: t('Terbitkan', 'Issue'),
    renew: t('Perpanjang', 'Renew'),
    install: t('Pasang', 'Install'),
    selfsigned: 'Self-signed',
    delete: t('Hapus', 'Delete'),
    check: t('Pengecekan', 'Check'),
  })[a] ?? a;
const sourceLabel = (s: string) =>
  ({ user: t('Pengguna', 'User'), admin: 'Admin', timer: t('Otomatis harian', 'Daily timer'), event: t('Domain baru', 'New domain') })[s] ?? s;

export function HistoryTable({ url, admin }: { url: string; admin?: boolean }) {
  const list = useListQuery<HistoryEntry>(url, { perPage: 20, status: '', action: '' });
  const [detail, setDetail] = useState<HistoryEntry | null>(null);

  const columns: Column<HistoryEntry>[] = [
    { key: 'created_at', header: t('Waktu', 'Time'), render: (h) => <span className="whitespace-nowrap">{formatDateTime(h.created_at)}</span> },
    {
      key: 'domain',
      header: 'Domain',
      primary: true,
      render: (h) => (
        <div className="grid leading-tight">
          <span className="font-mono text-sm font-medium">{h.domain ?? t('Layanan panel', 'Panel service')}</span>
          {admin && h.account && <span className="text-xs text-fg-subtle">{h.account.username}</span>}
        </div>
      ),
    },
    { key: 'action', header: t('Aksi', 'Action'), render: (h) => actionLabel(h.action), hideBelowLg: true },
    {
      key: 'status',
      header: 'Status',
      render: (h) => (
        <Badge tone={h.status === 'success' ? 'success' : h.status === 'failed' ? 'danger' : 'neutral'} dot>
          {h.status === 'success' ? t('Berhasil', 'Success') : h.status === 'failed' ? t('Gagal', 'Failed') : t('Dilewati', 'Skipped')}
        </Badge>
      ),
    },
    { key: 'provider', header: t('Penyedia', 'Provider'), hideBelowLg: true, render: (h) => (h.provider ? PROVIDER_LABEL[h.provider] ?? h.provider : '-') },
    { key: 'message', header: t('Keterangan', 'Message'), render: (h) => <span className="line-clamp-2 text-fg-muted">{h.message}</span> },
    { key: 'source', header: t('Sumber', 'Source'), hideBelowLg: true, render: (h) => sourceLabel(h.source) },
  ];

  return (
    <>
      <DataTable
        list={list}
        columns={columns}
        searchable
        searchPlaceholder={t('Cari domain…', 'Search domain…')}
        onRowClick={(h) => setDetail(h)}
        toolbar={
          <>
            <Select
              aria-label="Status"
              selectSize="sm"
              value={String(list.params.status ?? '')}
              onChange={(e) => list.setParams({ status: e.target.value })}
              options={[
                { value: '', label: t('Semua status', 'All statuses') },
                { value: 'success', label: t('Berhasil', 'Success') },
                { value: 'failed', label: t('Gagal', 'Failed') },
                { value: 'skipped', label: t('Dilewati', 'Skipped') },
              ]}
            />
            {admin && (
              <Select
                aria-label={t('Aksi', 'Action')}
                selectSize="sm"
                value={String(list.params.action ?? '')}
                onChange={(e) => list.setParams({ action: e.target.value })}
                options={[{ value: '', label: t('Semua aksi', 'All actions') }, ...ACTIONS.map((a) => ({ value: a, label: actionLabel(a) }))]}
              />
            )}
          </>
        }
        empty={{
          icon: History,
          title: t('Belum ada riwayat', 'No history yet'),
          description: t('Setiap penerbitan, pembaruan dan pemasangan sertifikat akan tercatat di sini.', 'Every certificate issue, renewal and install is recorded here.'),
        }}
      />
      <Dialog open={detail !== null} onOpenChange={(o) => !o && setDetail(null)} title={detail?.domain ?? t('Detail', 'Details')} description={detail ? `${actionLabel(detail.action)} · ${formatDateTime(detail.created_at)}` : undefined} size="lg">
        {detail && (
          <div className="grid gap-3">
            <p className="text-sm">{detail.message}</p>
            {detail.names?.length > 0 && <NamesList names={detail.names} max={20} />}
            {detail.simulated && <div><SimBadge /></div>}
            {detail.detail && <CodeBlock code={detail.detail} title={t('Log acme.sh', 'acme.sh log')} maxHeight="260px" />}
          </div>
        )}
      </Dialog>
    </>
  );
}
