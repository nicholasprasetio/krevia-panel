import { Eye, KeyRound, LogIn, PauseCircle, PlayCircle, Plus, Trash2, UserRound, Users } from 'lucide-react';
import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { Button, DataTable, PageHeader, Select, StatCard, StatusBadge, type Column } from '@/components/ui';
import { can, isSuperAdmin, useMe } from '@/lib/auth';
import { formatRelative, formatDateTime } from '@/lib/format';
import { t } from '@/lib/i18n';
import { adminPath } from '@/lib/modules';
import { useListQuery } from '@/lib/query';
import { base, personName, useCustomerMeta, type PersonRef, type UserRow } from '../api';
import { useUserActions } from '../components/UserActions';
import { CreateUserDialog } from '../components/UserForms';
import { ClearFilters, FilterBar, UserCell } from '../components/Shared';

interface CustomerRow extends UserRow {
  reseller: PersonRef | null;
  accounts_active: number;
}
interface CustomerList { totals?: { all: number; suspended: number } }

export default function CustomersList() {
  const me = useMe();
  const superAdmin = isSuperAdmin(me);
  const navigate = useNavigate();
  const [sp] = useSearchParams();
  const meta = useCustomerMeta().data;
  const list = useListQuery<CustomerRow>(base('customers'), {
    perPage: 20, sort: 'name', order: 'asc', status: '', reseller_id: sp.get('reseller_id') ?? '', has_accounts: '',
  });
  const totals = (list.data as unknown as CustomerList | undefined)?.totals;
  const [creating, setCreating] = useState(false);
  const actions = useUserActions('customers');
  const canLogin = can('accounts.impersonate');
  const p = list.params;

  const columns: Column<CustomerRow>[] = [
    { key: 'name', header: t('Pelanggan', 'Customer'), sortable: true, primary: true, render: (c) => <UserCell user={c} to={adminPath(`customers/${c.id}`)} /> },
    ...(superAdmin
      ? [{ key: 'reseller', header: 'Reseller', sortable: true, hideBelowLg: true, render: (c: CustomerRow) => (c.reseller ? personName(c.reseller) : <span className="text-fg-subtle">{t('Langsung (super admin)', 'Direct (super admin)')}</span>) } as Column<CustomerRow>]
      : [{ key: 'company', header: t('Perusahaan', 'Company'), sortable: true, hideBelowLg: true, render: (c: CustomerRow) => c.company || <span className="text-fg-subtle">-</span> } as Column<CustomerRow>]),
    {
      key: 'accounts', header: t('Akun hosting', 'Hosting accounts'), sortable: true, align: 'right',
      render: (c) => (c.accounts_count ? <span>{c.accounts_active} <span className="text-fg-muted">/ {c.accounts_count}</span></span> : <span className="text-fg-subtle">0</span>),
    },
    {
      key: 'last_login_at', header: t('Terakhir masuk', 'Last sign-in'), sortable: true, hideBelowLg: true,
      render: (c) => (c.last_login_at ? <span title={formatDateTime(c.last_login_at)} className="whitespace-nowrap">{formatRelative(c.last_login_at)}</span> : <span className="text-fg-subtle">{t('Belum pernah', 'Never')}</span>),
    },
    { key: 'status', header: t('Status', 'Status'), sortable: true, render: (c) => <StatusBadge status={c.status} /> },
  ];

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={Users}
        title={t('Pelanggan', 'Customers')}
        description={t('Orang atau bisnis pemilik akun hosting. Lihat profil, akun, dan riwayatnya, atau masuk sebagai mereka untuk membantu.', 'The people and businesses that own hosting accounts. See their profile, accounts and history, or log in as them to help.')}
        actions={<Button icon={Plus} onClick={() => setCreating(true)}>{t('Tambah pelanggan', 'Add customer')}</Button>}
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <StatCard label={t('Total pelanggan', 'Total customers')} value={totals?.all} icon={Users} loading={list.isLoading} />
        <StatCard label={t('Ditangguhkan', 'Suspended')} value={totals?.suspended} icon={PauseCircle} tone={totals?.suspended ? 'danger' : 'neutral'} loading={list.isLoading} />
      </div>
      <DataTable<CustomerRow>
        list={list}
        columns={columns}
        rowHref={(c) => adminPath(`customers/${c.id}`)}
        toolbar={
          <FilterBar
            list={list}
            placeholder={t('Cari nama, email, telepon…', 'Search name, email, phone…')}
            extra={
              <>
                <Select
                  aria-label={t('Filter akun hosting', 'Hosting accounts filter')}
                  selectSize="sm"
                  className="w-full sm:w-44"
                  value={String(p.has_accounts ?? '')}
                  onChange={(e) => list.setParams({ has_accounts: e.target.value })}
                  options={[
                    { value: '', label: t('Semua pelanggan', 'All customers') },
                    { value: 'yes', label: t('Sudah punya akun', 'With accounts') },
                    { value: 'no', label: t('Belum punya akun', 'Without accounts') },
                  ]}
                />
                {superAdmin && (
                  <Select
                    aria-label="Reseller"
                    selectSize="sm"
                    className="col-span-2 w-full sm:col-span-1 sm:w-48"
                    value={String(p.reseller_id ?? '')}
                    onChange={(e) => list.setParams({ reseller_id: e.target.value })}
                    options={[
                      { value: '', label: t('Semua reseller', 'All resellers') },
                      { value: 'none', label: t('Tanpa reseller', 'No reseller') },
                      ...(meta?.resellers ?? []).map((r) => ({ value: String(r.id), label: r.name || r.username })),
                    ]}
                  />
                )}
                <ClearFilters list={list} keys={['search', 'status', 'reseller_id', 'has_accounts']} />
              </>
            }
          />
        }
        rowActions={(c) => [
          { label: t('Lihat detail', 'View details'), icon: Eye, onSelect: () => navigate(adminPath(`customers/${c.id}`)) },
          { label: t('Masuk sebagai pelanggan', 'Log in as customer'), icon: LogIn, hidden: !canLogin || c.status !== 'active', onSelect: () => void actions.loginAs(c) },
          { label: t('Atur ulang kata sandi', 'Reset password'), icon: KeyRound, onSelect: () => actions.password(c) },
          c.status === 'suspended'
            ? { label: t('Aktifkan kembali', 'Reactivate'), icon: PlayCircle, onSelect: () => actions.unsuspend(c) }
            : { label: t('Tangguhkan', 'Suspend'), icon: PauseCircle, onSelect: () => actions.suspend(c) },
          { label: t('Hapus pelanggan', 'Delete customer'), icon: Trash2, danger: true, separator: true, onSelect: () => void actions.remove(c) },
        ]}
        empty={{
          icon: UserRound,
          title: t('Belum ada pelanggan', 'No customers yet'),
          description: t('Tambahkan pelanggan lebih dulu, lalu buatkan akun hosting untuknya. Kata sandi bisa dibuatkan otomatis dan dikirim lewat email.', 'Add a customer first, then create a hosting account for them. A password can be generated and emailed automatically.'),
          action: <Button icon={Plus} onClick={() => setCreating(true)}>{t('Tambah pelanggan', 'Add customer')}</Button>,
        }}
      />
      <CreateUserDialog kind="customers" open={creating} onOpenChange={setCreating} defaultResellerId={p.reseller_id && p.reseller_id !== 'none' ? String(p.reseller_id) : ''} />
      {actions.dialogs}
    </div>
  );
}
