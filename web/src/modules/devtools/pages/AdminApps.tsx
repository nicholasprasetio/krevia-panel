import { Boxes, ExternalLink, FolderOpen, Play, RotateCw, Square } from 'lucide-react';
import { Badge, DataTable, PageHeader, Select, StatusBadge, type Column } from '@/components/ui';
import { formatRelative } from '@/lib/format';
import { t } from '@/lib/i18n';
import { adminPath, hostingPath } from '@/lib/modules';
import { useApiMutation, useListQuery } from '@/lib/query';
import { RUNTIME_LABEL, type AppItem } from '../api';

export default function AdminApps() {
  const base = '/api/admin/devtools/apps';
  const list = useListQuery<AppItem>(base, { perPage: 20 });
  const control = useApiMutation<{ app: AppItem; action: 'start' | 'stop' | 'restart' }>({
    url: (v) => `${base}/${v.app.id}/${v.action}`,
    invalidate: [base, '/api/admin/devtools/overview'],
    success: (_r, v) => ({ start: { id: 'Berhasil menjalankan aplikasi', en: 'Application started' }, stop: { id: 'Berhasil menghentikan aplikasi', en: 'Application stopped' }, restart: { id: 'Berhasil memulai ulang aplikasi', en: 'Application restarted' } })[v.action],
  });
  const columns: Column<AppItem>[] = [
    { key: 'name', header: t('Aplikasi', 'Application'), primary: true, sortable: true, render: (a) => <div><div className="font-medium">{a.name}</div><div className="text-xs text-fg-muted">{RUNTIME_LABEL[a.runtime] ?? a.runtime} {a.runtime_version}</div></div> },
    { key: 'account', header: t('Akun', 'Account'), sortable: true, render: (a) => (a.account ? <span className="font-mono text-xs">{a.account.username}</span> : '—') },
    { key: 'domain', header: t('Alamat', 'Address'), render: (a) => (a.url ? <a className="inline-flex items-center gap-1 break-all text-primary-text hover:underline" href={a.url} target="_blank" rel="noreferrer">{a.domain}{a.url_path === '/' ? '' : a.url_path}<ExternalLink className="size-3" aria-hidden /></a> : <span className="text-fg-muted">—</span>) },
    { key: 'status', header: t('Status', 'Status'), sortable: true, render: (a) => <div className="flex flex-wrap gap-2"><StatusBadge status={a.status} />{!a.enabled && <Badge size="sm" tone="warning">{t('Nonaktif', 'Disabled')}</Badge>}</div> },
    { key: 'created', header: t('Dibuat', 'Created'), sortable: 'created', hideBelowLg: true, render: (a) => formatRelative(a.created_at) },
  ];
  return (
    <div className="grid gap-6">
      <PageHeader
        icon={Boxes}
        title={t('Aplikasi Pelanggan', 'Customer apps')}
        description={t('Aplikasi Node.js, Python dan Ruby milik pelanggan. Anda bisa menjalankan, menghentikan, atau memulai ulang bila ada masalah.', 'Customer Node.js, Python and Ruby apps. You can start, stop or restart them when something goes wrong.')}
        back={{ to: adminPath('devtools'), label: t('Alat Pengembang', 'Developer tools') }}
      />
      <DataTable
        list={list}
        columns={columns}
        searchable
        searchPlaceholder={t('Cari aplikasi, domain, atau pengguna…', 'Search app, domain or user…')}
        toolbar={(
          <div className="flex flex-wrap gap-2">
            <Select
              className="w-40"
              aria-label={t('Filter status', 'Filter by status')}
              value={String(list.params.status ?? '')}
              onChange={(e) => list.setParams({ status: e.target.value })}
              placeholder={t('Semua status', 'All statuses')}
              options={[{ value: 'running', label: t('Berjalan', 'Running') }, { value: 'stopped', label: t('Berhenti', 'Stopped') }, { value: 'failed', label: t('Gagal', 'Failed') }]}
            />
            <Select
              className="w-36"
              aria-label={t('Filter jenis', 'Filter by type')}
              value={String(list.params.runtime ?? '')}
              onChange={(e) => list.setParams({ runtime: e.target.value })}
              placeholder={t('Semua jenis', 'All types')}
              options={Object.entries(RUNTIME_LABEL).map(([value, label]) => ({ value, label }))}
            />
          </div>
        )}
        rowActions={(a) => [
          { label: t('Mulai', 'Start'), icon: Play, hidden: a.status === 'running', onSelect: () => control.mutate({ app: a, action: 'start' }) },
          { label: t('Mulai ulang', 'Restart'), icon: RotateCw, hidden: a.status !== 'running', onSelect: () => control.mutate({ app: a, action: 'restart' }) },
          { label: t('Hentikan', 'Stop'), icon: Square, hidden: a.status !== 'running', onSelect: () => control.mutate({ app: a, action: 'stop' }) },
          { label: t('Buka di akun hosting', 'Open in hosting account'), icon: FolderOpen, separator: true, to: hostingPath(a.account_id, `nodeapps/${a.id}`) },
        ]}
        empty={{ icon: Boxes, title: t('Belum ada aplikasi', 'No applications yet'), description: t('Aplikasi yang dibuat pelanggan akan muncul di sini.', 'Apps created by customers will show up here.') }}
      />
    </div>
  );
}
