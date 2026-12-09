import { AlertTriangle, Eye, KeyRound, LogIn, PauseCircle, PlayCircle, Plus, Store, Trash2 } from 'lucide-react';
import { useNavigate } from 'react-router';
import { Badge, Button, DataTable, PageHeader, Progress, StatusBadge, type Column } from '@/components/ui';
import { can } from '@/lib/auth';
import { formatMB, formatRelative, formatDateTime, usagePercent } from '@/lib/format';
import { t } from '@/lib/i18n';
import { adminPath } from '@/lib/modules';
import { useListQuery } from '@/lib/query';
import { base, type ResellerUsage, type UserRow } from '../api';
import { useUserActions } from '../components/UserActions';
import { FilterBar, UserCell } from '../components/Shared';

interface ResellerRow extends UserRow {
  limits: ResellerUsage['limits'];
  usage: Pick<ResellerUsage, 'accounts' | 'disk' | 'bandwidth'>;
  over_limit: ResellerUsage['over_limit'];
  permissions_count: number;
}

export default function ResellersList() {
  const navigate = useNavigate();
  const list = useListQuery<ResellerRow>(base('resellers'), { perPage: 20, sort: 'name', order: 'asc', status: '' });
  const actions = useUserActions('resellers');
  const canLogin = can('accounts.impersonate');

  const columns: Column<ResellerRow>[] = [
    {
      key: 'name', header: 'Reseller', sortable: true, primary: true,
      render: (r) => <UserCell user={r} to={adminPath(`resellers/${r.id}`)} sub={r.company ? <> · {r.company}</> : null} />,
    },
    {
      key: 'accounts', header: t('Akun hosting', 'Hosting accounts'), sortable: true, width: '170px',
      render: (r) => {
        const a = r.usage.accounts;
        return (
          <div className="grid min-w-[130px] gap-1">
            <Progress value={usagePercent(a.total, a.limit)} tone="auto" size="sm" />
            <span className="whitespace-nowrap text-xs text-fg-muted">
              {a.total} / {a.limit > 0 ? a.limit : t('tak terbatas', 'unlimited')} · {r.customers_count ?? 0} {t('pelanggan', 'customers')}
            </span>
          </div>
        );
      },
    },
    {
      key: 'disk', header: t('Disk dialokasikan', 'Disk allocated'), hideBelowLg: true, width: '170px',
      render: (r) => (
        <div className="grid min-w-[130px] gap-1">
          <Progress value={usagePercent(r.usage.disk.allocated_mb, r.usage.disk.limit_mb)} tone="auto" size="sm" />
          <span className="whitespace-nowrap text-xs text-fg-muted">{formatMB(r.usage.disk.allocated_mb)} / {formatMB(r.usage.disk.limit_mb, { zeroIsUnlimited: true })}</span>
        </div>
      ),
    },
    {
      key: 'status', header: t('Status', 'Status'), sortable: true,
      render: (r) => (
        <div className="flex flex-wrap items-center gap-1.5">
          <StatusBadge status={r.status} />
          {(r.over_limit.accounts || r.over_limit.disk || r.over_limit.bandwidth) && <Badge tone="danger" icon={AlertTriangle} size="sm">{t('Melebihi batas', 'Over limit')}</Badge>}
        </div>
      ),
    },
    {
      key: 'last_login_at', header: t('Terakhir masuk', 'Last sign-in'), sortable: true, hideBelowLg: true,
      render: (r) => (r.last_login_at ? <span title={formatDateTime(r.last_login_at)}>{formatRelative(r.last_login_at)}</span> : <span className="text-fg-subtle">{t('Belum pernah', 'Never')}</span>),
    },
  ];

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={Store}
        title="Reseller"
        description={t('Mitra yang menjual dan mengelola hosting sendiri. Atur batas sumber daya dan hak aksesnya di sini.', 'Partners who sell and manage hosting themselves. Set their resource limits and permissions here.')}
        actions={<Button icon={Plus} to={adminPath('resellers/new')}>{t('Tambah reseller', 'Add reseller')}</Button>}
      />
      <DataTable<ResellerRow>
        list={list}
        columns={columns}
        rowHref={(r) => adminPath(`resellers/${r.id}`)}
        toolbar={<FilterBar list={list} placeholder={t('Cari nama, email, perusahaan…', 'Search name, email, company…')} />}
        rowActions={(r) => [
          { label: t('Lihat detail', 'View details'), icon: Eye, onSelect: () => navigate(adminPath(`resellers/${r.id}`)) },
          { label: t('Masuk sebagai reseller', 'Log in as reseller'), icon: LogIn, hidden: !canLogin || r.status !== 'active', onSelect: () => void actions.loginAs(r) },
          { label: t('Atur ulang kata sandi', 'Reset password'), icon: KeyRound, onSelect: () => actions.password(r) },
          r.status === 'suspended'
            ? { label: t('Aktifkan kembali', 'Reactivate'), icon: PlayCircle, onSelect: () => actions.unsuspend(r) }
            : { label: t('Tangguhkan', 'Suspend'), icon: PauseCircle, onSelect: () => actions.suspend(r) },
          { label: t('Hapus reseller', 'Delete reseller'), icon: Trash2, danger: true, separator: true, onSelect: () => void actions.remove(r) },
        ]}
        empty={{
          icon: Store,
          title: t('Belum ada reseller', 'No resellers yet'),
          description: t('Reseller bisa membuat pelanggan dan akun hosting sendiri dalam batas yang Anda tentukan. Cocok untuk agensi web atau mitra penjualan.', 'Resellers create their own customers and hosting accounts within the limits you set. Great for web agencies or sales partners.'),
          action: <Button icon={Plus} to={adminPath('resellers/new')}>{t('Tambah reseller', 'Add reseller')}</Button>,
        }}
      />
      {actions.dialogs}
    </div>
  );
}
