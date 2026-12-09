import { Users, Zap } from 'lucide-react';
import { Badge, Button, DataTable, PageHeader, Select, StatusBadge, Switch, type Column } from '@/components/ui';
import { t } from '@/lib/i18n';
import { adminPath, hostingPath } from '@/lib/modules';
import { useApiMutation, useListQuery } from '@/lib/query';
import { useSslJob } from '../components/JobRunner';

const BASE = '/api/admin/ssl';

interface AccountRow {
  id: number;
  username: string;
  primary_domain: string;
  status: string;
  owner: { username?: string; name?: string } | string | null;
  sites: number;
  certificates: number;
  autossl_enabled: boolean;
  autossl_feature: boolean;
}

const ownerName = (o: AccountRow['owner']) => (typeof o === 'string' ? o : o?.name || o?.username || '-');

export default function AdminAccounts() {
  const list = useListQuery<AccountRow>(`${BASE}/accounts`, { perPage: 20, status: '', sort: 'username' });
  const toggle = useApiMutation<{ a: AccountRow; enabled: boolean }>({
    method: 'PUT',
    url: (v) => `${BASE}/accounts/${v.a.id}/autossl`,
    body: (v) => ({ enabled: v.enabled }),
    invalidate: [`${BASE}/accounts`, `${BASE}/overview`],
    success: (_r, v) => (v.enabled ? { id: 'AutoSSL dinyalakan untuk akun ini', en: 'AutoSSL turned on for this account' } : { id: 'AutoSSL dimatikan untuk akun ini', en: 'AutoSSL turned off for this account' }),
  });
  const run = useSslJob<{ account_id: number }>({
    url: `${BASE}/autossl/run`,
    title: t('Menjalankan AutoSSL', 'Running AutoSSL'),
    successMessage: t('AutoSSL selesai', 'AutoSSL finished'),
    refresh: [BASE],
  });

  const columns: Column<AccountRow>[] = [
    {
      key: 'username',
      header: t('Akun', 'Account'),
      sortable: true,
      primary: true,
      render: (a) => (
        <div className="grid leading-tight">
          <span className="font-medium">{a.username}</span>
          <span className="text-xs text-fg-subtle">{a.primary_domain}</span>
        </div>
      ),
    },
    { key: 'owner', header: t('Pemilik', 'Owner'), hideBelowLg: true, render: (a) => ownerName(a.owner) },
    { key: 'status', header: 'Status', hideBelowLg: true, render: (a) => <StatusBadge status={a.status} /> },
    { key: 'sites', header: t('Situs', 'Sites'), align: 'right', hideOnMobile: true, render: (a) => a.sites },
    { key: 'certificates', header: t('Sertifikat', 'Certificates'), sortable: true, align: 'right', render: (a) => `${a.certificates}/${a.sites}` },
    {
      key: 'autossl_enabled',
      header: 'AutoSSL',
      render: (a) =>
        a.autossl_feature ? (
          <Switch size="sm" aria-label={t(`AutoSSL untuk ${a.username}`, `AutoSSL for ${a.username}`)} checked={a.autossl_enabled} onCheckedChange={(v) => toggle.mutate({ a, enabled: v })} />
        ) : (
          <Badge tone="neutral" outline size="sm">{t('Tidak di paket', 'Not in package')}</Badge>
        ),
    },
  ];

  return (
    <div className="grid gap-6">
      <PageHeader
        icon={Users}
        title={t('AutoSSL per Akun', 'AutoSSL per Account')}
        description={t('Nyalakan atau matikan penerbitan sertifikat otomatis untuk akun tertentu. Akun dengan paket tanpa fitur AutoSSL tidak bisa dinyalakan.', 'Turn automatic certificates on or off for specific accounts. Accounts whose package lacks AutoSSL cannot be switched on.')}
        back={{ to: adminPath('ssl'), label: 'SSL/TLS' }}
      />
      <DataTable
        list={list}
        columns={columns}
        searchable
        searchPlaceholder={t('Cari akun…', 'Search accounts…')}
        toolbar={
          <Select aria-label="AutoSSL" selectSize="sm" value={String(list.params.status ?? '')} onChange={(e) => list.setParams({ status: e.target.value })}
            options={[
              { value: '', label: t('Semua akun', 'All accounts') },
              { value: 'enabled', label: t('AutoSSL aktif', 'AutoSSL on') },
              { value: 'disabled', label: t('AutoSSL mati', 'AutoSSL off') },
            ]} />
        }
        rowActions={(a) => [
          { label: t('Jalankan AutoSSL sekarang', 'Run AutoSSL now'), icon: Zap, disabled: !a.autossl_enabled || !a.autossl_feature, onSelect: () => run.start.mutate({ account_id: a.id }) },
          { label: t('Buka SSL/TLS akun', 'Open account SSL/TLS'), to: hostingPath(a.id, 'ssl') },
        ]}
        empty={{
          icon: Users,
          title: t('Tidak ada akun', 'No accounts'),
          description: t('Akun hosting akan muncul di sini setelah dibuat.', 'Hosting accounts appear here once created.'),
          action: <Button to={adminPath('ssl')} variant="outline">{t('Kembali', 'Back')}</Button>,
        }}
      />
      {run.node}
    </div>
  );
}
