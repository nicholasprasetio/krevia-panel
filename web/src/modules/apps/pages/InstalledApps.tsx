import { ArrowUpCircle, Boxes, ExternalLink, Eye, LogIn, Plus, Settings, Trash2, TriangleAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Alert, Badge, Button, DataTable, JobProgressDialog, PageHeader, Select, type Column } from '@/components/ui';
import { t, tm } from '@/lib/i18n';
import { hostingPath, useAccountId } from '@/lib/modules';
import { useListQuery } from '@/lib/query';
import { appsBase, isBusy, locationOf, STATUS_LABELS, type Install } from '../api';
import { AppIcon } from '../components/AppIcon';
import { InstallStatus } from '../components/InstallStatus';
import { useInstallActions } from '../components/useInstallActions';

export default function InstalledApps() {
  const accountId = useAccountId();
  const base = appsBase(accountId);
  const list = useListQuery<Install>(`${base}/installs`, { perPage: 20, status: '', staging: '' });
  const actions = useInstallActions(accountId);
  const [jobFor, setJobFor] = useState<Install | null>(null);
  const updates = (list.data as { updates?: number } | undefined)?.updates ?? 0;
  const anyBusy = list.items.some(isBusy);

  // poll while something is installing / upgrading
  useEffect(() => {
    if (!anyBusy) return;
    const id = setInterval(() => void list.refetch(), 3000);
    return () => clearInterval(id);
  }, [anyBusy, list]);

  const manage = (i: Install, tab?: string) => hostingPath(accountId, `apps/installs/${i.id}${tab ? `?tab=${tab}` : ''}`);

  const columns: Column<Install>[] = [
    {
      key: 'title',
      header: t('Aplikasi', 'Application'),
      sortable: true,
      primary: true,
      render: (i) => (
        <div className="flex min-w-0 items-center gap-3">
          <AppIcon app={i.app} category={i.category} size="sm" />
          <div className="min-w-0">
            <div className="truncate font-medium text-fg">{i.title}</div>
            <div className="truncate text-xs text-fg-muted">
              {i.app_name}
              {i.is_staging && <Badge size="sm" tone="info" className="ml-1.5">Staging</Badge>}
            </div>
          </div>
        </div>
      ),
    },
    {
      key: 'domain',
      header: t('Alamat', 'Address'),
      sortable: true,
      render: (i) => (
        <a href={i.url} target="_blank" rel="noreferrer" className="inline-flex max-w-[22rem] items-center gap-1 truncate font-mono text-xs text-primary-text hover:underline" onClick={(e) => e.stopPropagation()}>
          {locationOf(i)} <ExternalLink className="size-3 shrink-0" />
        </a>
      ),
    },
    {
      key: 'version',
      header: t('Versi', 'Version'),
      hideBelowLg: true,
      render: (i) => (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="font-mono text-xs">{i.version}</span>
          {i.update_available && i.status === 'ready' && <Badge tone="warning" size="sm" icon={ArrowUpCircle}>{i.latest_version}</Badge>}
        </div>
      ),
    },
    {
      key: 'status',
      header: t('Status', 'Status'),
      sortable: true,
      render: (i) => (
        <div className="grid justify-items-start gap-1">
          <InstallStatus install={i} />
          {i.status === 'failed' && i.error && <span className="max-w-[16rem] text-xs text-danger">{tm(i.error)}</span>}
        </div>
      ),
    },
    {
      key: 'actions',
      header: '',
      label: t('Aksi cepat', 'Quick actions'),
      align: 'right',
      // phones: the card is tappable (Kelola) and the ⋯ menu has the same actions; buttons here would squeeze the title
      hideOnMobile: true,
      render: (i) => (
        <div className="flex justify-end gap-2" onClick={(e) => e.stopPropagation()}>
          {isBusy(i) ? (
            <Button size="sm" variant="outline" icon={Eye} onClick={() => (i.status === 'deleting' && i.job_id ? actions.watchDelete(i, i.job_id) : setJobFor(i))}>{t('Progres', 'Progress')}</Button>
          ) : i.status === 'ready' ? (
            <>
              {i.admin_url && (
                <Button size="sm" variant="outline" icon={LogIn} onClick={() => actions.adminLogin(i)}>
                  {t('Masuk admin', 'Admin')}
                </Button>
              )}
              <Button size="sm" variant="secondary" icon={Settings} to={manage(i)}>{t('Kelola', 'Manage')}</Button>
            </>
          ) : (
            <Button size="sm" variant="danger-outline" icon={Trash2} onClick={() => actions.askDelete(i)}>{t('Hapus', 'Remove')}</Button>
          )}
        </div>
      ),
    },
  ];

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={Boxes}
        title={t('Aplikasi Terpasang', 'Installed Apps')}
        description={t('Semua situs dan aplikasi di akun Anda: kelola, perbarui, atau masuk ke dashboard admin dengan satu klik.', 'All sites and apps in your account: manage, update, or jump into the admin dashboard in one click.')}
        actions={<Button icon={Plus} to={hostingPath(accountId, 'apps')}>{t('Pasang aplikasi', 'Install an app')}</Button>}
      />
      {updates > 0 && (
        <Alert tone="warning" icon={TriangleAlert} title={t(`${updates} aplikasi punya versi lebih baru`, `${updates} apps have a newer version`)}>
          {t('Buka “Kelola” pada aplikasi bertanda versi baru lalu pilih Perbarui. Cadangan dibuat otomatis.', 'Open “Manage” on an app with a new version badge and choose Update. A backup is made automatically.')}
        </Alert>
      )}
      <DataTable
        list={list}
        columns={columns}
        searchable
        searchPlaceholder={t('Cari nama atau alamat…', 'Search name or address…')}
        rowHref={(i) => (i.status === 'ready' ? manage(i) : undefined) as string}
        toolbar={
          <Select
            className="w-44"
            aria-label={t('Filter status', 'Filter status')}
            value={String(list.params.status ?? '')}
            onChange={(e) => list.setParams({ status: e.target.value })}
            placeholder={t('Semua status', 'All statuses')}
            options={Object.entries(STATUS_LABELS).map(([value, label]) => ({ value, label }))}
          />
        }
        rowActions={(i) => [
          { label: t('Kelola', 'Manage'), icon: Settings, to: manage(i), hidden: i.status !== 'ready' },
          { label: t('Masuk admin', 'Sign in to admin'), icon: LogIn, onSelect: () => void actions.adminLogin(i), hidden: i.status !== 'ready' || !i.admin_url },
          { label: t('Lihat progres', 'Show progress'), icon: Eye, onSelect: () => (i.status === 'deleting' && i.job_id ? actions.watchDelete(i, i.job_id) : setJobFor(i)), hidden: !isBusy(i) || !i.job_id },
          { label: t('Buka situs', 'Open site'), icon: ExternalLink, onSelect: () => window.open(i.url, '_blank', 'noopener'), hidden: i.status === 'failed' },
          { label: t('Perbarui', 'Update'), icon: ArrowUpCircle, onSelect: () => actions.askUpgrade(i), hidden: !(i.update_available && i.can_upgrade && i.status === 'ready') },
          { label: t('Hapus', 'Delete'), icon: Trash2, danger: true, separator: true, onSelect: () => actions.askDelete(i), disabled: isBusy(i) },
        ]}
        empty={{
          icon: Boxes,
          title: t('Belum ada aplikasi terpasang', 'No apps installed yet'),
          description: t('Mulai dengan WordPress: blog, toko, atau company profile siap dalam hitungan menit.', 'Start with WordPress: a blog, store or company site ready in minutes.'),
          action: <Button icon={Plus} to={hostingPath(accountId, 'apps/install/wordpress')}>{t('Pasang WordPress', 'Install WordPress')}</Button>,
          secondary: <Button variant="link" to={hostingPath(accountId, 'apps')}>{t('Lihat semua aplikasi', 'Browse all apps')}</Button>,
        }}
      />
      {jobFor?.job_id && <JobWatcher install={jobFor} onClose={() => { setJobFor(null); actions.refresh(); }} />}
      {actions.dialogs}
    </div>
  );
}

function JobWatcher({ install, onClose }: { install: Install; onClose: () => void }) {
  return (
    <JobProgressDialog
      jobId={install.job_id}
      onClose={onClose}
      title={t(`${install.title}: ${tm(STATUS_LABELS[install.status] ?? install.status).toLowerCase()}`, `${install.title}: ${tm(STATUS_LABELS[install.status] ?? install.status).toLowerCase()}`)}
    />
  );
}