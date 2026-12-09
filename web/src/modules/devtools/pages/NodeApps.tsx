import { ExternalLink, Package, Pencil, Play, Plus, RotateCw, ScrollText, Square, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { Alert, Badge, Button, DataTable, PageHeader, Select, StatusBadge, UsageMeter, type Column } from '@/components/ui';
import { formatRelative } from '@/lib/format';
import { t } from '@/lib/i18n';
import { hostingPath, useAccountId } from '@/lib/modules';
import { useApiMutation, useListQuery } from '@/lib/query';
import { AppFormDialog } from '../components/AppFormDialog';
import { DeleteDialog } from '../components/DeleteDialog';
import { RUNTIME_LABEL, modeLabel, type AppItem } from '../api';

export default function NodeApps() {
  const accountId = useAccountId();
  const navigate = useNavigate();
  const base = `/api/accounts/${accountId}/apps`;
  const list = useListQuery<AppItem>(base, { perPage: 20 });
  const meta = (list.data ?? {}) as { limit?: number; used?: number };
  const [form, setForm] = useState<AppItem | 'new' | null>(null);
  const [deleting, setDeleting] = useState<AppItem | null>(null);
  const atLimit = !!meta.limit && (meta.used ?? 0) >= meta.limit;

  const control = useApiMutation<{ app: AppItem; action: 'start' | 'stop' | 'restart' }, AppItem>({
    url: (v) => `${base}/${v.app.id}/${v.action}`,
    invalidate: [base],
    success: (_r, v) => ({ start: { id: 'Berhasil menjalankan aplikasi', en: 'Application started' }, stop: { id: 'Berhasil menghentikan aplikasi', en: 'Application stopped' }, restart: { id: 'Berhasil memulai ulang aplikasi', en: 'Application restarted' } })[v.action],
  });
  const del = useApiMutation<{ app: AppItem; files: boolean }>({
    method: 'DELETE',
    url: (v) => `${base}/${v.app.id}${v.files ? '?delete_files=1' : ''}`,
    invalidate: [{ url: base, exact: true }, `/api/accounts/${accountId}`, `/api/accounts/${accountId}/devtools`],
    success: { id: 'Berhasil menghapus aplikasi', en: 'Application deleted' },
  });

  const newButton = <Button icon={Plus} onClick={() => setForm('new')} disabled={atLimit}>{t('Buat aplikasi', 'Create application')}</Button>;
  const detail = (a: AppItem, tab?: string) => hostingPath(accountId, `nodeapps/${a.id}${tab ? `?tab=${tab}` : ''}`);

  const columns: Column<AppItem>[] = [
    {
      key: 'name', header: t('Aplikasi', 'Application'), primary: true, sortable: true,
      render: (a) => (
        <div className="min-w-0">
          <div className="font-medium">{a.name}</div>
          <div className="text-xs text-fg-muted">{RUNTIME_LABEL[a.runtime] ?? a.runtime} {a.runtime_version}</div>
        </div>
      ),
    },
    {
      key: 'url', header: t('Alamat', 'Address'),
      render: (a) => (a.url && a.status === 'running' ? (
        <a href={a.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 break-all text-primary-text hover:underline" onClick={(e) => e.stopPropagation()}>
          {a.domain}{a.url_path === '/' ? '' : a.url_path}<ExternalLink className="size-3 shrink-0" aria-hidden />
        </a>
      ) : <span className="break-all text-fg-muted">{a.domain ? `${a.domain}${a.url_path === '/' ? '' : a.url_path}` : t('Domain dihapus', 'Domain removed')}</span>),
    },
    { key: 'mode', header: t('Mode', 'Mode'), hideBelowLg: true, render: (a) => <Badge size="sm" tone={a.mode === 'production' ? 'primary' : 'neutral'}>{modeLabel(a.mode)}</Badge> },
    {
      key: 'status', header: t('Status', 'Status'), sortable: true,
      render: (a) => (
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge status={a.status} />
          {!a.enabled && <Badge size="sm" tone="warning">{t('Nonaktif', 'Disabled')}</Badge>}
        </div>
      ),
    },
    { key: 'last_started_at', header: t('Terakhir dijalankan', 'Last started'), hideBelowLg: true, render: (a) => (a.last_started_at ? formatRelative(a.last_started_at) : '—') },
  ];

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={Package}
        title={t('Aplikasi Node.js & Python', 'Node.js & Python apps')}
        description={t('Jalankan aplikasi Node.js, Python atau Ruby di domain Anda, lengkap dengan variabel lingkungan dan log.', 'Run Node.js, Python or Ruby apps on your domain, with environment variables and logs.')}
        actions={newButton}
      />
      {meta.limit !== undefined && <UsageMeter compact label={t('Aplikasi', 'Applications')} value={meta.used ?? 0} limit={meta.limit} unit="count" />}
      {atLimit && <Alert tone="warning" title={t('Batas aplikasi paket Anda sudah tercapai', 'Your package application limit is reached')}>{t('Hapus aplikasi yang tidak dipakai atau naikkan paket.', 'Delete unused apps or upgrade your package.')}</Alert>}
      <DataTable
        list={list}
        columns={columns}
        searchable
        searchPlaceholder={t('Cari nama atau domain…', 'Search name or domain…')}
        toolbar={(
          <Select
            className="w-40"
            aria-label={t('Filter status', 'Filter by status')}
            value={String(list.params.status ?? '')}
            onChange={(e) => list.setParams({ status: e.target.value })}
            placeholder={t('Semua status', 'All statuses')}
            options={[{ value: 'running', label: t('Berjalan', 'Running') }, { value: 'stopped', label: t('Berhenti', 'Stopped') }, { value: 'failed', label: t('Gagal', 'Failed') }]}
          />
        )}
        rowHref={(a) => detail(a)}
        rowActions={(a) => [
          { label: t('Mulai', 'Start'), icon: Play, hidden: a.status === 'running', onSelect: () => control.mutate({ app: a, action: 'start' }) },
          { label: t('Mulai ulang', 'Restart'), icon: RotateCw, hidden: a.status !== 'running', onSelect: () => control.mutate({ app: a, action: 'restart' }) },
          { label: t('Hentikan', 'Stop'), icon: Square, hidden: a.status !== 'running', onSelect: () => control.mutate({ app: a, action: 'stop' }) },
          { label: t('Lihat log', 'View logs'), icon: ScrollText, separator: true, onSelect: () => void navigate(detail(a, 'logs')) },
          { label: t('Ubah', 'Edit'), icon: Pencil, onSelect: () => setForm(a) },
          { label: t('Hapus', 'Delete'), icon: Trash2, danger: true, separator: true, onSelect: () => setDeleting(a) },
        ]}
        empty={{
          icon: Package,
          title: t('Belum ada aplikasi', 'No applications yet'),
          description: t('Pasang aplikasi Node.js, Python atau Ruby buatan Anda sendiri. Panel mengurus server, port, dan alamatnya.', 'Deploy your own Node.js, Python or Ruby app. The panel takes care of the server, port and address.'),
          action: newButton,
        }}
      />
      {form && <AppFormDialog accountId={accountId} app={form === 'new' ? null : form} onClose={() => setForm(null)} onCreated={(a) => void navigate(detail(a))} />}
      {deleting && (
        <DeleteDialog
          open
          onOpenChange={(v) => !v && setDeleting(null)}
          title={t(`Hapus aplikasi ${deleting.name}?`, `Delete application ${deleting.name}?`)}
          description={t('Aplikasi dihentikan dan dilepas dari domain. Ini tidak bisa dibatalkan.', 'The app is stopped and detached from its domain. This cannot be undone.')}
          confirmText={deleting.name}
          filesLabel={t('Hapus juga folder aplikasi dan venv Python (semua file di dalamnya)', 'Also delete the app folder and Python venv (all files inside)')}
          onConfirm={(files) => del.mutateAsync({ app: deleting, files })}
        />
      )}
    </div>
  );
}
