import { CloudDownload, Cpu, Crown, Eye, Layers, ListChecks, RefreshCw, RotateCw, Star, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Alert, Badge, Button, confirm, DataTable, JobProgressDialog, PageHeader, StatCard, type Column } from '@/components/ui';
import { isSuperAdmin, useMe } from '@/lib/auth';
import { formatDate } from '@/lib/format';
import { t } from '@/lib/i18n';
import { adminPath } from '@/lib/modules';
import { invalidate, useApi, useApiMutation } from '@/lib/query';
import type { AdminVersion } from '../api';
import { EolBadge } from '../components/common';
import { InstallDialog, RemoveDialog } from '../components/VersionDialogs';

export function VersionStatus({ v }: { v: AdminVersion }) {
  switch (v.status) {
    case 'installed': return <Badge tone="success" dot size="sm">{t('Terpasang', 'Installed')}</Badge>;
    case 'installing': return <Badge tone="info" dot pulse size="sm">{t('Memasang…', 'Installing…')}</Badge>;
    case 'removing': return <Badge tone="warning" dot pulse size="sm">{t('Menghapus…', 'Removing…')}</Badge>;
    case 'failed': return <Badge tone="danger" dot size="sm">{t('Gagal', 'Failed')}</Badge>;
    default: return <Badge tone="neutral" size="sm">{t('Belum dipasang', 'Not installed')}</Badge>;
  }
}

interface VersionsRes { items: AdminVersion[]; default_php: string; server_versions: string[]; ppa: string; can_manage: boolean }

