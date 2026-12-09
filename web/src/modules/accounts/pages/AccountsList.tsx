import { AlertTriangle, Eye, ExternalLink, KeyRound, LogIn, PackageOpen, PauseCircle, PlayCircle, Plus, Server, Trash2, UserCog, Users } from 'lucide-react';
import { useMemo } from 'react';
import { Link, useNavigate } from 'react-router';
import { Badge, Button, DataTable, PageHeader, Progress, SearchInput, Select, StatCard, StatusBadge, type Column } from '@/components/ui';
import { formatDate, formatMB, usagePercent } from '@/lib/format';
import { t } from '@/lib/i18n';
import { adminPath, hostingPath } from '@/lib/modules';
import { useApi, useListQuery } from '@/lib/query';
import { isSuperAdmin, useMe } from '@/lib/auth';
import { personName, useAccountsMeta, type AccountListItem } from '../api';
import { useAccountActions } from '../components/AccountActions';

interface Stats {
  total: number;
  by_status: Record<string, number>;
  near_disk_quota: number;
}

export default function AccountsList() {
  const me = useMe();
  const navigate = useNavigate();
  const superAdmin = isSuperAdmin(me);
  const meta = useAccountsMeta().data;
  const stats = useApi<Stats>('/api/admin/accounts/stats');
  const list = useListQuery<AccountListItem>('/api/admin/accounts', { perPage: 20, sort: 'created', order: 'desc', status: '', package_id: '', reseller_id: '' });
  const actions = useAccountActions({ meta });
  const can = meta?.can;
  const p = list.params;
  const filtered = !!(p.search || p.status || p.package_id || p.reseller_id);

  const columns: Column<AccountListItem>[] = useMemo(
    () => [
      {
        key: 'domain', header: t('Domain', 'Domain'), sortable: true, primary: true,
        render: (a) => (
          <div className="min-w-0">
            <Link to={adminPath(`accounts/${a.id}`)} className="font-medium text-fg hover:text-primary-text hover:underline">{a.primary_domain}</Link>
            <div className="font-mono text-xs text-fg-muted">{a.username}</div>
          </div>
        ),
      },
      { key: 'owner', header: t('Pemilik', 'Owner'), sortable: true, hideBelowLg: true, render: (a) => <div className="min-w-0"><div className="truncate">{personName(a.owner)}</div><div className="truncate text-xs text-fg-muted">{a.owner?.email}</div></div> },
      {
        key: 'package', header: t('Paket', 'Package'), sortable: true,
        render: (a) => (
          <div className="grid justify-items-start gap-1">
            {a.package ? <Badge tone="primary" outline>{a.package.name}</Badge> : <span className="text-fg-subtle">-</span>}
            {/* Reseller as a sub-line (super admin) instead of its own column, so the table fits at 1440px. */}
            {superAdmin && a.reseller && <span className="max-w-40 truncate text-xs text-fg-muted">{t('Reseller', 'Reseller')}: {personName(a.reseller)}</span>}
          </div>
        ),
      },
      {
        key: 'disk_pct', header: t('Disk', 'Disk'), sortable: true, width: '150px', hideOnMobile: false,
        render: (a) => {
          const pct = usagePercent(a.disk_used_mb, a.disk_limit_mb);
          return (
            <div className="grid min-w-[120px] gap-1">
              <Progress value={pct} tone="auto" size="sm" />
              <span className="whitespace-nowrap text-xs text-fg-muted">{formatMB(a.disk_used_mb)} / {formatMB(a.disk_limit_mb, { zeroIsUnlimited: true })}</span>
            </div>
          );
        },
      },
      { key: 'status', header: t('Status', 'Status'), sortable: true, render: (a) => <StatusBadge status={a.status} /> },
      { key: 'due', header: t('Jatuh tempo', 'Due'), sortable: true, hideBelowLg: true, render: (a) => <span className="whitespace-nowrap">{a.next_due_date ? formatDate(a.next_due_date) : '-'}</span> },
    ],
    [superAdmin],
  );

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={Users}
        title={t('Daftar Akun Hosting', 'Hosting Accounts')}
        description={t('Semua akun hosting yang Anda kelola: cari, tangguhkan, ganti paket, atau buka panel pelanggan.', 'Every hosting account you manage: search, suspend, change package or open the customer panel.')}
        actions={can?.create && <Button icon={Plus} to={adminPath('accounts/new')}>{t('Buat akun', 'Create account')}</Button>}
      />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label={t('Total akun', 'Total accounts')} value={stats.data?.total} icon={Server} loading={stats.isLoading} />
        <StatCard label={t('Aktif', 'Active')} value={stats.data?.by_status.active} icon={PlayCircle} tone="success" loading={stats.isLoading} />
        <StatCard label={t('Ditangguhkan', 'Suspended')} value={stats.data?.by_status.suspended} icon={PauseCircle} tone="danger" loading={stats.isLoading} />
        <StatCard label={t('Disk hampir penuh', 'Disk almost full')} value={stats.data?.near_disk_quota} icon={AlertTriangle} tone="warning" hint={t('Terpakai 90% atau lebih', '90% used or more')} loading={stats.isLoading} />
      </div>

      <DataTable<AccountListItem>
        list={list}
        columns={columns}
        selectable={!!(can?.suspend || can?.package)}
        rowHref={(a) => adminPath(`accounts/${a.id}`)}
        toolbar={
          // Own search box (instead of DataTable `searchable`) so search + filters stack cleanly on phones.
          <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center sm:justify-end">
            <div className="col-span-2 sm:mr-auto sm:w-72">
              <SearchInput
                value={String(p.search ?? '')}
                onValueChange={(v) => list.setParams({ search: v })}
                placeholder={t('Cari domain, pengguna, atau pemilik…', 'Search domain, username or owner…')}
                slashFocus
              />
            </div>
            <Select
              aria-label={t('Filter status', 'Status filter')}
              selectSize="sm"
              className="w-full sm:w-44"
              value={String(p.status ?? '')}
              onChange={(e) => list.setParams({ status: e.target.value })}
              options={[
                { value: '', label: t('Semua status', 'All statuses') },
                { value: 'active', label: t('Aktif', 'Active') },
                { value: 'suspended', label: t('Ditangguhkan', 'Suspended') },
                { value: 'provisioning', label: t('Sedang dibuat', 'Provisioning') },
                { value: 'error', label: t('Bermasalah', 'Error') },
              ]}
            />
            <Select
              aria-label={t('Filter paket', 'Package filter')}
              selectSize="sm"
              className="w-full sm:w-44"
              value={String(p.package_id ?? '')}
              onChange={(e) => list.setParams({ package_id: e.target.value })}
              options={[{ value: '', label: t('Semua paket', 'All packages') }, ...(meta?.packages ?? []).map((pk) => ({ value: String(pk.id), label: pk.name }))]}
            />
            {superAdmin && (
              <div className="col-span-2 sm:col-span-1">
              <Select
                aria-label="Reseller"
                selectSize="sm"
                className="w-full sm:w-44"
                value={String(p.reseller_id ?? '')}
                onChange={(e) => list.setParams({ reseller_id: e.target.value })}
                options={[
                  { value: '', label: t('Semua reseller', 'All resellers') },
                  { value: 'none', label: t('Tanpa reseller', 'No reseller') },
                  ...(meta?.resellers ?? []).map((r) => ({ value: String(r.id), label: r.name || r.username })),
                ]}
              />
              </div>
            )}
            {filtered && <Button size="sm" variant="ghost" onClick={() => list.reset()}>{t('Hapus filter', 'Clear filters')}</Button>}
          </div>
        }
        bulkActions={[
          ...(can?.suspend ? [
            { label: t('Tangguhkan', 'Suspend'), icon: PauseCircle, danger: true, onSelect: (rows: AccountListItem[], clear: () => void) => { actions.suspend(rows); clear(); } },
            { label: t('Aktifkan', 'Unsuspend'), icon: PlayCircle, onSelect: (rows: AccountListItem[], clear: () => void) => { actions.unsuspend(rows); clear(); } },
          ] : []),
          ...(can?.package ? [{ label: t('Ganti paket', 'Change package'), icon: PackageOpen, onSelect: (rows: AccountListItem[], clear: () => void) => { actions.changePackage(rows); clear(); } }] : []),
        ]}
        rowActions={(a) => [
          { label: t('Lihat detail', 'View details'), icon: Eye, onSelect: () => navigate(adminPath(`accounts/${a.id}`)) },
          { label: t('Buka panel hosting', 'Open hosting panel'), icon: ExternalLink, onSelect: () => navigate(hostingPath(a.id)) },
          { label: t('Masuk sebagai pemilik', 'Log in as owner'), icon: LogIn, hidden: !can?.impersonate || !a.owner, onSelect: () => void actions.loginAs(a) },
          { label: t('Ganti paket', 'Change package'), icon: PackageOpen, hidden: !can?.package, separator: true, onSelect: () => actions.changePackage([a]) },
          { label: t('Reset kata sandi', 'Reset password'), icon: KeyRound, hidden: !can?.password, onSelect: () => actions.resetPassword(a) },
          a.status === 'suspended'
            ? { label: t('Aktifkan kembali', 'Unsuspend'), icon: PlayCircle, hidden: !can?.suspend, onSelect: () => actions.unsuspend([a]) }
            : { label: t('Tangguhkan', 'Suspend'), icon: PauseCircle, hidden: !can?.suspend || a.status === 'provisioning', onSelect: () => actions.suspend([a]) },
          { label: t('Hapus akun', 'Delete account'), icon: Trash2, danger: true, separator: true, hidden: !can?.terminate, onSelect: () => void actions.terminate(a) },
        ]}
        empty={{
          icon: UserCog,
          title: t('Belum ada akun hosting', 'No hosting accounts yet'),
          description: t('Buat akun pertama: cukup isi domain, pilih paket dan pemiliknya. Pengguna sistem, folder dan DNS disiapkan otomatis.', 'Create the first account: just enter the domain, package and owner. The system user, folders and DNS are prepared automatically.'),
          action: can?.create ? <Button icon={Plus} to={adminPath('accounts/new')}>{t('Buat akun', 'Create account')}</Button> : undefined,
        }}
      />
      {actions.dialogs}
    </div>
  );
}
