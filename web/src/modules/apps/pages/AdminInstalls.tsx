import { ArrowUpCircle, Boxes, ExternalLink, Settings, TriangleAlert, Newspaper } from 'lucide-react';
import { Badge, Button, Card, CardContent, CardHeader, DataTable, DonutChart, PageHeader, Select, StatCard, type Column } from '@/components/ui';
import { t, tm } from '@/lib/i18n';
import { useMe } from '@/lib/auth';
import { adminPath, hostingPath } from '@/lib/modules';
import { useApi, useListQuery } from '@/lib/query';
import { appName, locationOf, STATUS_LABELS, type Install } from '../api';
import { AppIcon } from '../components/AppIcon';
import { InstallStatus } from '../components/InstallStatus';

interface Summary {
  total: number;
  by_app: Record<string, number>;
  by_status: Record<string, number>;
  outdated: number;
  failed: number;
  wordpress: number;
}

export default function AdminInstalls() {
  const summary = useApi<Summary>('/api/admin/apps/summary');
  const list = useListQuery<Install>('/api/admin/apps/installs', { perPage: 20, status: '', app: '' });
  const superAdmin = useMe()?.user.role === 'super_admin';
  const s = summary.data;
  const apps = Object.entries(s?.by_app ?? {});

  const columns: Column<Install>[] = [
    {
      key: 'title',
      header: t('Aplikasi', 'Application'),
      primary: true,
      sortable: false,
      render: (i) => (
        <div className="flex min-w-0 items-center gap-3">
          <AppIcon app={i.app} category={i.category} size="sm" />
          <div className="min-w-0">
            <div className="truncate font-medium text-fg">{i.title}</div>
            <div className="truncate text-xs text-fg-muted">{i.app_name}{i.is_staging && <Badge size="sm" tone="info" className="ml-1.5">Staging</Badge>}</div>
          </div>
        </div>
      ),
    },
    { key: 'domain', header: t('Alamat', 'Address'), sortable: true, render: (i) => <a href={i.url} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} className="inline-flex items-center gap-1 font-mono text-xs text-primary-text hover:underline">{locationOf(i)}<ExternalLink className="size-3" /></a> },
    { key: 'account', header: t('Akun', 'Account'), sortable: true, hideBelowLg: true, render: (i) => <div><div className="text-sm text-fg">{i.account_username}</div><div className="text-xs text-fg-muted">{i.owner_name}</div></div> },
    { key: 'version', header: t('Versi', 'Version'), sortable: true, hideBelowLg: true, render: (i) => <span className="inline-flex items-center gap-1.5 font-mono text-xs">{i.version}{i.update_available && i.status === 'ready' && <Badge size="sm" tone="warning" icon={ArrowUpCircle}>{i.latest_version}</Badge>}</span> },
    { key: 'status', header: t('Status', 'Status'), sortable: true, render: (i) => <InstallStatus install={i} /> },
    { key: 'manage', header: '', label: t('Kelola', 'Manage'), align: 'right', hideOnMobile: true, render: (i) => <Button size="sm" variant="secondary" icon={Settings} to={hostingPath(i.account_id, `apps/installs/${i.id}`)}>{t('Kelola', 'Manage')}</Button> },
  ];

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={Boxes}
        title={t('Instalasi Aplikasi', 'App Installations')}
        description={t('Semua WordPress dan aplikasi yang dipasang pelanggan. Cari yang usang atau gagal, lalu bantu kelola.', 'Every WordPress and app your customers installed. Spot outdated or failed ones and help manage them.')}
        actions={superAdmin ? <Button variant="outline" to={adminPath('apps/catalog')}>{t('Katalog aplikasi', 'App catalog')}</Button> : undefined}
      />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label={t('Total instalasi', 'Total installs')} value={s?.total ?? 0} icon={Boxes} loading={summary.isLoading} />
        <StatCard label="WordPress" value={s?.wordpress ?? 0} icon={Newspaper} loading={summary.isLoading} />
        <StatCard label={t('Perlu pembaruan', 'Outdated')} value={s?.outdated ?? 0} icon={ArrowUpCircle} tone={s?.outdated ? 'warning' : undefined} loading={summary.isLoading} />
        <StatCard label={t('Gagal', 'Failed')} value={s?.failed ?? 0} icon={TriangleAlert} tone={s?.failed ? 'danger' : undefined} loading={summary.isLoading} />
      </div>
      {apps.length > 1 && (
        <Card>
          <CardHeader title={t('Per aplikasi', 'By application')} />
          <CardContent><DonutChart data={apps.map(([key, value]) => ({ label: appName(key), value }))} centerLabel={t('Total', 'Total')} centerValue={String(s?.total ?? 0)} /></CardContent>
        </Card>
      )}
      <DataTable
        list={list}
        columns={columns}
        rowHref={(i) => hostingPath(i.account_id, `apps/installs/${i.id}`)}
        searchable
        searchPlaceholder={t('Cari judul, domain, akun…', 'Search title, domain, account…')}
        toolbar={
          <>
            <Select className="w-44" aria-label={t('Aplikasi', 'Application')} value={String(list.params.app ?? '')} onChange={(e) => list.setParams({ app: e.target.value })} placeholder={t('Semua aplikasi', 'All applications')} options={Object.keys(s?.by_app ?? {}).map((k) => ({ value: k, label: appName(k) }))} />
            <Select className="w-44" aria-label="Status" value={String(list.params.status ?? '')} onChange={(e) => list.setParams({ status: e.target.value })} placeholder={t('Semua status', 'All statuses')} options={Object.entries(STATUS_LABELS).map(([value, label]) => ({ value, label: tm(label) }))} />
          </>
        }
        empty={{ icon: Boxes, title: t('Belum ada instalasi', 'No installations yet'), description: t('Instalasi muncul di sini setelah pelanggan memasang aplikasi.', 'Installations appear here once customers install apps.') }}
      />
    </div>
  );
}
