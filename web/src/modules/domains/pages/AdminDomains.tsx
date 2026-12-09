import { AlertTriangle, ArrowRightLeft, ExternalLink, Globe, Lock, Settings2, ShieldCheck, Wrench } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { Badge, Button, DataTable, PageHeader, Select, StatCard, type Column } from '@/components/ui';
import { isSuperAdmin, useMe } from '@/lib/auth';
import { formatDate, formatNumber } from '@/lib/format';
import { t, tm } from '@/lib/i18n';
import { adminPath, hasPage, hostingPath } from '@/lib/modules';
import { useApi, useListQuery } from '@/lib/query';
import { TYPE_META, type AdminDomain } from '../api';
import { StateBadge, TypeBadge } from '../components/DomainBadges';
import { MoveDomainDialog } from '../components/MoveDomainDialog';

interface Stats { total: number; by_type: Record<string, number>; ssl_enabled: number; force_https: number; maintenance: number; suspended: number; redirects: number }

export default function AdminDomains() {
  const me = useMe();
  const superAdmin = isSuperAdmin(me);
  const navigate = useNavigate();
  const list = useListQuery<AdminDomain>('/api/admin/domains', { perPage: 25, type: '', status: '', ssl: '', force_https: '' });
  const stats = useApi<Stats>('/api/admin/domains/stats');
  const [moving, setMoving] = useState<AdminDomain | null>(null);
  const s = stats.data;
  const detail = (d: AdminDomain) => hostingPath(d.account_id, `domains/${d.id}`);

  const columns: Column<AdminDomain>[] = [
    {
      key: 'name', header: t('Domain', 'Domain'), sortable: true, primary: true,
      render: (d) => (
        <div className="grid gap-1">
          <span className="font-medium">{d.name}</span>
          <span className="flex flex-wrap items-center gap-1.5"><TypeBadge type={d.type} />{d.parent_name && d.type !== 'primary' && <span className="text-xs text-fg-subtle">→ {d.parent_name}</span>}</span>
        </div>
      ),
    },
    { key: 'account', header: t('Akun', 'Account'), sortable: true, render: (d) => <span className="font-mono text-xs">{d.account.username}</span> },
    { key: 'owner', header: t('Pemilik', 'Owner'), sortable: true, hideBelowLg: true, render: (d) => <span>{d.owner.name || d.owner.username}</span> },
    { key: 'ssl', header: 'HTTPS', hideBelowLg: true, render: (d) => (d.ssl_enabled ? <Badge tone="success" icon={Lock}>{d.force_https ? t('Paksa HTTPS', 'Forced') : 'SSL'}</Badge> : <Badge tone="neutral">{t('Tanpa SSL', 'No SSL')}</Badge>) },
    { key: 'redirects', header: t('Pengalihan', 'Redirects'), align: 'right', sortable: true, hideBelowLg: true, render: (d) => d.redirect_count },
    { key: 'created_at', header: t('Dibuat', 'Created'), sortable: true, hideBelowLg: true, render: (d) => formatDate(d.created_at) },
    { key: 'state', header: t('Status', 'Status'), render: (d) => <StateBadge state={d.state} /> },
  ];

  return (
    <div className="grid grid-cols-1 gap-6">
      <PageHeader
        icon={Globe}
        title={t('Semua domain', 'All domains')}
        description={t('Semua domain, subdomain dan alias di server ini, lintas akun hosting.', 'Every domain, subdomain and alias on this server, across hosting accounts.')}
        actions={superAdmin && hasPage('admin', 'domain-blocklist') ? <Button variant="outline" icon={ShieldCheck} to={adminPath('domain-blocklist')}>{t('Daftar blokir', 'Blocklist')}</Button> : undefined}
      />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label={t('Total domain', 'Total domains')} icon={Globe} tone="primary" loading={stats.isLoading} value={s ? formatNumber(s.total) : '–'}
          hint={s ? (['primary', 'addon', 'subdomain', 'alias'] as const).map((k) => `${s.by_type[k] ?? 0} ${tm(TYPE_META[k].label).toLowerCase()}`).join(' · ') : undefined} />
        <StatCard label={t('Dengan SSL', 'With SSL')} icon={Lock} tone="success" loading={stats.isLoading} value={s ? formatNumber(s.ssl_enabled) : '–'} hint={s ? t(`${s.force_https} memaksa HTTPS`, `${s.force_https} force HTTPS`) : undefined} />
        <StatCard label={t('Mode perawatan', 'In maintenance')} icon={Wrench} tone="warning" loading={stats.isLoading} value={s ? formatNumber(s.maintenance) : '–'} hint={s ? t(`${formatNumber(s.redirects)} aturan pengalihan di semua domain`, `${formatNumber(s.redirects)} redirect rules across all domains`) : undefined} />
        <StatCard label={t('Ditangguhkan', 'Suspended')} icon={AlertTriangle} tone="danger" loading={stats.isLoading} value={s ? formatNumber(s.suspended) : '–'} hint={t('Domain milik akun yang ditangguhkan', 'Domains of suspended accounts')} />
      </div>
      <DataTable
        list={list}
        columns={columns}
        searchable
        searchPlaceholder={t('Cari domain, akun, atau pemilik…', 'Search domain, account or owner…')}
        rowHref={detail}
        toolbar={
          <>
            <Select aria-label={t('Jenis', 'Type')} className="min-w-36 flex-1 basis-36 sm:flex-none sm:w-44" value={String(list.params.type ?? '')} onChange={(e) => list.setParams({ type: e.target.value })}
              options={[{ value: '', label: t('Semua jenis', 'All types') }, ...(['primary', 'addon', 'subdomain', 'alias'] as const).map((k) => ({ value: k, label: TYPE_META[k].label }))]} />
            <Select aria-label={t('Status', 'Status')} className="min-w-36 flex-1 basis-36 sm:flex-none sm:w-40" value={String(list.params.status ?? '')} onChange={(e) => list.setParams({ status: e.target.value })}
              options={[{ value: '', label: t('Semua status', 'Any status') }, { value: 'active', label: t('Aktif', 'Active') }, { value: 'maintenance', label: t('Perawatan', 'Maintenance') }, { value: 'suspended', label: t('Ditangguhkan', 'Suspended') }]} />
            <Select aria-label="SSL" className="min-w-36 flex-1 basis-36 sm:flex-none sm:w-36" value={String(list.params.ssl ?? '')} onChange={(e) => list.setParams({ ssl: e.target.value })}
              options={[{ value: '', label: t('SSL: semua', 'SSL: any') }, { value: '1', label: t('Punya SSL', 'Has SSL') }, { value: '0', label: t('Tanpa SSL', 'No SSL') }]} />
            <Select aria-label={t('Paksa HTTPS', 'Force HTTPS')} className="min-w-36 flex-1 basis-36 sm:flex-none sm:w-48" value={String(list.params.force_https ?? '')} onChange={(e) => list.setParams({ force_https: e.target.value })}
              options={[{ value: '', label: t('Paksa HTTPS: semua', 'Force HTTPS: any') }, { value: '1', label: t('Memaksa HTTPS', 'Forces HTTPS') }, { value: '0', label: t('Tidak memaksa', 'Does not force') }]} />
          </>
        }
        rowActions={(d) => [
          { label: t('Kelola domain', 'Manage domain'), icon: Settings2, onSelect: () => navigate(detail(d)) },
          { label: t('Buka website', 'Open website'), icon: ExternalLink, onSelect: () => window.open(d.url, '_blank', 'noopener') },
          { label: t('Pengalihan', 'Redirects'), icon: ArrowRightLeft, onSelect: () => navigate(`${hostingPath(d.account_id, 'redirects')}?domain=${d.id}`) },
          { label: t('Pindahkan ke akun lain', 'Move to another account'), icon: ArrowRightLeft, separator: true, hidden: !superAdmin || d.type === 'primary', onSelect: () => setMoving(d) },
        ]}
        empty={{ icon: Globe, title: t('Tidak ada domain yang cocok', 'No matching domains'), description: t('Coba ubah kata kunci atau filter.', 'Try changing the search or filters.') }}
      />
      <MoveDomainDialog domain={moving} onClose={() => setMoving(null)} />
    </div>
  );
}