export default function AdminVersions() {
  const me = useMe();
  const superAdmin = isSuperAdmin(me);
  const q = useApi<VersionsRes>('/api/admin/php/versions', {
    refetchInterval: (query) => (query.state.data?.items.some((v) => v.status === 'installing' || v.status === 'removing') ? 3000 : false),
  });
  const items = q.data?.items ?? [];
  const [job, setJob] = useState<{ id: number; title: string } | null>(null);
  const [installOpen, setInstallOpen] = useState<string | boolean>(false);
  const [removing, setRemoving] = useState<AdminVersion | null>(null);

  const setDefault = useApiMutation<{ version: string }, { eol: boolean }>({
    method: 'PUT', url: '/api/admin/php/default', invalidate: ['/api/admin/php'],
    success: (_r, v) => ({ id: `Berhasil menjadikan PHP ${v.version} default untuk akun baru`, en: `PHP ${v.version} is now the default for new accounts` }),
  });
  const refresh = useApiMutation<void, { adopted: string[] }>({
    url: '/api/admin/php/refresh', invalidate: ['/api/admin/php'],
    success: (r) => (r.adopted?.length
      ? { id: `Berhasil menyegarkan. Versi baru ditemukan: ${r.adopted.join(', ')}`, en: `Refreshed. Found new versions: ${r.adopted.join(', ')}` }
      : { id: 'Berhasil menyegarkan daftar versi PHP', en: 'PHP version list refreshed' }),
  });

  const installed = items.filter((v) => v.installed);
  const available = items.filter((v) => !v.installed);

  const columns: Column<AdminVersion>[] = [
    { key: 'version', header: t('Versi', 'Version'), sortable: false, primary: true, render: (v) => (
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold">{v.label}</span>
          {v.is_default && <Badge tone="primary" size="sm" icon={Star}>{t('Default', 'Default')}</Badge>}
          <EolBadge eol={v.eol} eol_soon={v.eol_soon} date={v.eol_date} />
        </div>
        <div className="font-mono text-xs text-fg-subtle">{v.full_version ?? (v.source === 'ppa' ? 'ppa:ondrej/php' : t('Repositori Ubuntu', 'Ubuntu repository'))}</div>
        {v.status === 'failed' && v.last_error && <div className="mt-1 text-xs text-danger">{v.last_error}</div>}
      </div>
    ) },
    { key: 'status', header: t('Status', 'Status'), render: (v) => <VersionStatus v={v} /> },
    { key: 'in_use', header: t('Dipakai oleh', 'Used by'), render: (v) => (v.installed
      ? <span className="text-sm">{t(`${v.in_use.accounts} akun, ${v.in_use.domains} domain`, `${v.in_use.accounts} accounts, ${v.in_use.domains} domains`)}</span>
      : <span className="text-fg-subtle">-</span>) },
    { key: 'extension_count', header: t('Ekstensi', 'Extensions'), align: 'right', hideBelowLg: true, hideOnMobile: true, render: (v) => (v.installed ? v.extension_count : '-') },
    { key: 'eol_date', header: t('Dukungan sampai', 'Supported until'), hideBelowLg: true, render: (v) => (v.eol_date ? formatDate(v.eol_date) : '-') },
  ];

  const openJob = (id: number, title: string) => setJob({ id, title });

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={Layers}
        title={t('Versi PHP', 'PHP versions')}
        description={t('Pasang beberapa versi PHP berdampingan, pilih default untuk akun baru, dan atur ekstensi serta konfigurasi tiap versi.', 'Install several PHP versions side by side, pick the default for new accounts, and manage extensions and configuration per version.')}
        actions={superAdmin ? (
          <>
            <Button variant="outline" icon={RefreshCw} loading={refresh.isPending} onClick={() => refresh.mutate()}>{t('Segarkan dari server', 'Sync from server')}</Button>
            <Button icon={CloudDownload} onClick={() => setInstallOpen(true)}>{t('Pasang versi PHP', 'Install PHP version')}</Button>
          </>
        ) : undefined}
      />
      {!superAdmin && <Alert tone="info">{t('Anda dapat melihat versi PHP. Memasang, menghapus, dan mengubah default hanya untuk super admin.', 'You can view PHP versions. Installing, removing and changing the default is for super admins only.')}</Alert>}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label={t('Terpasang', 'Installed')} value={installed.length} icon={Cpu} loading={q.isLoading} hint={t(`${available.length} tersedia untuk dipasang`, `${available.length} available to install`)} />
        <StatCard label={t('Default akun baru', 'Default for new accounts')} value={q.data ? `PHP ${q.data.default_php}` : '…'} icon={Crown} loading={q.isLoading} />
        <StatCard label={t('Versi sudah EOL', 'End-of-life versions')} value={installed.filter((v) => v.eol).length} icon={ListChecks} tone={installed.some((v) => v.eol) ? 'warning' : 'success'} loading={q.isLoading} hint={t('Terpasang dan tidak menerima pembaruan keamanan', 'Installed and without security updates')} />
        <StatCard label={t('Akun memakai PHP', 'Accounts on PHP')} value={installed.reduce((s, v) => s + v.in_use.accounts, 0)} icon={Layers} loading={q.isLoading} />
      </div>

      <DataTable
        rows={items}
        loading={q.isLoading}
        error={q.error}
        onRetry={q.refetch}
        columns={columns}
        rowKey={(v) => v.version}
        rowHref={(v) => (v.installed ? adminPath(`php/versions/${v.version}`) : undefined)}
        pageSize={0}
        rowActions={(v) => [
          { label: t('Lihat detail', 'View details'), icon: Eye, to: adminPath(`php/versions/${v.version}`), hidden: !v.installed },
          { label: t('Lihat progres', 'View progress'), icon: RotateCw, onSelect: () => v.job_id && openJob(v.job_id, v.status === 'removing' ? t(`Menghapus PHP ${v.version}`, `Removing PHP ${v.version}`) : t(`Memasang PHP ${v.version}`, `Installing PHP ${v.version}`)), hidden: !(v.job_id && (v.status === 'installing' || v.status === 'removing')) },
          { label: v.status === 'failed' ? t('Coba pasang lagi', 'Retry install') : t('Pasang', 'Install'), icon: CloudDownload, onSelect: () => setInstallOpen(v.version), hidden: !superAdmin || v.installed || v.status === 'installing' },
          {
            label: t('Jadikan default', 'Make default'), icon: Star, hidden: !superAdmin || !v.installed || v.is_default || v.status !== 'installed',
            onSelect: () => void confirm({
              title: t(`Jadikan PHP ${v.version} default?`, `Make PHP ${v.version} the default?`),
              description: v.eol
                ? t('Versi ini sudah EOL. Akun baru akan memakai PHP tanpa pembaruan keamanan. Akun yang sudah ada tidak berubah.', 'This version is end-of-life. New accounts will run PHP without security updates. Existing accounts are unchanged.')
                : t('Hanya akun baru yang memakai versi ini. Akun dan domain yang sudah ada tidak berubah.', 'Only new accounts use this version. Existing accounts and domains are unchanged.'),
              confirmLabel: t('Jadikan default', 'Make default'),
              onConfirm: () => setDefault.mutateAsync({ version: v.version }),
            }),
          },
          { label: t('Hapus versi…', 'Remove version…'), icon: Trash2, danger: true, separator: true, onSelect: () => setRemoving(v), hidden: !superAdmin || !v.installed || v.status !== 'installed' || v.is_default || installed.length <= 1 },
        ]}
        empty={{ icon: Layers, title: t('Belum ada versi PHP', 'No PHP versions yet'), description: t('Pasang versi PHP pertama agar akun hosting bisa menjalankan situs PHP.', 'Install the first PHP version so hosting accounts can run PHP sites.') }}
      />
      <p className="text-xs text-fg-subtle">{t('Hapus hanya tersedia untuk versi yang bukan default dan bukan satu-satunya yang terpasang.', 'Removal is only offered for versions that are not the default and not the only one installed.')}</p>

      <InstallDialog
        open={!!installOpen}
        onOpenChange={(v) => setInstallOpen(v ? installOpen || true : false)}
        versions={items}
        initialVersion={typeof installOpen === 'string' ? installOpen : undefined}
        onJob={openJob}
      />
      <RemoveDialog version={removing} versions={items} onClose={() => setRemoving(null)} onJob={openJob} />
      <JobProgressDialog
        jobId={job?.id}
        title={job?.title ?? ''}
        onClose={() => { setJob(null); void invalidate('/api/admin/php'); }}
        onDone={() => void invalidate('/api/admin/php')}
        onFailed={() => void invalidate('/api/admin/php')}
      />
    </div>
  );
}
