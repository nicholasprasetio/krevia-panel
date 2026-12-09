import { Copy, ListOrdered, Package, Pencil, Plus, Trash2 } from 'lucide-react';
import { useNavigate } from 'react-router';
import { Badge, Button, DataTable, PageHeader, SearchInput, Select, type Column } from '@/components/ui';
import { isSuperAdmin, useMe } from '@/lib/auth';
import { formatIDR, formatMB } from '@/lib/format';
import { t } from '@/lib/i18n';
import { adminPath } from '@/lib/modules';
import { useListQuery } from '@/lib/query';
import { personName, type PackageRow } from '../api';
import { usePackageActions } from '../components/PackageActions';
import { ResellerCeilingsCard } from '../components/ResellerCeilings';

export default function PackagesList() {
  const me = useMe();
  const superAdmin = isSuperAdmin(me);
  const navigate = useNavigate();
  const list = useListQuery<PackageRow>('/api/admin/packages', { perPage: 20, sort: 'order', order: 'asc', scope: '' });
  const actions = usePackageActions({ onCloned: (p) => navigate(adminPath(`packages/${p.id}`)) });

  const columns: Column<PackageRow>[] = [
    {
      key: 'name', header: t('Nama paket', 'Package name'), sortable: true, primary: true,
      render: (p) => (
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{p.name}</span>
            {!p.is_public && <Badge tone="neutral" size="sm" outline>{t('Tersembunyi', 'Hidden')}</Badge>}
            {p.scope === 'reseller' && <Badge tone="info" size="sm">{superAdmin ? personName(p.owner) : t('Milik Anda', 'Yours')}</Badge>}
            {p.scope === 'global' && !p.editable && <Badge tone="neutral" size="sm">{t('Global (hanya lihat)', 'Global (read-only)')}</Badge>}
          </div>
          {p.description && <div className="line-clamp-2 whitespace-normal text-xs text-fg-muted lg:line-clamp-1">{p.description}</div>}
        </div>
      ),
    },
    { key: 'disk', header: 'Disk', sortable: true, render: (p) => formatMB(p.disk_mb, { zeroIsUnlimited: true }) },
    { key: 'bandwidth', header: t('Trafik', 'Traffic'), hideBelowLg: true, render: (p) => formatMB(p.bandwidth_mb, { zeroIsUnlimited: true }) },
    { key: 'domains', header: 'Domain', hideBelowLg: true, align: 'right', render: (p) => (p.max_domains ? p.max_domains : t('Tak terbatas', 'Unlimited')) },
    { key: 'price', header: t('Harga / bulan', 'Price / month'), sortable: true, align: 'right', render: (p) => (p.price_monthly ? formatIDR(p.price_monthly) : <span className="text-fg-subtle">-</span>) },
    { key: 'accounts', header: t('Akun', 'Accounts'), sortable: true, align: 'right', render: (p) => p.accounts_count },
  ];

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={Package}
        title={t('Paket Hosting', 'Hosting Packages')}
        description={t('Tentukan jatah disk, trafik dan fitur yang didapat tiap pelanggan. Ubah paket, semua akun yang memakainya ikut diperbarui.', 'Define the disk, traffic and features each customer gets. Change a package and every account using it is updated.')}
        actions={
          <>
            <Button variant="outline" icon={ListOrdered} onClick={actions.reorder}>{t('Urutkan', 'Reorder')}</Button>
            <Button icon={Plus} to={adminPath('packages/new')}>{t('Buat paket', 'Create package')}</Button>
          </>
        }
      />
      <DataTable<PackageRow>
        list={list}
        columns={columns}
        rowHref={(p) => adminPath(`packages/${p.id}`)}
        toolbar={
          <div className="grid w-full gap-2 sm:flex sm:items-center sm:justify-end">
            <div className="sm:mr-auto sm:w-72">
              <SearchInput value={String(list.params.search ?? '')} onValueChange={(v) => list.setParams({ search: v })} placeholder={t('Cari nama paket…', 'Search packages…')} slashFocus />
            </div>
          <Select
            aria-label={t('Filter jenis paket', 'Package scope filter')}
            selectSize="sm"
            className="w-full sm:w-48"
            value={String(list.params.scope ?? '')}
            onChange={(e) => list.setParams({ scope: e.target.value })}
            options={[
              { value: '', label: t('Semua paket', 'All packages') },
              { value: 'global', label: t('Paket global', 'Global packages') },
              { value: superAdmin ? 'reseller' : 'mine', label: superAdmin ? t('Paket reseller', 'Reseller packages') : t('Paket saya', 'My packages') },
            ]}
          />
          </div>
        }
        rowActions={(p) => [
          { label: p.editable ? t('Ubah paket', 'Edit package') : t('Lihat paket', 'View package'), icon: Pencil, onSelect: () => navigate(adminPath(`packages/${p.id}`)) },
          { label: t('Gandakan', 'Clone'), icon: Copy, onSelect: () => actions.clone(p) },
          { label: t('Hapus paket', 'Delete package'), icon: Trash2, danger: true, separator: true, hidden: !p.editable, onSelect: () => void actions.remove(p) },
        ]}
        empty={{
          icon: Package,
          title: t('Belum ada paket hosting', 'No hosting packages yet'),
          description: t('Paket menentukan berapa disk, domain, email dan database yang boleh dipakai pelanggan. Buat satu sebelum membuat akun.', 'A package decides how much disk, domains, email and databases a customer may use. Create one before creating accounts.'),
          action: <Button icon={Plus} to={adminPath('packages/new')}>{t('Buat paket', 'Create package')}</Button>,
        }}
      />
      {actions.dialogs}
      {superAdmin && <ResellerCeilingsCard />}
    </div>
  );
}
